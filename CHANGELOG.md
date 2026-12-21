# Changelog

What changed, newest first. Dates are release dates; the studio is versioned by its
Windows build.

## 2026-12-21 — 6.1.0

### Added

- **Train an ACE Music V1 Flash LoRA on your own songs**: open **Training → ACE Music V1 Flash**, select an installed **HOT-Step-CPP** profile and choose **Your own recordings**. This is the default. Install the recording tools when prompted, then add the songs you want the model to learn from. You need a supported NVIDIA GPU with CUDA for training. Installing the tools alone won’t start a run. [Training guide](https://github.com/timoncool/YuE2-Studio/blob/v6.1.0/guides/en/creating-music.md#hot-step-flash-lora).
- **Prepare a dataset without typing every lyric and style description**: add distinct recordings up to 10 minutes each. Studio suggests a style and transcribes the vocals. Check the words, fix the description and mark tracks without vocals as instrumental. If your folder contains both acoustic demos and finished mixes, use **Advanced → Style contains** to train on just the descriptions that match. Leave it blank to use all styles.
- **Choose what you want Flash to learn**: use **LM** for musical sequences or **DiT** for the sound of the recording. For example, start with LM if you want to influence how a song unfolds. Start with DiT if the texture of the instruments matters more. A LoRA can influence a performance, but it doesn’t guarantee a copy of a particular singing voice.
- **Train LoRA, DoRA or LoKr on the LM or DiT**: choose the adapter type in the recording form. Switching between LM and DiT loads settings for the selected target instead of mixing the two recipes. You can set a trigger word for the dataset, adjust the LoKr parameters when LoKr is selected and choose how often to save checkpoints and training statistics.
- **Set a training budget that fits your dataset**: the Flash LM form offers five starting points. The base preset uses 1,000 steps, rank 32 and checkpoints every 250 steps. The HOT-Step preset sets 2,000 steps, rank 64 and checkpoints every 200. The other three aim for roughly **5, 10 or 15 passes** over your recordings. The estimate changes with the amount of usable music, the window and how often you train on scores. These are training steps, not seconds of generated audio.
- **Keep a few tracks out of LM training**: use the holdout count to reserve recordings rather than training on every song. Leave at least one track for training. On DiT, the corresponding training controls include gradient accumulation. You can adjust rank, alpha, learning rate and seed on both targets.
- **Fine-tune how the trainer reads a recording**: the LM recipe exposes soft labels, chunk size, training depth, ABC dropout, score frequency and the score window. The DiT recipe has a separate option to disable the MS2 bass correction. The depth used to prepare song plans is independent of the training depth, so you can change one without changing the other.
- **Use short recordings in an LM dataset**: the window is measured in music tokens. A 512-token window needs at least 20.48 seconds of usable audio. If your clips are shorter, choose a smaller supported window and check that at least one song is in the training split. Under **Advanced**, you can also ask the language model to write a plan for each song and choose how detailed those plans should be.
- **Pause training and pick it up later** ([#764](https://github.com/timoncool/YuE2-Studio/issues/764)): before starting, set **Advanced → Pause at step**. To continue, open the paused run in training history. Keep the prepared data and the run folder, including the adapter and optimizer state from the **same** checkpoint. The adapter alone is enough to make music, but it can’t restore the optimizer. After an interruption, work since the last saved checkpoint may need to run again.
- **Use your finished LoRA in a new song**: in **Create**, select ACE Music V1 Flash and a compatible HOT-Step-CPP profile. Choose the saved LM or DiT adapter, set its strength and include the trigger word in **Style** if you trained with one. Select one adapter at a time. On the native Flash server you can keep the adapter selected while supplying your own ABC score and listening during generation.
- **Tell your recordings apart from generated training examples**: the separate prompt-based option trains on music generated from those prompts. To learn from an existing album, stay on **Your own recordings**. You don’t have to generate a second set of songs first.
- **Try King Balance and King Diverse without leaving Flash**: both are fine-tuned language models for HOT-Step-CPP. Try **King Balance** for vocal and instrumental detail or **King Diverse** for more variation between arrangements. Each is available in **Q4_K_M**, **Q8_0** and **BF16**. Choose the variant you want rather than downloading all six. Both keep compatible LoRAs, training and adapter strength available. ABC composition starts **off**, not locked: turn it on or paste your own notes.
- **Adjust where a Flash adapter takes effect**: on HOT-Step-CPP, pick an adapter to see the controls that apply to its target. For an LM adapter you can change its influence on the score and plan separately from the music. The more detailed controls let you adjust individual layer groups instead of turning down the entire adapter. Leave the multipliers at **1** to start.
- **Give Flash a different description for the score and performance**: set tempo, key, time signature and lyric language in the HOT-Step-CPP arrangement controls. The initial plan uses your original description. Enter a new description and enable the option to use it for the score and music if, for example, you want to keep the planned sections but try a different instrumentation.
- **Let ACE Flash finish a phrase instead of cutting it off at the timer** ([#729](https://github.com/timoncool/YuE2-Studio/issues/729), [#761](https://github.com/timoncool/YuE2-Studio/issues/761)): in **Create → Duration**, new songs start on **Auto**. Leave it there to let the model decide when to end. For a song around three minutes long, choose **About** and set the slider or enter **180 seconds**. The song can end early or play a little longer. For a 30-second spot, choose **At most** and enter **30**. That is a hard limit and can cut a phrase short. If the choices are missing, update the selected Flash engine and its catalogue.
- **Use a finished sequence of music codes without adding more notes**: in YuE2 on audio.cpp, choose whether the codes are the beginning of a longer performance or the entire piece to render. For the latter, Studio uses the supplied sequence without asking the model to compose a continuation. On HOT-Step-CPP, YuE2 also accepts music codes entered by hand.
- **Build a YuE2 arrangement from lyric tags**: on supported HOT-Step-CPP profiles, enable the option to follow the sections in your text. For example, label the opening as `[Verse]`, then mark the start of the `[Chorus]`. Leave it off when you want the model to plan the structure itself.
- **Tune the score separately from the vocal in YuE2**: on audio.cpp the score has its own sampling controls. You can adjust how closely the model follows the lyrics without changing the score settings. Both choices are kept for a repeat render.
- **Separate a song into up to 12 tracks with DeFormer**: open **Stems** and choose **DeFormer S** or **DeFormer M**. Listen to the vocal, bass, drums, piano and other parts separately, then bring back the parts you want in the mix. For example, lower the lead vocal to practise over the backing track, or isolate the rhythm section to hear how the bass and drums fit together.
- **Choose a six-part arrangement with BS-RoFormer SW** ([#737](https://github.com/timoncool/YuE2-Studio/issues/737)): select it in **Stems** and install its own weights. You don’t need to remove your current separation model. If you separate the same song again with another model, use the new set of tracks for the mix rather than combining it with parts left over from the previous result.
- **Work with separated tracks in DJ mode** ([#632](https://github.com/timoncool/YuE2-Studio/issues/632)): the decks now recognize all 12 DeFormer parts, including the separate acoustic and electric guitars. The library keeps the parts in a consistent order and lets you collapse the long list. BS-RoFormer SW has its own overlap setting, independent of DeFormer.
- **Save a new version of your stem mix** ([#652](https://github.com/timoncool/YuE2-Studio/issues/652)): adjust levels and panning, listen to the balance, then save the mix to the library. Your original stays available. If you separated the song again while the mixer was open, refresh the mixer first so an old fader position doesn’t change the wrong instrument.
- **Bring a melody you wrote into Flash** ([#719](https://github.com/timoncool/YuE2-Studio/issues/719), [#727](https://github.com/timoncool/YuE2-Studio/issues/727)): choose a profile that accepts an existing score. Paste ABC into the score card or choose a score from the library. Include the key, such as `K:C`, and at least one complete bar. Leave out the `<abc>` tags. This gives Flash notes to follow, not the sound of the original recording. To have Flash write the notes instead, clear the score and turn on **Compose an ABC score first**. [Scores and repeat renders](https://github.com/timoncool/YuE2-Studio/blob/v6.1.0/guides/en/creating-music.md#scores-covers-and-repeat-renders).
- **Compose before spending time on an audio render**: HOT-Step-CPP and audio.cpp can produce music codes without rendering a waveform. The plan describes the structure of the song; the codes represent the performance. You can reuse up to 7,500 codes from HOT-Step-CPP in YuE2 on audio.cpp. For automation, call `music_recipe_compose` to get the codes.
- **Use a recording from your library in acemusic.cpp**: install the optional tokenizer and select the part of the recording you want to use. To reuse the extracted codes, switch **Duration** out of **Auto**, set the length and paste the comma-separated values into **Music codes (CSV)**. The original plan is optional. To get the codes without making a song, use `music_recipe_tokenize` in MCP.
- **Use the HoppouAI v3 LM adapter with HOT-Step-CPP**: Studio can prepare the supported v3 weights in the native format for a run without replacing the original file. Choose the adapter from its matching profile. This is separate from audio.cpp’s strength control below.
- **Use HoppouAI v3 on audio.cpp**: install the separate adapter package from a supported Flash profile. Set strength to **1** for the normal effect or **0** to turn it off without uninstalling it. This control is for that package, not for arbitrary LoRA files. For a LoRA trained in Studio, select a compatible HOT-Step-CPP profile instead.
- **Find a LoRA that fits the selected engine**: filter Hugging Face results by **ACE Music V1 Flash**, then check whether the file targets **LM** or **DiT**. A Flash model name or a `.safetensors` extension alone doesn’t establish compatibility. For a local adapter, put the file in the folder shown in Create and refresh the list. [Check files and install an adapter through MCP](https://github.com/timoncool/YuE2-Studio/blob/v6.1.0/guides/en/automation-and-development.md#find-a-compatible-adapter-on-hugging-face).
- **Choose from 19 more adapters**: the catalogue adds an Arabic instrumental LoRA for YuE2 and 18 options for MiniMax Music 3: 16 ntc-ai sliders, Fiona and Turbo. For Turbo, use **8 DiT steps** and an adapter strength of **1**. These are separate downloads. Applying the catalogue does not install the entire collection.
- **Start a YuE2 continuation from the part you like** ([#636](https://github.com/timoncool/YuE2-Studio/issues/636)): select **5 to 30 seconds** on the waveform and listen to the selection before continuing. If the groove starts halfway through an imported recording, you can start there without cutting the file in another editor or using the intro as the reference.
- **Replace a phrase without redoing the whole song** ([#692](https://github.com/timoncool/YuE2-Studio/issues/692)): in the YuE2 editor, select the phrase on the waveform. Choose an alternate take or use the preceding audio and revised lyrics to prepare one. Listen to the transitions into and out of the replacement, adjust the crossfade and save a copy. Keep the original if you want to try another take later.
- **Apply a saved style to another cover** ([#771](https://github.com/timoncool/YuE2-Studio/issues/771)): load the style without replacing the words, score or singer you already selected. This lets you try the same arrangement on different material. A style preset is not a voice model and won’t lock the singer’s identity.
- **Time Korean lyrics locally** ([#704](https://github.com/timoncool/YuE2-Studio/issues/704)): in **Karaoke**, select Qwen3 ASR and install the recognizer together with its aligner. The recognizer supplies the text; the aligner places the words on the timeline. Review the result against the full song or its isolated vocal. Selecting the recognition language affects the transcript, not the voice in the recording.
- **Choose what MuScriptor transcribes**: select the instruments and adjust sampling for one recording or a batch. Studio saves the settings with the transcription. Open the result in the [MIDI editor](https://github.com/timoncool/YuE2-Studio/blob/v6.1.0/guides/en/creating-music.md#compose-and-edit-midi) to check individual notes and chords before using it in a song.
- **Print the lyrics with the score** ([#769](https://github.com/timoncool/YuE2-Studio/issues/769)): export a PDF from the score view to keep the notes from all voices together with the original words. You don’t have to assemble separate pages for the individual voices.
- **Compare two takes without seeing which is which** ([#632](https://github.com/timoncool/YuE2-Studio/issues/632), [#743](https://github.com/timoncool/YuE2-Studio/pull/743)): open a playlist with at least two playable takes and use blind comparison. Listen to A and B before looking at the names. You can leave a note on the take you’re hearing. The comparison also opens for playlists from the newer checkpoint workflow.
- **Move selected songs to another computer** ([#591](https://github.com/timoncool/YuE2-Studio/issues/591)): export the songs as a ZIP. On the other computer, open the archive in Studio, preview its contents and choose which recordings to import. Prompts and lyrics travel with the audio. You don’t need to copy the whole database, change your music folder or let two installations write to the same library.
- **Continue a score after you’ve already made a vocal take** ([#732](https://github.com/timoncool/YuE2-Studio/issues/732)): in MCP, pass `abc_continue: true` and the song’s `audio_codes` as `semantic_tokens` to `song_create`. Include the opening ABC with vocal notes. For a 96-second opening, set `duration_seconds: 210` for a 3:30 song in total, not another 3:30 after the opening. If you set `semantic_sampling.max_tokens`, allow room for the new music at 25 frames per second.
- **Try Midpoint in ACE Flash** ([#717](https://github.com/timoncool/YuE2-Studio/issues/717)): select **HOT-Step-CPP** and choose **Midpoint** in the sampler list. The native solver is a separate choice from AB3 and Euler. You don’t have to change models or import a workflow to try it.
- **Choose a solver and its schedule independently**: the HOT-Step-CPP Flash controls include **21 solvers and 9 schedules** from the engine. Keep the native setting to use the engine’s own choice, or choose an algorithm and adjust the options it exposes. The saved settings go with the song so a repeat render can use the same choices.
- **Control overlapping stages in audio.cpp**: when rendering a complete Flash song, use the pipeline overlap setting to choose whether stages may run together. If you need each stage to release memory before the next one starts, leave overlap off. Studio checks the combination before it sends the request.
- **Reduce high-frequency hiss on HOT-Step-CPP** ([#757](https://github.com/timoncool/YuE2-Studio/issues/757)): install **Hissyfilter** from the Flash controls when you need it. The filter is optional, so you can leave it off for songs whose high end you want to keep as it is.
- **Set the vocal language separately in audio.cpp**: if automatic selection gets the language wrong, use **Vocal language code** on the Flash profile. This setting guides a new performance. To correct a transcript for an existing recording, choose the recognition language instead.
- **Update the model list without reinstalling Studio**: open **Models and engines** when the update badge appears. Review the changes and choose **Apply catalogue**. This installs the signed list, not the weights for every model. If you already have the weights, install just the missing engine. Compatible profiles can bring new presets, settings and downloads this way. New controls that require a different engine protocol can still require a Studio update. [How catalogue updates work](https://github.com/timoncool/YuE2-Studio/blob/v6.1.0/guides/en/models-and-runtimes.md#updating-models-and-engines-without-reinstalling-studio).
- **Pick a community YuE2 fine-tune for training**: the base-model picker reads the same catalogue as the community list. Check trainer compatibility before you start. Refreshing the list doesn’t replace your own files or switch the base of a run you’ve already saved.
- **Save an edited copy to your library**: send the audio editor’s result back to Studio without replacing the original recording. From [pull request #745](https://github.com/timoncool/YuE2-Studio/pull/745) by DanijelTech.
- **Compare YuE2 checkpoints with your own style**: use the same description for each checkpoint to hear how training changed the result. From [pull request #743](https://github.com/timoncool/YuE2-Studio/pull/743) by chaosz5050.
- **Reduce GPU memory use during YuE2 training**: the training panel has a low-memory mode for supported trainers. If training ran out of GPU memory and the prepared data is still available, retry without processing the songs again. From [pull request #734](https://github.com/timoncool/YuE2-Studio/pull/734) by chaosz5050.
- **Use Studio in Slovenian**: select Slovenian in the language settings. From [pull request #744](https://github.com/timoncool/YuE2-Studio/pull/744) by DanijelTech.
- **Translate individual labels without rebuilding the app** ([#652](https://github.com/timoncool/YuE2-Studio/issues/652)): with English selected, put `{"language":"en","strings":{"library":"La mia musica"}}` in `data/locales/en.json` and reload the window. The Library label changes; everything you didn’t translate stays in English. The visualizer reads the same overrides. [Where to put a translation file](https://github.com/timoncool/YuE2-Studio/blob/v6.1.0/guides/en/getting-started.md#customize-interface-text).
- **Find the new workflows in Studio News**: open the guide to follow a recording from the training dataset to a finished LoRA, or see when to use each duration mode. **Thank you to everyone who donates.** Your support gives me time to build these tools, try them on real music and fix the problems you report. I couldn’t have made this release without you. [Support the studio](https://timoncool.github.io/YuE2-Studio/donate.html).

### Changed

- **Choose the Flash engine for the task**: the picker now shows the project names **acemusic.cpp**, **HOT-Step-CPP** and **audio.cpp**. For a first song, choose acemusic.cpp with **Low VRAM → Auto**. For an adapter trained on your own songs, choose HOT-Step-CPP. For HoppouAI v3, choose audio.cpp. You need only the variant you plan to use. Changing Flash engines doesn’t replace your separate YuE2 installation. [Compare the three engines](https://github.com/timoncool/YuE2-Studio/blob/v6.1.0/guides/en/models-and-runtimes.md#ace-music-v1-flash).
- **Hear the start of a Flash song while the rest renders**: turn on **Listen while generating** and press **Create**. If the player is idle, playback starts as soon as a supported engine has audio ready. If you’re already listening to a track, a new take won’t take over the player. For a quick instrumental, leave **Lyrics** blank and try this in **Style**: `Fast instrumental breakbeat, distorted bass, bright synth hook, short drum break before the last chorus.`
- **Know when low-memory mode changes playback**: on acemusic.cpp, **Auto** uses the available GPU budget. **On** separates composition from rendering, so you hear audio after composition. You can also set the decoder tile size. On HOT-Step-CPP, low-memory mode finishes the song before playback. On audio.cpp, it keeps streaming, encodes text on the CPU and uses 64-frame decoder tiles.
- **Keep a performance while trying another render**: open the finished song and choose **Re-render**. If acemusic.cpp saved both the plan and music tokens, it can reuse them without composing the song again. Otherwise Studio sends the saved settings to the original profile. Keep that profile and any selected adapter installed. To switch engines or extend the song, start a new take instead.
- **Control the acemusic.cpp sampler and seed separately**: unless you set the step count yourself, AB3 uses **15** steps and Euler uses **16**. Set the LM seed to `-1` to follow the song seed, or enter a separate nonnegative number to control composition independently.
- **Use the right duration control for YuE2 instrumentals** ([#774](https://github.com/timoncool/YuE2-Studio/issues/774)): in YuE2 the manual duration is an upper limit. For example, a 246-second score will stop at 180 seconds if you set a three-minute limit. Choose **Auto** if you want to leave room for the full score. The hint now explains the limit. The three-way **Auto / About / At most** selector belongs to ACE Flash.
- **Find Compose Melody above the score** ([#775](https://github.com/timoncool/YuE2-Studio/issues/775)): the YuE2 score card now highlights its main action and keeps the number of variations beside it. You no longer need to scroll past the notes to compose again.
- **Check a training run before starting another** ([#763](https://github.com/timoncool/YuE2-Studio/issues/763), [#764](https://github.com/timoncool/YuE2-Studio/issues/764), [#772](https://github.com/timoncool/YuE2-Studio/issues/772)): open the active run from Training to see its progress. If preparation stops, Studio shows the reason instead of leaving only a stopped status.
- **Collect new takes in one playlist** ([#756](https://github.com/timoncool/YuE2-Studio/issues/756)): choose the destination next to **Create** before starting a series of variations. Clear the destination to stop adding new songs without removing the ones already there.
- **Keep both DJ decks ready** ([#632](https://github.com/timoncool/YuE2-Studio/issues/632)): return to the DJ panel without reloading the tracks or losing their positions.
- **Keep working while a Flash add-on downloads**: the model window distinguishes the base engine from an optional package. Leave the window and come back to see its progress. Cancelling a tokenizer or another add-on doesn’t cancel the main installation.
- **Rate the song you’re actually hearing** ([#632](https://github.com/timoncool/YuE2-Studio/issues/632)): hover over the heart on a saved track for quick reactions. Pending takes don’t offer a rating. If you switch tracks while the menu is open, the previous reaction won’t be applied to the new track.
- **Read smaller equalizer changes**: the bands show half-decibel adjustments rather than rounding them to whole numbers. Each band has an accessible name. On Linux, the equalizer shows the output mode, so you can tell which playback path is active.
- **Keep both decks usable in a smaller DJ window** ([#632](https://github.com/timoncool/YuE2-Studio/issues/632)): the mixer and turntables no longer cover one another in a compact layout. You can bring the library back without losing the selected song. Empty decks show the full loading hint; loaded decks use the space for the track.
- **Choose a playlist from an MCP client**: select a destination before starting a batch of takes. The client can also clear it when you move on to the next project. For Flash, inspect the profile returned by `music_recipe_get` and pass its music source to `song_create`. [Local API and MCP examples](https://github.com/timoncool/YuE2-Studio/blob/v6.1.0/guides/en/automation-and-development.md).
- **Use the new Flash engines on Apple silicon**: apply the catalogue update in **Models and engines** to see the Metal builds. acemusic.cpp requires macOS 13.0 or later. HOT-Step-CPP and audio.cpp require macOS 13.3 or later. These are arm64 builds. The Flash trainer still requires CUDA.

### Fixed

- **Start ACE-Step with the matching server** ([#726](https://github.com/timoncool/YuE2-Studio/issues/726)): an older server from a nearby ACE-Step installation could print its help text and quit before it was ready. When Studio has a compatible package, it no longer picks that other executable automatically. You can keep the model files where they are.
- **Keep the MIDI result player inside the panel** ([#759](https://github.com/timoncool/YuE2-Studio/issues/759)): the panel used to widen when recognition finished and the audio player appeared. The result now fits the available width, so you don’t have to resize the window to reach the controls.
- **Stop transcribed notes at the end of the recording**: MuScriptor on audio.cpp and HOT-Step-CPP no longer adds notes from the padding in the final analysis window. The MIDI file and the list of detected events agree about where the track ends.
- **Recover a Beat This! download when GitHub is unreachable** ([#765](https://github.com/timoncool/YuE2-Studio/issues/765), [#767](https://github.com/timoncool/YuE2-Studio/issues/767)): the installer shows the step that failed and the file name and folder for manual installation. Put the ONNX model there as a file, not an extracted archive, then retry. Studio checks the file before using it.
- **Catch missing cover tags before generation** ([#727](https://github.com/timoncool/YuE2-Studio/issues/727)): the HOT-Step-CPP MuLaCover form asks for the missing style information before starting, rather than submitting an incomplete cover and returning a server error.
- **Keep the selected settings section in view** ([#741](https://github.com/timoncool/YuE2-Studio/issues/741)): if you narrow the window while a section is selected, the navigation list follows the active section instead of leaving the selected item outside the visible area.
- **Keep a working set of DJ stems after a cancelled refresh** ([#632](https://github.com/timoncool/YuE2-Studio/issues/632)): a late or interrupted check no longer clears tracks that are already available on the deck.
- **Use the vocal language saved with a Flash take** ([#755](https://github.com/timoncool/YuE2-Studio/issues/755)): when that language is available, Karaoke can use it instead of guessing from the interface. You can still override it before recognition.
- **Keep the preview volume when comparing processed audio**: if your preview volume is low or muted, switching between the original and processed versions now respects it instead of suddenly playing at full volume.
- **Restore a complete voice-replacement installation**: the RVC installer now checks both required ONNX Runtime libraries. If an older installation recorded only one, a second file with the right name is no longer enough to mark the package ready. Retry the installation to restore the complete set.
- **Keep the MIDI editor in step with the song** ([#735](https://github.com/timoncool/YuE2-Studio/issues/735)): save a score more than once without losing your previous edits. The editor also keeps 7/4 bars and measures with a deliberate break in the chords.
- **Keep each adapter library with its model**: switching between YuE2, MiniMax Music 3 and ACE-Step no longer makes a late response from another library take over the current tab. Installing an adapter refreshes the relevant list without changing the model you picked.
- **Carry sustained notes across transcription windows**: MuScriptor can use notes still sounding at the end of one section as context for the next. This is independent of the instrument list: choosing a piano part and keeping a held piano note are different controls.
- **Find installed ACE-Step 1.5 LoRAs** ([#722](https://github.com/timoncool/YuE2-Studio/issues/722)): the installed list was reading the YuE2 library. It now reads the selected family and refreshes after installation. Select the matching **2B** or **XL** model in Create. Adapters for a different family, including ACE Music V1 Flash, are kept separate.
- **Start ACE-Step on a drive that can’t create hard links** ([#758](https://github.com/timoncool/YuE2-Studio/issues/758)): if Studio can identify a single matching set of files in the model folder, it can use them directly. You don’t need to reformat the drive to work around a hard-link error.
- **See why a local engine failed to start** ([#736](https://github.com/timoncool/YuE2-Studio/issues/736), [#751](https://github.com/timoncool/YuE2-Studio/issues/751), [#752](https://github.com/timoncool/YuE2-Studio/issues/752)): the startup message now includes the underlying error when the engine exits before it’s ready. If the problem continues, include that line in your report. A device name such as CUDA0 alone doesn’t say whether the problem is memory, a missing file or something else.
- **Recognize lyrics in the language of the recording** ([#755](https://github.com/timoncool/YuE2-Studio/issues/755)): select the language in the recognition panel and transcribe the song again. For example, select Chinese for a Chinese vocal even if the interface is in English. This changes the transcript without regenerating the song.
- **Keep a vocal section from being muted by an unrelated instrumental section** ([#716](https://github.com/timoncool/YuE2-Studio/issues/716), [#768](https://github.com/timoncool/YuE2-Studio/issues/768)): sections with matching numbers or headings in different languages could get mixed up. An instrumental marker now applies to the intended section. This does not change how the model pronounces individual words.
- **Check which engine made a track** ([#724](https://github.com/timoncool/YuE2-Studio/issues/724)): Song details now read the engine saved with the recording instead of labeling every song as YuE2. There’s no need to generate the song again.
- **Keep the selected file in MuLaCover** ([#773](https://github.com/timoncool/YuE2-Studio/issues/773)): after you select the source recording, both cover forms keep its name and duration visible. You can check the selected song before starting the cover.
- **Return to an edited Flash score** ([#766](https://github.com/timoncool/YuE2-Studio/issues/766), [#770](https://github.com/timoncool/YuE2-Studio/issues/770)): use **Apply** to bring the edited notes back to Create. The close button now dismisses the MIDI editor. Reopen the score to see the updated melody. If a MIDI file fails to load, retry instead of saving a blank score over it.
- **Use a newly trained voice** ([#742](https://github.com/timoncool/YuE2-Studio/issues/742)): the voice list refreshes after training without replacing the voice already selected. The engine card now explains why voice replacement needs a separate download. On Windows, Show in folder selects the report ZIP even when the path contains spaces.
- **Retry a style description that stalled** ([#762](https://github.com/timoncool/YuE2-Studio/issues/762)): if MOSS times out or returns no description, Studio explains what happened and lets you retry.
- **Play a completed MP3 from Lyria** ([#750](https://github.com/timoncool/YuE2-Studio/issues/750)): Studio recognizes MP3 audio returned through OpenRouter instead of trying to read it as WAV.
- **Keep playback available after generation** ([#730](https://github.com/timoncool/YuE2-Studio/issues/730)): Studio retries a newly saved track before reporting the file as unavailable.
- **Keep the lyric timing switch as you set it** ([#754](https://github.com/timoncool/YuE2-Studio/issues/754)): starting a new experiment no longer silently changes whether the words follow the score.
- **Leave a gap in the chords** ([#735](https://github.com/timoncool/YuE2-Studio/issues/735)): a No Chord interval survives MIDI and ABC conversion and reopening the score.
- **Put a bass note before a chord** ([#721](https://github.com/timoncool/YuE2-Studio/issues/721)): the Chords track accepts a single bass note followed by a chord on the next beat.
- **Import more AAC and M4A recordings for training** ([#739](https://github.com/timoncool/YuE2-Studio/issues/739)): Studio can read more complex and multichannel files while keeping their names, lyrics and cue points.
- **Delete a song from Studio’s trash when the system bin is disabled** ([#748](https://github.com/timoncool/YuE2-Studio/issues/748)): if the system refuses the move, you can explicitly confirm permanent removal of that one song.
- **Use the AMD card you selected**: Studio matches the PCI address instead of assuming Vulkan and ROCm list devices in the same order. From [pull request #753](https://github.com/timoncool/YuE2-Studio/pull/753) by Th3Tyr0x.
- **Keep the section named in a lyric tag**: a description inside the tag no longer changes which section it identifies. From [pull request #747](https://github.com/timoncool/YuE2-Studio/pull/747) by DanijelTech.
- **Restore the right FTW settings**: recovering a missing model selection preserves its sampling settings and checks that the decoder is available. From [pull request #746](https://github.com/timoncool/YuE2-Studio/pull/746) by DanijelTech.
- **Hear both decks on Linux**: the DJ player uses a playback path that works on WebKitGTK. From [pull request #745](https://github.com/timoncool/YuE2-Studio/pull/745) by DanijelTech.
- **Reach the settings tabs in narrow windows** ([#741](https://github.com/timoncool/YuE2-Studio/issues/741)): scroll the section list to open tabs that do not fit.

## 2026-12-15 — 6.0.0

### Added

- **Create your first song with ACE Music V1 Flash** ([#697](https://github.com/timoncool/YuE2-Studio/issues/697)): in Create, select Flash and install one preset. Start with a style example, add lyrics under `[Verse]` and `[Chorus]`, or leave Lyrics empty for an instrumental. Try 30 seconds before rendering the full two minutes. Turn on **Listen while generating** for a live preview where supported. [Flash guide and example prompt](https://github.com/timoncool/YuE2-Studio/blob/v6.0.0/guides/en/creating-music.md#ace-music-v1-flash). From [pull request #701](https://github.com/timoncool/YuE2-Studio/pull/701) by Code-Explode-Studios.
- **Try a favourite song on a different engine**: open the song in Library, reuse its settings with the same seed or its prompt with a random seed, then switch to Flash. Keep the lyrics and style, adjust the new model's settings and generate a separate take. The original stays in your library. Use **Re-render** instead to stay with the saved engine and profile.
- **Choose how much control you want over the melody**: let Flash go straight to audio or turn on **Compose an ABC score first**. With Serveurperso you can also paste your own ABC or pick a score from the library. This follows the written notes, not the sound of the original recording. HOT-Step and audio.cpp can compose during generation but do not accept a supplied score.
- **Compare three Flash engines before downloading more weights**: Studio starts with Serveurperso's acemusic.cpp and selects precision based on available GPU memory. Leave **Low VRAM** on **Auto** to load one model at a time on smaller cards. On Windows and Linux you can also choose HOT-Step or audio.cpp, with ten presets across the three engines. [Listen to 36 takes and compare generation time and GPU memory](https://timoncool.github.io/ACE-Music-Flash-Benchmark/).
- **Compare rendering times with and without a score**: on an RTX 4090 with Windows, CUDA 13.5 and Low VRAM off, a two-minute request on Serveurperso Q8_0 took 26.15 seconds without ABC and 34.00 seconds with it. The corresponding BF16 times were 36.82 and 47.00 seconds. With ABC, video memory use rose by 7.98 GiB on Q8_0 and 11.79 GiB on BF16. These are medians of three requests per setting, timed from launch to the finished WAV, not time to the first sound.
- **Render a Serveurperso take without composing it again**: when the song has both its original plan and music codes, Re-render can reuse them. Keep the codes with the plan they came from. Leave the codes empty for a new composition.
- **Compare two or more recordings on the same charts**: open Tools → Compare sound, search the library and add the tracks you want. Choose the original or active audio version for each. Select a point to follow that recording across frequency, stereo and dynamics charts, or hide a track without removing it. Higher values are on the right. The indices are hidden if the visible reports use different calibrations.
- **Find the passages worth listening to**: choose **Analyse sound** on a generated or imported stereo track in Library. Inspect its loudest section, highest peak and changes in timbre alongside the frequency balance, dynamics and stereo width. MixLens and FFmpeg analyse the file locally without changing it.
- **Read the measurements behind Richness and Mastering**: the two experimental indices use a scale of 0–100 calibrated on 72 FLAC recordings, mostly metal. Richness describes the range and variation of the sound. A higher Mastering score means fewer measured risks. Neither score tells you which song is better.
- **Choose Ruach Studio FTW 4.6B v1 or v2** ([#626](https://github.com/timoncool/YuE2-Studio/issues/626)): select Q8_0, Q6_K or BF16 for generation. The training panel offers a separate training base for each revision with the updated HOT-Step trainer. The two revisions are listed separately because some filenames are the same even when the weights differ. Shared by igrbible.
- **Train a Flash LM adapter on CUDA**: choose HOT-Step Flash in the training panel. It generates its own training examples from the styles and lyrics in your dataset, not from the sound of the recordings. You must confirm that step before starting.
- **Edit lyrics and style in a full-screen window**: open either field in Create for more writing space and adjust the text size with the mouse wheel. From [pull request #703](https://github.com/timoncool/YuE2-Studio/pull/703) by Code-Explode-Studios.
- **Keep the original vocal over a new backing**: choose a recording and a replacement accompaniment in Tools to align and mix them. From [pull request #701](https://github.com/timoncool/YuE2-Studio/pull/701) by Code-Explode-Studios.
- **Make a cover with another model**: choose **Cover with another model** from the song menu. ACE-Step and MuLaCover take the recording itself. For a score-based cover, Studio uses the saved score or offers to transcribe the song with SheetSage2. From [pull request #701](https://github.com/timoncool/YuE2-Studio/pull/701) by Code-Explode-Studios.
- **Continue a short YuE2 excerpt**: pick a YuE2 song with replay data, save 5–30 seconds as a reference and start a new vocal take at least six seconds longer than the clip. The take starts with the selected audio. This is experimental: the voice can change, and the clip does not train a voice model.
- **Pause a local YuE2 generation and resume the same take**: Pause stops GPU computation without losing progress. The model still occupies video memory. Use **Unload engine** when you want to free that memory instead.
- **Process just one stem and put the mix back together**: on a separated track, select a stem instead of Whole mix. Apply the processing chain, then choose whether to recombine it with the other stems. Adjust the individual levels or leave them as the separator supplied them.
- **Add harmony to a sustained part**: the experimental Harmonizer layers pitch-shifted copies of a stem. Try octaves and fifths on an organ or pad, thirds above a lead, or your own intervals. On a full mix every instrument shifts together, so start with an isolated part.
- **Import an album folder or a whole collection**: choose an album or its parent folder. Studio groups numbered CD, Disc and Disk subfolders into one album and orders the tracks by disc and filename. Stop after the current track if needed. The originals stay in place; importing the same folder twice can create duplicates.
- **Keep the music library on a separate drive**: choose **Music location** and restart Studio to copy the catalogue, playlists, albums, notes, recordings and artwork together. The models and training files stay where they are. If the copy fails, Studio keeps using the previous library.
- **Control playback from the Windows system tray**: enable the background music player to keep music and other work running when you minimise or close the window. Right-click the tray icon for Previous, Play/Pause, Next and Quit. Left-click to bring Studio back.
- **Pick up where you stopped browsing**: turn on Persistent filter to remember searches, filters and library tabs across restarts. Studio reopens your last Create or Library page. Clear filters and search resets the view.
- **Fill the window with an audio-reactive visualizer**: try ten new effects including Aurora, Matrix rain, Plasma and Liquid vortex. You can also search MilkDrop presets by name.
- **Use Flash and sound analysis from an MCP client**: list compatible profiles with `music_recipe_profiles`, inspect the selected set with `music_recipe_get`, install it with `music_recipe_install` and analyse a saved take with `library_song_sound_analysis`. The replacement backing tool has start, status and cancel commands.
- **Adjust the volume while choosing or trimming a reference** ([#637](https://github.com/timoncool/YuE2-Studio/issues/637)): the preview starts at 50% and remembers the level you set. Turn it down while it plays without changing the file or the signal sent to the model. Requested by Boe-Sci-Fi-FUSION.
- **Ask the score editor to change only the pitches** ([#659](https://github.com/timoncool/YuE2-Studio/issues/659)): select **Change note pitches only** next to Revise. If the revision also changes note lengths, barlines, voices, lyrics or line breaks, the editor keeps your original score.
- **Start Studio on another port** ([#688](https://github.com/timoncool/YuE2-Studio/issues/688)): when Windows has reserved port 8791, quit Studio and set `YUE_STUDIO_PORT` to a free port before reopening it. The desktop connects to the service on that port. Update the address in any external MCP client that uses a fixed port. Reported by sulfatchlorid.

- **Save ACE-Step references by name**: select a recording, give it a name and choose it again under Saved references. Studio remembers the link to the recording on this device. This is a timbre reference, not a trained voice. From [pull request #701](https://github.com/timoncool/YuE2-Studio/pull/701) by Code-Explode-Studios.
- **Add several songs to an album at once**: select the songs in Library and choose an album for the selection rather than opening each song's menu separately.
- **Copy a song ID for an MCP request** ([#674](https://github.com/timoncool/YuE2-Studio/issues/674)): select a saved track and copy its ID from the details panel. The ID follows the selection even when you filter the library. An unfinished generation has no saved song ID yet.
- **Describe nine more Chinese instruments in Style** ([#694](https://github.com/timoncool/YuE2-Studio/issues/694)): the suggestions now include erhu, guqin, guzheng, dizi, xiao, sheng, suona, hulusi and yangqin. These are hints to the model, not isolated instrument tracks.

- **Try eight Ruach Studio sound adapters for YuE2**: [goldhub's collection](https://huggingface.co/goldhub/Ruach_Studio_LoRAs) adds shofar, duduk and six Russian voice timbres: three contraltos, two baritenors and one bass. Start Style with `shofar` or `duduk` for the instruments and use AR at 0.5 or lower with ABC. The voices need no trigger. The author lists YuE2 3B, IRA and IRAE, not Flash. Compatibility in Studio is unverified. Non-commercial use only (CC BY-NC 4.0).

- **Train a Flash sound adapter separately from the composer**: on a compatible HOT-Step Flash profile, choose DiT rather than LM. The trainer needs the matching DiT model and generated training data with audio latents. Switching targets changes the default window from 512 to 768 and asks you to confirm the new setup.
- **Choose how closely to describe a reference by ear** ([#689](https://github.com/timoncool/YuE2-Studio/issues/689)): in Cover, try Fast first or select Detailed. The control checks which files are installed for your choice and offers the fast model when it is missing. You can start with a library song or an audio file.

### Changed

- **YuE2 Studio is now Ultimate Music Studio (UMS)**: the project stays at the same GitHub address. The installer and update files still use the YuE2 Studio name, so you can update your existing installation.
- **Update compatible model profiles without reinstalling Studio**: signed catalogue updates can supply presets, controls, files and runtime packages for supported engine protocols, plus LoRA suggestions and Hugging Face search terms. A new protocol still needs a Studio update.
- **Choose a starting point for Ruach FTW** ([#626](https://github.com/timoncool/YuE2-Studio/issues/626)): the recommended preset pairs Q8_0 with the RS x3 v2 decoder and uses 48 steps, AB2 and a single CFG of 1.6. This is a YuE2 fine-tune, separate from the Flash presets.
- **Remove a stopped RVC training run** ([#700](https://github.com/timoncool/YuE2-Studio/issues/700)): confirm removal to delete the run and its saved checkpoints. The source recordings and installed voices stay available. Requested by warningholger-maker.
- **See which songs in a collection are in the Bin**: open the collection to find hidden tracks and restore them. The deletion prompt distinguishes the songs you selected from covers, extensions, re-renders and stems that stay in the library.
- **Keep both DJ decks in reach**: the desktop rack adjusts to the available height as well as the width, so the bottom controls stay in view when the window is short.
- **See how far Vevo2 has got** ([#643](https://github.com/timoncool/YuE2-Studio/issues/643)): the form shows the length of the melody you selected. While it runs, Studio shows elapsed time and the stage reported by the engine. Reported by chenqiang958-max.
- **Find the tempo and harmony tools for a backing track** ([#681](https://github.com/timoncool/YuE2-Studio/issues/681)): in local YuE2, open the melody controls outside Cover mode and select an accompaniment. The hint now explains why the buttons are not shown until a track is selected. Reported by Yury-1591.
- **Choose a trainer version for YuE2**: keep the trainer from 5.5 available for earlier runs. Changing the trainer filters the list of compatible bases.
- **Find compatible Flash adapters by model and role**: on HOT-Step, the adapter controls distinguish the language model (composition) from the DiT (sound). Search Hugging Face or use the indicated folder for compatible `.safetensors` files. A YuE2 or ACE-Step adapter is not a Flash adapter. No third-party Flash LoRA is bundled.
- **Work with a large library without redrawing every song** ([#680](https://github.com/timoncool/YuE2-Studio/issues/680)): adding or editing a song used to redraw the whole list, including all 1,553 entries in the reported library. The main list now draws the visible rows and a small buffer on either side.
- **Save a working score or export a separate MIDI copy** ([#672](https://github.com/timoncool/YuE2-Studio/issues/672), [#682](https://github.com/timoncool/YuE2-Studio/issues/682)): Save As on the ABC tab writes the current notation to an `.abc` file. Exporting a MIDI copy suggests a filename from the track's metadata without changing the file you are editing. Reported by Yury-1591.
- **Stop a VST3 scan without losing the plug-ins you already found** ([#693](https://github.com/timoncool/YuE2-Studio/issues/693), [#706](https://github.com/timoncool/YuE2-Studio/issues/706)): cancelling the system scan keeps the previous list and the folders you added yourself. You can add a folder directly instead of waiting for a full scan. Reported by warningholger-maker and turchidag.
- **See which part of a batch finished** ([#639](https://github.com/timoncool/YuE2-Studio/issues/639)): the notification accounts for how many takes you requested and how many finished. A failure to start HOT-Step for MiniMax Music3 is reported separately. Reported by Vebdigo.
- **See where a request to the writing assistant stopped** ([#627](https://github.com/timoncool/YuE2-Studio/issues/627)): Studio distinguishes a local assistant that exited from one that is running but not responding, and reports when its address has changed. Reported by xiayefu.

- **Choose a Flash memory mode without guessing what it turns off**: Serveurperso stages the work in Low VRAM mode and lets you set the decoder tile size. HOT-Step renders the whole song without a live preview in Low VRAM mode or with a Flash adapter. On audio.cpp, memory saving keeps streaming available, moves text encoding to the CPU and uses 64-frame decoder tiles.
- **Check what an update will install**: the update screen shows the release highlights in your interface language and names the engines in the download list. You can close it if there is nothing to install or Studio could not retrieve the plan.
- **Cancel a download in progress**: supported model and engine downloads, including HeartMuLa, now offer a Cancel button while files are arriving. You no longer have to quit Studio to stop the transfer.
- **Clear finished saves without interrupting a file being written**: successful saves disappear from the Files panel after two seconds. Closing the panel clears finished items and errors, not active writes.
- **Locate a quiet vocal in a Seed-VC mix** ([#673](https://github.com/timoncool/YuE2-Studio/issues/673)): the local log now shows levels for the isolated input, the converted voice and the vocal added to the mix. Look for `[Seed-VC] vocal mix` in `yue2-studio.log` before sharing any audio.
- **Identify the actual RVC training error** ([#696](https://github.com/timoncool/YuE2-Studio/issues/696)): the failure report separates a trainer exit from the optional ONNX CUDA provider warning. Feature extraction can run on the CPU while the trainer uses a different backend.
- **Give longer arrangements room to finish** ([#654](https://github.com/timoncool/YuE2-Studio/issues/654), [#657](https://github.com/timoncool/YuE2-Studio/issues/657), [#664](https://github.com/timoncool/YuE2-Studio/issues/664)): the automatic ABC limit now accounts for the source duration both when composing a score separately and when making a song. A 269.6-second source gets 5,400 tokens rather than 4,096. A limit you set manually still takes precedence.

- **See when an engine will load on demand**: Create distinguishes a ready installation that loads when you start a song from an engine you unloaded manually. Use Resume to bring the latter back.
- **Update ACE-Step and MiniMax Music3 on Windows from the catalogue**: the catalogue now lists the universal x64 runtime packages for both engines separately from their model files.
- **Update the local writing assistant**: Windows CUDA 12.4 and 13.5 packages move from llama.cpp b12887 to b13269. The assistant model is a separate download.

- **Start local karaoke with CrisperWhisper**: the recogniser list offers it first. You can still choose another recogniser for your language. If recognition fails, the message follows the song and recogniser you actually tried.
- **Choose a GPU by device rather than list position**: Vulkan uses the device index even when the list is reordered. If CUDA is hidden by an environment setting, the diagnostic distinguishes that from a missing driver.
- **See how far MIDI transcription got before you stopped it**: the job keeps the elapsed time and progress reached at cancellation instead of counting an interrupted file as complete.

### Fixed

- **Keep the audio if an OpenRouter song cannot be added to the library** ([#663](https://github.com/timoncool/YuE2-Studio/issues/663)): when the complete recording arrived but import failed, choose Save to library or download the WAV from the job card. Both use the saved audio without making another paid generation request.
- **Follow Chinese karaoke lyrics without extra spaces**: alignment now works with individual Han characters and keeps punctuation and Latin words together. Playback no longer inserts spaces between adjacent Chinese timing marks.
- **Keep the requested song language separate from the interface language**: CrisperWhisper uses the song language you supply rather than assuming the language of the Studio window.
- **Recognise an unfinished score before trying to sing it** ([#654](https://github.com/timoncool/YuE2-Studio/issues/654), [#657](https://github.com/timoncool/YuE2-Studio/issues/657), [#664](https://github.com/timoncool/YuE2-Studio/issues/664)): if the ABC ends in the middle of a part, Studio points to the token limit. Try the automatic limit or a shorter arrangement instead of adding a barline to an incomplete phrase.
- **See which GPU a Linux memory reading belongs to** ([#647](https://github.com/timoncool/YuE2-Studio/issues/647)): when the system exposes only the integrated GPU's memory counter, Studio no longer presents it as the selected discrete card's reading. Reported by hstraven71.
- **Find the startup log when ACE-Step exits** ([#660](https://github.com/timoncool/YuE2-Studio/issues/660)): the error identifies the stage and the location of `ace-server.log` instead of leaving you with exit code 1 alone.
- **Tell one failed transcription from another** ([#644](https://github.com/timoncool/YuE2-Studio/issues/644), [#679](https://github.com/timoncool/YuE2-Studio/issues/679)): Studio keeps the engine's error for the current job rather than showing an earlier attempt's message. This helps locate a note that could not be aligned to the beat grid.
- **Find YuE2 adapters without tags on Hugging Face**: the LoRA page also searches repository names and skips results tagged as tokenizers.
- **Keep the original song's LoRA settings when making a variation** ([#145](https://github.com/timoncool/YuE2-Studio/issues/145)): choosing another adapter or changing its strength for a repeat no longer changes the original song's settings in memory.
- **See the correct playback speed on the next track**: when the library player loads a different file, the speed control and the audio both return to 100%. The previous song's percentage no longer stays on screen.
- **Keep your Windows notification preference after updating**: Studio carries the old song notification setting over to the desktop player and avoids sending the same completion notice twice.
- **Transcribe vocal melodies longer than 160 seconds**: Studio splits long recordings into overlapping sections and joins the notes into one MIDI file. Cancelling transcription keeps the previous MIDI intact.
- **Reuse the actual seed and score of a YuE2 song** ([#623](https://github.com/timoncool/YuE2-Studio/issues/623), [#624](https://github.com/timoncool/YuE2-Studio/issues/624)): Repeat prompt recovers the resolved seed and score when saved, and editing the prompt no longer leaves the previous score check blocking generation. Reported by davidbsc.
- **Import MIDI chords with a doubled bass note**: a bass note repeated an octave higher no longer prevents the chord from being recognised. From [pull request #685](https://github.com/timoncool/YuE2-Studio/pull/685) by chengzuopeng.
- **Open Performance settings and MiniMax in German** ([#635](https://github.com/timoncool/YuE2-Studio/issues/635), [#658](https://github.com/timoncool/YuE2-Studio/issues/658), [#669](https://github.com/timoncool/YuE2-Studio/issues/669)): missing German labels could leave the window blank. From [pull request #629](https://github.com/timoncool/YuE2-Studio/pull/629) by Th3Tyr0x.
- **Keep both voices when transferring notes from ABC** ([#640](https://github.com/timoncool/YuE2-Studio/issues/640), [#670](https://github.com/timoncool/YuE2-Studio/issues/670)): the score keeps its `Vocal` and `Ins` definitions even with tabs, extra spaces or Windows line endings. You no longer need to remove a voice from the header.
- **Keep the lyrics in place across a short instrumental break** ([#665](https://github.com/timoncool/YuE2-Studio/issues/665)): a brief interlude could push the words of the first chorus into the following section. The alignment now accounts for that break.
- **Continue numbering verses past nine** ([#686](https://github.com/timoncool/YuE2-Studio/issues/686)): after `[Verse 10]`, the next suggested tag is `[Verse 11]`. Studio uses the highest number already in the lyrics. Reported by drdjeggers-cmyk.
- **Hear the original recording in the MIDI mixer** ([#634](https://github.com/timoncool/YuE2-Studio/issues/634)): the original track now goes through its own volume control. Turn it down to hear the transcription alone or bring it back to compare the notes with the recording. Reported by Yury-1591.
- **Import an older ACE-Step Studio LoRA folder with mixed-case extensions** ([#631](https://github.com/timoncool/YuE2-Studio/issues/631)): choose ACE-Step, open LoRA and import the original folder. The importer recognises the files without renaming them or changing the source. Reported by john-data-chen.
- **See the status of the engine you selected** ([#630](https://github.com/timoncool/YuE2-Studio/issues/630)): the sidebar could show YuE2's status while ACE-Step was selected. Studio now checks the ACE-Step process and ignores late replies from the previous engine. Reported by john-data-chen.
- **Keep a CPU-only HOT-Step installation on the CPU** ([#642](https://github.com/timoncool/YuE2-Studio/issues/642)): on Windows, Auto could request CUDA0 from an older CPU-only package when it detected an NVIDIA card. It now respects the installed package. Reported by chenqiang958-max.
- **Use the duration you chose for MuLaCover** ([#641](https://github.com/timoncool/YuE2-Studio/issues/641)): a 40-second selection now reaches audio.cpp as 40 seconds instead of the 20-second default. Reported by chenqiang958-max.
- **Retry a stalled update** ([#699](https://github.com/timoncool/YuE2-Studio/issues/699)): the downloader stops waiting after a minute with no incoming data. A slow download can still take longer than a minute as long as data keeps arriving.
- **Download NVIDIA libraries when the server refuses partial requests** ([#705](https://github.com/timoncool/YuE2-Studio/issues/705)): Studio retries the file in a single transfer from the same official source. Reported by Spectr-20.

- **Reopen Stable Audio Small after restarting Studio** ([#662](https://github.com/timoncool/YuE2-Studio/issues/662)): the saved audio.cpp selection no longer switches through MiniMax. Stable Audio Medium for HOT-Step is a separate package.
- **Use an imported RVC checkpoint that specifies its sample rate in Hz** ([#675](https://github.com/timoncool/YuE2-Studio/issues/675)): an older native worker could interpret 40,000 Hz as 40,000 kHz. For this exact thousandfold mismatch, Auto can retry with an installed audio.cpp backend. Studio leaves the checkpoint and any explicit backend choice untouched.
- **Keep a GPU visible when the system also lists a DLA accelerator** ([#702](https://github.com/timoncool/YuE2-Studio/issues/702)): Studio skips the non-graphics entry without changing the GPU indices used for memory readings. This does not add CUDA support for Windows on Arm.
- **Use the right memory reading when deciding whether to keep a model loaded** ([#633](https://github.com/timoncool/YuE2-Studio/issues/633)): Studio recognises HIP as GPU execution. Auto no longer bases that decision on free memory from a different Vulkan adapter.
- **See what the writing assistant can edit** ([#709](https://github.com/timoncool/YuE2-Studio/issues/709)): the assistant card and the hint in Simple mode now describe work on style and lyrics. For changes to the notes, use Revise in the score editor.
- **Keep the selected tracks when opening imported MIDI in the editor**: Studio passes the result of your track and grid choices to the editor rather than reopening all the tracks in the original file.
- **Keep the first ACE-Step error when switching engines** ([#678](https://github.com/timoncool/YuE2-Studio/issues/678)): if the process exits during the switch, its error is no longer overwritten by a later startup failure.
- **Keep deck A playing when changing deck B** ([#632](https://github.com/timoncool/YuE2-Studio/issues/632)): reordering the list or finishing a late load on the second deck no longer resets the first deck's track and position.

- **Keep tempo changes when importing MIDI into Create** ([#257](https://github.com/timoncool/YuE2-Studio/issues/257)): the editor can use the imported tempo map instead of applying the first tempo to the entire file. This does not guarantee alignment to a live recording without a tempo map.
- **Avoid accepting a save from an old MIDI editor window** ([#667](https://github.com/timoncool/YuE2-Studio/issues/667)): Studio ignores messages from a detached editor. We did not reproduce the separately reported loss of MIDI meta events in a two-track export.

- **Keep a completed recording when Windows briefly locks the destination**: Studio retries the final file operation rather than generating the music again. It leaves an existing file alone.
- **Resume an interrupted music library move**: Studio checks the files already copied, reuses matching ones and copies missing media. It refuses to overwrite a different catalogue or changed recordings.
- **Keep a training run from losing the GPU to a queued song** ([#655](https://github.com/timoncool/YuE2-Studio/issues/655), [#707](https://github.com/timoncool/YuE2-Studio/issues/707)): Studio checks whether training owns the card before other work starts. Wait for training to finish or stop it before retrying a render or separation.
- **Keep karaoke highlighting on the sung words**: a missing first word no longer pushes highlighting past the next word, and an unsung outro does not borrow the timing of the last chorus.
- **Match repeated lyrics to their own sections**: a numbered chorus keeps its words after an instrumental intro. Reimporting a score preserves repeated vocal section tags instead of treating an instrumental section as a place for lyrics.
- **Retry a damaged engine installation**: Studio checks the installed runtime files against the catalogue even when a damaged file has the expected size. Cancelling a replacement keeps the previous installation.
- **Keep adapter searches separate for ACE-Step and MiniMax**: the search checks the selected family and declared base instead of inferring compatibility from generic file keys. Full models are not offered as adapters.

- **See why YuE2 rejected a long request**: the engine now returns the reason for a failed job. For example, a prompt that exceeds the available context can be distinguished from an engine failure. Shorten the prompt before trying the same request again.
- **Finish transcribing a recording cut off during its last note** ([#644](https://github.com/timoncool/YuE2-Studio/issues/644), [#676](https://github.com/timoncool/YuE2-Studio/issues/676), [#679](https://github.com/timoncool/YuE2-Studio/issues/679)): if the recording ends with less than one subdivision of that note, YuE2 drops the fragment instead of rejecting the score. Notes elsewhere can still fail to fit the grid. The error now includes pitch and timing to help locate them.

## 2026-12-02 — 5.5.0

### Added

- **Use the studio in Hungarian**: choose Magyar in Settings, or let Studio follow a Hungarian system language. The window, news, genre and style hints and the audio editor are in Hungarian. Built on the community translation by infomanus-no1, completed for everything added since.
- **Use the studio in German**: choose Deutsch in Settings, or let Studio follow a German system language. The window, hints, error messages and the songbook's syllables are in German. From [pull request #622](https://github.com/timoncool/YuE2-Studio/pull/622) by Th3Tyr0x, completed for everything added since 5.0.0.
- **Train LoRA on Linux** ([#603](https://github.com/timoncool/YuE2-Studio/issues/603)): the training pack installs a Linux build of the HOT-Step trainer for CUDA 13 or CUDA 12, chosen by your card and driver, instead of refusing the Windows build. Reported by rio-800.
- **Search the recordings of a training dataset** ([#590](https://github.com/timoncool/YuE2-Studio/issues/590)): find a recording by title, lyrics or style across all pages, with Ctrl+F, a clear button and a line when nothing matches. The dataset no longer has to be shown on one long page to search it.

- **Record from your microphone and find your takes in the library**: choose an input, watch the level and countdown, and see whether the take is long enough to keep. The recorder warns about quiet or clipped sound and stops at its time limit (up to 10 minutes). A recording indicator lets you stop and save from any screen. Start a take under Library → Import; saved takes and imported audio files appear under Recordings without reloading.
- **Use the library, microphone or an audio file wherever you pick a sound** ([#610](https://github.com/timoncool/YuE2-Studio/issues/610)): use the same picker in Tools, for supported song inputs and voice samples, and when adding training material. Files and takes you bring in become library tracks. The mastering reference can be a library track or a file, and the picker leaves out the track being mastered. The file picker accepts formats Studio can decode, including MP4, CAF, MKA and AIFC, and rejects unsupported Opus or WebM files before import. Reported by Pankovea.
- **Choose the piece of a song to use as a voice sample**: listen and trim the sample on a waveform. Studio uses the vocal stem when the song has one, and takes the strongest 25 seconds of a long sample if you leave it untrimmed. You can also start vocal separation from the replacement form.
- **Write and create an ACE-Step song from an idea**: use ACE-Step's own planner to write the style and lyrics, complete song details, or do the writing and generation in one action. Undo restores the lyrics, style, song details and duration the planner replaced. The planner and source analysis are also available through MCP.
- **Pick the ACE-Step synthesis model for one song**: choose and download turbo, SFT, base, XL, community merges or Regrind from the signed list, with variants from Q4 through Q8 and MXFP4. Steps, shift and solver defaults follow the chosen model. The form also exposes voice, Think and planning strength, guidance presets, the language-model and synthesis stages, and LoRA group scales and fades.
- **Use all seven ACE-Step tasks from Create**: the source card lets you audition a song, choose cover and repaint options, supply a timbre reference, or ask the engine to describe the source or return its audio codes. Add Track, Extract and Complete now work for a new song on a base synthesis model, not just when replaying an imported take, and the form points to downloaded base models when one is needed.
- **Write a structured MiniMax Music3 caption and check the prompt before generating**: fill in global metadata, vocal details and arrangement separately. Create shows an exact or estimated count against the 5,000-token limit, warns about words the engine drops after a section tag or a caption that does not say who sings, and stops an overlong prompt before it reaches the GPU.
- **Choose MiniMax Music3 model files for one generation**: the Components card shows the installed LM, depth, condition, DiT and VAE files by role and names your set's defaults. You can substitute a complete set of five for that request without changing the default set.
- **Replace a singing voice with SoulX-Singer**: pick it alongside RVC and Seed-VC on the same form. Supply a 1–25 second voice sample and the new library take keeps the original accompaniment.
- **Download several catalogue voices in one go**: tick voices one by one or select every voice shown. The catalogue shows the count and total size, then downloads the selection in order.
- **Transcribe a sung or hummed melody to MIDI**: choose ROSVOT under Vocal melody for notes timed to the words, alongside MuScriptor. Studio suggests Vocal melody when the track came from the microphone and remembers which model was used when you reopen a track's MIDI.
- **Choose where each audio tool runs**: leave it on Auto or choose the graphics card or CPU independently for separation, MIDI, restoration, sound effects, sound for video and audio.cpp voice replacement, including Seed-VC. Recognition has its own device setting. The picker shows the build each choice uses on your computer; tool device settings are also available through MCP.
- **Compare voice replacement and restoration results with the original** ([#613](https://github.com/timoncool/YuE2-Studio/issues/613)): listen before and after in the result card, open the result in the library, or save it as WAV. If the original is unavailable, you can still play the result. Restore now says that it repairs compression artifacts and does not rebuild cut-off frequencies, and warns before it is run on a separated stem. Reported by Pankovea.
- **Start a song from the notes you just transcribed**: use Song from notes in the MIDI result to bring those notes into Create without exporting and importing the MIDI yourself.
- **Put recognised words into the lyrics field**: send the transcript from the recognition result straight to Create when the selected model takes lyrics. Cancelling the transfer leaves the transcript available.
- **Jump to a line or word by clicking the karaoke lyrics** ([#601](https://github.com/timoncool/YuE2-Studio/issues/601)): select a line to hear it from the start, or a timed word to hear it from there, including in the fullscreen player. Requested by XBben8972.
- **Compare and rate songs side by side** ([#609](https://github.com/timoncool/YuE2-Studio/issues/609)): open Compare from a song's menu or select two playable songs in the library. Switch between them at the same playback position, keep one, or move the other to the bin. Rate songs in the comparison, library, player or song details, and sort or filter the library by rating. Replacing one side keeps your position and pause, and holding a rating key rates one song. Requested by Pankovea.
- **Start a score from your own melody**: hum or play a melody, import MIDI, pick a recording, compose from scratch, or continue an existing score. Before you create a song, the score card tells you if the engine cannot sing the score and offers a fix.

### Changed

- **Vocal replacement is laid out like the rest of the studio**: song and voice side by side with the same fields, one row with the reason and the Replace vocal button, tabs named Replace, Voices and Your voice. Voice training asks for its download with one button at the bottom instead of a list of component names.
- **Calmer Create, Tools, LoRA and DJ screens**: the Score card says in one line what happens and uses the same buttons as the rest of the form; quality settings read Score variety, Performance and Model default; the engine revision and quantisation are no longer shown under Advanced. Every tool card keeps its main button on the right with the reason beside it, and a model's non-commercial licence is said once at the model. LoRA import is a button above your list. On screens up to 1000 pixels high both DJ decks fit without scrolling. The model settings popover closes when Settings opens instead of staying on top.
- **Models and engines is one clear page**: three tabs — Models grouped by what you make (songs with vocals, instrumental and sound, covers and voice), Engines with versions and updates, Storage with the models folder. Each model appears once with its engine as a label; variants on other engines open from the same card. An available update sits above the tabs, and a link from Create about a missing model opens that model. On the update screen the sidebar marks Models.
- **Linux package installs the sound library it needs**: the .deb now depends on ALSA (`libasound2`, or `libasound2t64` on Ubuntu 24.04), so the studio starts on a clean system instead of stopping with a missing `libasound.so.2`.
- **Less text on screen**: a hint under a setting is now at most a couple of lines with what matters (size, cost, limits), and the rest of the explanation opens from a «?» beside its label — engine settings, covers, file tags, model storage, Ruach and your own model, export, normalisation, the MIDI editor, training and the agent panels. Anonymous statistics are one line, with the full list under What is sent. Error messages about memory and the processor are shorter.
- **Install and refresh components from one signed catalogue** ([#570](https://github.com/timoncool/YuE2-Studio/issues/570), [#588](https://github.com/timoncool/YuE2-Studio/issues/588), [#599](https://github.com/timoncool/YuE2-Studio/issues/599), [#605](https://github.com/timoncool/YuE2-Studio/issues/605)): the new list replaces the 5.0.0 channel whose checks could fail in data paths with spaces or non-ASCII characters. It covers supported engine builds, model sets, tool weights and voice downloads, checks daily or on demand, and shows the list number, source and check status in Models and engines and Diagnostics. Studio cleans up obsolete 5.0.0 engine packages. If a song used one of them, choose ACE-Step or MiniMax again before regenerating it. Reported by LFR-studio and imbalon.
- **Install weights in Studio instead of moving files by hand** ([#569](https://github.com/timoncool/YuE2-Studio/issues/569), [#572](https://github.com/timoncool/YuE2-Studio/issues/572)): use a download button with progress and Cancel for Vevo2, MiDashengLM-Gen, Magenta RealTime 2, MiniMax-H3, MuLaCover, audio.cpp MiniMax Music3, ControlFoley, MOSS-SoundEffect and Seed-VC. The installer brings in the runtime where needed and checks the files it installs. Reported by isasadko-ops.
- **Choose and download a complete YuE2, ACE-Step or MiniMax quality set** ([#588](https://github.com/timoncool/YuE2-Studio/issues/588), [#577](https://github.com/timoncool/YuE2-Studio/issues/577)): Create and Settings use the same named choices, sizes and memory recommendations, with advanced variants separate. ACE-Step and MiniMax have engine cards of their own and work without the YuE2 weights installed. One download handles the required engine and weights; ACE-Step and MiniMax can reuse matching weights from an earlier Studio installation; their runtime and weights install as one job that keeps going after you close the picker and cancels as a whole. First run uses the same YuE2 set names and memory figures as Create.
- **See which quality set fits your computer**: YuE2 now recommends Balanced for 8 GB cards and starts recommending Q8_0 at 9 GB. Out-of-memory messages name the smaller set suited to the card. Native recommendations on a Mac leave memory for macOS, and RTX 50 set labels identify the quality level and the CUDA 13 driver requirement.
- **Keep downloads moving when a source is unavailable**: downloads no longer wait for a separate channel check before trying mirrors, and pinned files can use HF-Mirror if the original address and catalogue mirrors fail. Apollo restoration weights now also have a checksum check.
- **Manage models and engines on one Settings page**: find readiness, quality sets, per-model downloads, version and file details, storage and add-ons together. Your own YuE2 set starts folded. Deleting a YuE2 set asks first and identifies shared files; engine updates show their size and can be cancelled. Old Engines and Updates links still open the combined page.
- **See and retry model and engine updates without losing your place**: the sidebar counts waiting updates and links to the one-click update plan. The plan distinguishes queued, downloading and finished items and explains what is kept if an update fails. When the service is offline, one notice offers Restart or Retry, and the cards recover when it comes back. Catalogue checks distinguish a list that cannot be reached or was rejected from an ordinary check with nothing newer.
- **Find device and memory controls first in Performance**: the former Local engine section opens on processor or graphics card, memory and batching controls. A custom executable and YuE2 fine tuning stay folded until needed, with logs and system information under one Diagnostics section.
- **Find the cover model under Covers**: the former Providers section is now Cloud and network, while the cover model is chosen where covers are configured. Covers distinguishes a missing OpenRouter key from a model list that is still loading and keeps the last loaded list during refresh.
- **Find the right model and controls faster in Create**: search the local and cloud model list, read what each model does and see experimental labels before downloading. The form shows the model's own controls, with less-used options folded and sampling controls for HeartMuLa and Stable Audio under Generation settings. Seed fields say when leaving them empty makes them random.
- **Keep generation, repeat options and playlist selection together**: the split Create button works with Ctrl+Enter. Its Without stopping option is available for every local model, with a pause in minutes, a countdown that does not restart on edits and a visible Stop. The playlist picker shows artwork and song counts, and Only instrumental is a switch in the lyrics card.
- **See what stopped Create and where to fix it**: a missing field opens its card and receives focus, and an unreadable prompt or score file shows its error at the import control. Engine and model preparation errors appear in the interface language with the original details available for reporting, rather than as duplicate notices with internal IDs. Job cards show localised generation and stopping stages, including on ACE-Step and MiniMax.
- **Follow the section tags in YuE2 lyrics by default** ([#574](https://github.com/timoncool/YuE2-Studio/issues/574)): an intro or other section without words keeps the vocal quiet while the accompaniment continues. Lyrics without tags are still planned freely. Reported by zaork.
- **Find a tool without losing the selected track**: Tools shows a list beside one open tool, with a track bar shared across tools and a direct link to each tool. Model cards show what the models do, size or install state, and where they run; the Stems card now puts the separation choice there, and Recognise text uses the same style of model and language pickers.
- **Manage and apply voices in their own section** ([#618](https://github.com/timoncool/YuE2-Studio/issues/618)): Voices in the sidebar now holds owned RVC files, the catalogue, applying a voice to a track and voice training, separate from LoRA. Catalogue cards show RVC version, sample rate, training epochs and licence when supplied and can be searched or filtered. In Create, an optional voice-replacement take keeps its own pitch and closeness settings, including when queued through MCP. When Replace vocal is unavailable, the button says what is missing and offers the action that lifts it. Reported by Yury-1591.
- **Train an RVC voice from recordings alone**: voice training no longer downloads the song captioner, looks for lyrics or marks recordings as missing words and style. Create a dataset from a microphone take or add more takes alongside library tracks and files.
- **Read training requirements before downloading**: training shows plain model and component names and explains presets and custom bases without build hashes or quantisation jargon. The LoRA page gives file import the main action and folder import a separate button.
- **Preview what an old Studio library will bring over**: Library → Import finds ACE-Step and MiniMax in their standard data folders and Windows install locations. Preview the songs, playlists, number of new songs, copy size and missing files before importing. Copy options are folded with everything selected by default, and an active transfer is shown by source. The guide explains what to keep from the old installation until the move is done and which model to start with on a small machine, from [pull request #575](https://github.com/timoncool/YuE2-Studio/pull/575) by john-data-chen. A folder of ACE-Step Studio LoRA imports into the ACE library with its model and slot ([#578](https://github.com/timoncool/YuE2-Studio/issues/578)), and Create for ACE-Step has the settings of the old ACE-Step Studio ([#579](https://github.com/timoncool/YuE2-Studio/issues/579)). Reported by john-data-chen.
- **Read the songbook phrase by phrase**: for Studio scores without words in the notation, each lyric line sits under its sung phrase, with chords over the matching syllables. Words already in the score keep their place. The songbook uses step controls for transposition and capo, with chord shapes, lyrics language, numbered notation and Print A4 in the same window.
- **Mix and pick the next track on one DJ screen**: on a wide window the library stays below the decks and the crossfader stays in reach. Narrow windows keep the single-column layout.
- **Find song actions by what you want to do**: play, queue and library actions come first; the rest are grouped under sound changes, notes, making another version and export. Karaoke is under Notes, video is under Export, and Delete stays apart. Esc closes song details.
- **See how much a track clipped after normalization**: the sound processing result labels the peak clipping figure and gives it in parts per million instead of showing a bare number.
- **Get clearer errors and more usable controls throughout the studio**: warnings and failures say what happened and keep raw messages under Details. Where available, Retry, Diagnostics and Report a problem are next to the error. Searchable choices, visible focus, larger targets and layouts that fit narrow windows make controls easier to use. Cancelled downloads no longer show as errors.
- **Find new items in the sidebar**: News shows the number of new items so you can tell when there is something to read.
- **Find first-song instructions, current screens and speed figures in the guides**: the README links to platform guides and a gallery of the updated studio, while the site puts speed by graphics card in view and groups detailed benchmarks, extra samples and reviews together. The Portuguese README uses European Portuguese.
- **Edit score parts without losing the full MIDI** ([#614](https://github.com/timoncool/YuE2-Studio/issues/614)): apply edits to vocal, instrument and chord tracks while keeping chord symbols and sections. The editor keeps the full MIDI alongside the notation when you reopen the score and identifies unreadable chords by bar and beat. The chord grid switches to 1/32 when 1/16 would merge two different chord starts. Requested by ShalliWu.
- **Queue vocal replacements and preview a fragment first**: replacements from Voices, the song menu or MCP wait their turn, can be cancelled, and survive a restart. Seed-VC and SoulX install with progress and Cancel. Voice training takes its name from the dataset and installs the voice when training finishes.
- **Control DJ access and stem separation** ([#595](https://github.com/timoncool/YuE2-Studio/issues/595)): show or hide DJ in the sidebar without removing it from the player bar. Stem separation shows its current stage and offers Cancel while running or Retry after a failure.
- **Get one ready notification for a single-song job**: the first song can announce itself early; the final notice reports the track count for a multi-song job without repeating a single-song notice.
- **Give active engines more time to start**: Studio waits while the engine is doing startup work instead of stopping after a fixed minute. If startup stalls, the error includes the last line of the startup log.
- **Reorder songs in playlists and albums**: move a song up or down without moving hidden songs out of place.
- **Vulkan on integrated, AMD and Intel cards sends work in smaller pieces**: Windows stopped such a card in the middle of a song (`ggml_vulkan: device lost`) when one batch of work ran past its two-second watchdog. Studio now hands the engine one graph node at a time on integrated cards and eight on other discrete non-NVIDIA cards, and after a reset on a card it keeps that card in the most careful mode.
- **A second download of the same kind waits for the first**: starting stems or MIDI while their model was still downloading failed with "another download is already running"; the job now waits, then uses the finished file or reports the same download error.
- **Recognition, RoFormer separation and HOT-Step covers run on the card you chose**: Parakeet and RoFormer run in a worker process pinned to the selected NVIDIA card, and ace-server gets its device through `GGML_BACKEND` instead of an argument it rejected.
- **HOT-Step covers and Stable Audio 3 training use HOT-Step 1.6.0, and the LoRA trainer moves to HOT-Step a67f6cba**: the trainer reads preparation manifests up to 1 GiB instead of 16 MiB ([#589](https://github.com/timoncool/YuE2-Studio/issues/589)), writes a checkpoint to a temporary file and replaces the previous one only when it is complete, and stops on a broken step instead of saving a damaged adapter. Builds for CUDA 12 cards and for computers without an NVIDIA card are published for Audio to MIDI.
- **The writing assistant runs on llama.cpp b12887** (b12556 before) on Windows, Linux and macOS. The CUDA libraries that come with it on Windows are the same files as before, so an assistant already set up on CUDA does not download them again.
- **ACE-Step's planner asks for a song the way the model was trained**: writing a song from an idea now always tells ACE-Step whether the song is sung or instrumental, so a request for a sung song no longer reaches the model in a form it never saw. Studio installs the updated ACE-Step engine on Windows, Linux and macOS.
- **A newer ACE-Step or MiniMax engine is offered as an update**: when an earlier engine build is installed, the update screen lists the new one with both versions and its size, and the engine's card in Models and engines shows "Engine update available" with an Update button. Songs keep running on the installed engine until the new one is in place.
- **Engine start failures name what was missing**: anonymous reports and the window say which library or build folder was not found, why runtime libraries could not install, or which CUDA driver or card threshold was not met, without file paths.

### Fixed

- **ACE-Step and MiniMax start on a set you already have**: until you choose a quality, Create uses a downloaded set instead of asking to download the recommended one.
- **The model badge on a song is in the window's language**: Fast, Light, Balanced and the other set names on library rows are translated, and a song made with your own model says so instead of showing `own`.
- **The selected graphics card stays selected after a restart** ([#597](https://github.com/timoncool/YuE2-Studio/issues/597), [#598](https://github.com/timoncool/YuE2-Studio/issues/598)): Studio identifies the card even if device order changes, applies the saved choice on Vulkan as well as CUDA, and sizes Vulkan work for that card rather than the first device. If the choice cannot be saved, Studio says so. Microphones with the same name are told apart the same way.
- **Stems stay together during playback** ([#598](https://github.com/timoncool/YuE2-Studio/issues/598)): all stems play from the same clock, so they no longer drop in and out independently. Seek and set a loop before the first play, and loop without a gap or unbounded memory use on long tracks.
- **Separation opens Windows files with Cyrillic and other non-ASCII paths**: the BSRoformer.cpp 0.1.2 build handles those paths even when Windows has not assigned a short name.
- **Describe by ear uses the GPU when you choose it** ([#573](https://github.com/timoncool/YuE2-Studio/issues/573), [#204](https://github.com/timoncool/YuE2-Studio/issues/204)): the listening pack now installs the CUDA captioner for GPU work instead of a CPU-only build. Reported by zaork and passerbyworldx-bit.
- **Engine start says when Windows App Control blocked it**: if Smart App Control or App Control refused to run YuE2 or HOT-Step, the message names the block and points to the Windows setting instead of showing only an error code.
- **Old library songs carry over even when some files are missing** ([#576](https://github.com/timoncool/YuE2-Studio/issues/576)): a missing cover, stem, take or even the main audio no longer skips an otherwise readable song. Missing files stay marked for a later import, and an unreadable song no longer stops the rest from importing. A repeated import clears deferred stems, MIDI and latents it copied and counts the song as updated. Reported by john-data-chen.
- **Saving an OpenRouter key does not change your providers or models**: saving refreshes the model pickers and only fills in a default for an empty model already set to use OpenRouter. Local recognition, an assistant set to Off and existing model choices stay as they are.
- **OpenRouter refusals say what went wrong**: music, covers and other requests distinguish an invalid key, missing credits, an unavailable model or a rate limit rather than just showing an HTTP error.
- **MilkDrop fills the visualizer at Windows display scaling** ([#571](https://github.com/timoncool/YuE2-Studio/issues/571)): the picture fills its canvas at scales such as 125% and 150%, instead of leaving part of the view black. Reported by Kraska153.
- **The MIDI editor gets past Starting** ([#587](https://github.com/timoncool/YuE2-Studio/issues/587), [#592](https://github.com/timoncool/YuE2-Studio/issues/592)): the editor no longer misses its ready signal. The MIDI tool also keeps showing the selected track if a request for the previous track finishes late. Reported by imbalon.
- **Transcribed MIDI keeps the track's tempo** ([#584](https://github.com/timoncool/YuE2-Studio/issues/584)): both MIDI models use the score tempo, generation BPM or measured beat instead of a fixed 120 BPM, so bars stay in place when you make a score from the MIDI. Reported by Yury-1591.
- **Score PDFs keep chord sharps and flats** ([#583](https://github.com/timoncool/YuE2-Studio/issues/583)): accidentals print instead of disappearing, and an accidental in a raised chord extension stays on the same baseline as its number. Reported by Yury-1591, fixed in [pull request #586](https://github.com/timoncool/YuE2-Studio/pull/586) by chengzuopeng.
- **The lyrics field keeps typed stress marks and the caret** ([#596](https://github.com/timoncool/YuE2-Studio/issues/596), [#612](https://github.com/timoncool/YuE2-Studio/issues/612)): a stress mark entered with Alt+0769 remains in the text and can be undone. A quick tag goes at the caret without sending it to the end; before you place a caret, tags append as before. Reported by Yury-1591 and Pankovea.
- **Score playback scrolls the score, not the page** ([#612](https://github.com/timoncool/YuE2-Studio/issues/612)): following the playing notes no longer pulls the rest of Create away from you.
- **ACE-Step detects the vocal language from the words**: Auto uses the script of the lyrics, or of the idea when the planner writes the song, instead of forcing English. The ACE-Step form, synthesis choices and source card also have Portuguese labels.
- **Albums and DJ mode use your interface language**: DJ controls and album actions are translated in all studio languages. The album page refers to albums rather than playlists, and its Back button no longer covers the artwork.
- **Native RVC converts full-length songs** ([#619](https://github.com/timoncool/YuE2-Studio/issues/619)): long vocals are converted in overlapping sections and joined without changing their timing against the accompaniment. One take holds the converter for all its sections, and the queue shows progress only for takes waiting in it. Reported by lipwah.
- **Video exports keep more detail in moving backgrounds** ([#593](https://github.com/timoncool/YuE2-Studio/issues/593)): WebCodecs uses a higher default bitrate with variable bitrate and quality mode. WebAssembly export captures higher-quality frames and uses a higher-quality H.264 setting. Reported by Mobilfox76.
- **LoRA model downloads no longer hold up Create** ([#611](https://github.com/timoncool/YuE2-Studio/issues/611)): required models download before training takes the engine. A failed download offers Retry, and the captioner download can be cancelled.
- **Recognise cover lyrics from the saved vocal** ([#604](https://github.com/timoncool/YuE2-Studio/issues/604)): Studio uses the saved vocal stem for covers. OpenRouter receives chunks split at quiet points, and Studio puts the recognised words back on the original timeline.
- **See why the audio.cpp server did not start** ([#600](https://github.com/timoncool/YuE2-Studio/issues/600)): Studio distinguishes a Windows launch refusal from an engine exit, skips unused library paths, and keeps the failed server's output after a restart.
- **Playback keeps its sound after a render**: Studio keeps one playback audio graph, and renaming the playing song no longer breaks seeking from the lyrics.
- **See why a microphone take ended without saving**: the recorder reports a lost input device or failed save instead of silently resetting.
- **Automatic covers stop retrying a refused key or missing credits**: change the OpenRouter key or complete a successful manual retry to resume automatic covers.
- **The audio editor follows the Studio language**: AudioMass menus, dialogs, titles, help, the tempo hint and its load and decode errors are available in all Studio languages.
- **A score interrupted by closing Studio can be retried** ([#266](https://github.com/timoncool/YuE2-Studio/issues/266), [#267](https://github.com/timoncool/YuE2-Studio/issues/267)): a score that was being made when Studio or the engine stopped answered "yue-server returned 404: job not found" after the restart. It now shows that it was interrupted and offers Retry with the same source.
- **The Create button is reachable in a low window** ([#620](https://github.com/timoncool/YuE2-Studio/issues/620)): in a window up to 720 px high the fields and the Create button scroll together, so the button no longer stays below the bottom edge on Linux. Reported by yumsudo14.
- **Karaoke through OpenRouter handles long songs**: a long song failed with "413 Payload Too Large"; the recording now goes in pieces split at quiet points, and each word keeps its time.
- **Library tracks reach cloud recognition in their own format**: an imported MP4 or M4A was sent as WAV; Studio now sends the real format and refuses a format it cannot name instead of guessing.
- **Cancel stops RoFormer separation right away**: separation kept computing after Cancel; it now stops the worker, and a Cancel that arrives while the stems are being saved says it is too late instead of reporting a cancel that did not happen.
- **ACE-Step planning and source analysis keep the newest request**: a newer plan or analysis is no longer cancelled or overwritten by an older one, and an abandoned analysis stops on the engine.
- **A microphone take survives leaving the screen**: stopping from the indicator selects the take in the form that started it, replacing a take keeps the earlier library track, and a recording failure after you leave the form is shown once.
- **Score drafts open on a plain-HTTP LAN address and keep the newer draft**: the editor could not start a draft over HTTP from another computer, and returning to Create could replace a newer draft with an older one.
- **The ACE-Step DiT you chose stays chosen when a download finishes**.
- **Pinned downloads keep their signed checksum**: the SHA-256 from the signed catalogue stays with the file chosen for download, and MIDI weights follow the current catalogue entry instead of a cached copy.

## 2026-11-21 — 5.0.0

### Added

- **Bring songs from ACE-Step Studio and MiniMax Music3 Studio into the YuE2 library** ([#291](https://github.com/timoncool/YuE2-Studio/pull/291), [#525](https://github.com/timoncool/YuE2-Studio/pull/525)): open Library → Import → ACE-Step or MiniMax library. Select the old installation, or point Studio at the folder containing library.sqlite for a portable copy. The preview shows the songs and playlists before you copy anything. Your playlist order and song settings carry over, and the source library stays in place. You can import just the library records or copy the media into YuE2. Repeating an import skips records it already imported. Start a new take from a supported imported song with its native engine, including ACE-Step cover and repaint when the source latent is present.
- **Choose the engine, model and its controls in Create** ([#286](https://github.com/timoncool/YuE2-Studio/pull/286), [#389](https://github.com/timoncool/YuE2-Studio/pull/389), [#414](https://github.com/timoncool/YuE2-Studio/pull/414), [#459](https://github.com/timoncool/YuE2-Studio/pull/459)): the selector covers local YuE2, native ACE-Step and MiniMax Music3, audio.cpp, HOT-Step and OpenRouter. Create shows what you requested and what the service is using. OpenRouter lists music-capable models and exposes the parameters each provider advertises. It can generate without a local YuE2 model after you connect your account.
- **Install and update signed music engines from one page** ([#533](https://github.com/timoncool/YuE2-Studio/pull/533), [#537](https://github.com/timoncool/YuE2-Studio/pull/537), [#543](https://github.com/timoncool/YuE2-Studio/pull/543), [#548](https://github.com/timoncool/YuE2-Studio/pull/548), [#552](https://github.com/timoncool/YuE2-Studio/pull/552), [#561](https://github.com/timoncool/YuE2-Studio/pull/561)): on Windows, open Engines and Updates and choose Install beside ACE-Step or MiniMax. The first installation of the 5.0 runtimes downloads about 535 MiB per engine, with model weights listed separately. The page shows the available and installed versions, source, compatibility, model readiness and download progress. An engine in use finishes its job before a verified replacement takes over. You can cancel a download or restore the previous verified package, including offline. An update notice links to the page and is remembered across restarts for the same version.
- **Use LoRA and the original controls with native ACE-Step and MiniMax** ([#477](https://github.com/timoncool/YuE2-Studio/pull/477), [#480](https://github.com/timoncool/YuE2-Studio/pull/480)): ACE-Step lists compatible 2B and XL adapters. MiniMax exposes separate language-model and diffusion strengths. Replay restores the saved controls and adapter settings when the required files are available.
- **Generate and replay HeartMuLa songs through audio.cpp** ([#324](https://github.com/timoncool/YuE2-Studio/pull/324), [#332](https://github.com/timoncool/YuE2-Studio/pull/332)): Create takes lyrics and style tags with HeartMuLa's own sampling controls. Studio can install the weights from its model card. Replaying a saved take restores its settings.
- **Generate singing from text with Vevo2** ([#324](https://github.com/timoncool/YuE2-Studio/pull/324), [#429](https://github.com/timoncool/YuE2-Studio/pull/429)): supply a voice reference and optionally a separate melody reference. The supported Q8_0 GGUF is 3,242,129,792 bytes. Select the folder containing the verified file in Create.
- **Generate instrumentals with Magenta RealTime 2** ([#328](https://github.com/timoncool/YuE2-Studio/pull/328), [#440](https://github.com/timoncool/YuE2-Studio/pull/440)): describe a style and optionally supply an audio reference. The installation card shows where to place the supported Small F16 file (1.42 GiB).
- **Generate a sound scene with MiDashengLM-Gen** ([#324](https://github.com/timoncool/YuE2-Studio/pull/324), [#423](https://github.com/timoncool/YuE2-Studio/pull/423), [#440](https://github.com/timoncool/YuE2-Studio/pull/440)): fill in the music, speech, effects and ambience you want. Speech is optional. The duration field is a budget, and the resulting clip can be shorter. The installation card identifies the Q8_0 file (3.15 GiB).
- **Generate and replay with experimental MiniMax-H3** ([#326](https://github.com/timoncool/YuE2-Studio/pull/326), [#418](https://github.com/timoncool/YuE2-Studio/pull/418)): the local audio.cpp option takes a prompt and stores the effective controls with the take. The model card provides manual weight setup and checks the required files. This is a separate option from native MiniMax Music3.
- **Generate with Stable Audio 3 Small Music through audio.cpp** ([#338](https://github.com/timoncool/YuE2-Studio/pull/338)): choose Small Music in Create and set the duration, seed and diffusion controls for that model. The Q8_0 route is separate from HOT-Step Medium.
- **Generate and train HeartMuLa or Stable Audio 3 Medium through HOT-Step** ([#362](https://github.com/timoncool/YuE2-Studio/pull/362), [#369](https://github.com/timoncool/YuE2-Studio/pull/369)): Create and MCP use the appropriate model controls. Train an adapter from the common training workspace and select the resulting GGUF in Create on its matching model. Medium uses its own HOT-Step package. Stable Audio 3 Small Music remains a separate audio.cpp option.
- **Create reference-guided covers with MuLaCover** ([#334](https://github.com/timoncool/YuE2-Studio/pull/334), [#342](https://github.com/timoncool/YuE2-Studio/pull/342), [#400](https://github.com/timoncool/YuE2-Studio/pull/400), [#439](https://github.com/timoncool/YuE2-Studio/pull/439)): choose the song to cover and a reference recording, then select the audio.cpp or HOT-Step route. The install card shows where to place the MuLaCover Q8_0 weights (7.66 GiB) and reports the resampler separately.
- **Synthesize or convert singing with SoulX-Singer** ([#406](https://github.com/timoncool/YuE2-Studio/pull/406)): select the mode in Create and provide the required score or reference audio. The result is saved to the library with its source and settings.
- **Create sound effects from a description or video** ([#442](https://github.com/timoncool/YuE2-Studio/pull/442), [#444](https://github.com/timoncool/YuE2-Studio/pull/444)): MOSS-SoundEffect takes a text prompt. ControlFoley creates audio for a selected video and leaves the source video available. Both save their results in the library.
- **Replace a sung voice and compare it with the original** ([#322](https://github.com/timoncool/YuE2-Studio/pull/322), [#351](https://github.com/timoncool/YuE2-Studio/pull/351), [#364](https://github.com/timoncool/YuE2-Studio/pull/364), [#394](https://github.com/timoncool/YuE2-Studio/pull/394), [#450](https://github.com/timoncool/YuE2-Studio/pull/450), [#550](https://github.com/timoncool/YuE2-Studio/pull/550)): find an RVC voice by filters and listen to a preview where the catalogue supplies one. Add your own supported v1 or v2 voice with an optional retrieval index. With Seed-VC, choose a reference recording instead. The new take keeps the accompaniment and goes into the library for A/B comparison. Speech clarity varies with the selected voice and recording.
- **Train a voice from your recordings on a compatible Windows NVIDIA system** ([#391](https://github.com/timoncool/YuE2-Studio/pull/391), [#408](https://github.com/timoncool/YuE2-Studio/pull/408), [#421](https://github.com/timoncool/YuE2-Studio/pull/421)): install the native Burn trainer from Studio, prepare a dataset, watch progress and apply the resulting voice to a song. Cancelling preserves completed checkpoints. Existing RVC voices in .pth/.index format still work.
- **Choose the YuE2 base for LoRA training and audition its checkpoints** ([#312](https://github.com/timoncool/YuE2-Studio/pull/312), [#453](https://github.com/timoncool/YuE2-Studio/pull/453), [#454](https://github.com/timoncool/YuE2-Studio/pull/454), [#460](https://github.com/timoncool/YuE2-Studio/pull/460)): select a supported base and keep its identity, including the decoder companion, with the adapter. Studio checks the match before applying the adapter. Dataset preparation can keep existing lyrics and skip speech recognition for the other songs. The audition playlist renders the same score and seeds against the base and saved checkpoints. A compatible Windows trainer can use CUDA 12.
- **Play a score several ways while keeping its notes and seeds** ([#451](https://github.com/timoncool/YuE2-Studio/pull/451)): choose how freely YuE2 writes the score and how it performs it. Create variations queues other readings of the score you edited. The numerical settings remain editable.
- **Find the key and chords of a backing track** ([#549](https://github.com/timoncool/YuE2-Studio/pull/549)): analyze a selected recording in Create, review the suggested harmony, and choose whether to use it. The same analysis is available through MCP.
- **Read, play and print a songbook from the score** ([#307](https://github.com/timoncool/YuE2-Studio/pull/307), [#314](https://github.com/timoncool/YuE2-Studio/pull/314), [#327](https://github.com/timoncool/YuE2-Studio/pull/327), [#509](https://github.com/timoncool/YuE2-Studio/pull/509)): transpose the chords, set a capo, use numbered notation and print an A4 lead sheet with lyrics and guitar or ukulele fingerings.
- **Organize the library into albums with artwork and track order** ([#337](https://github.com/timoncool/YuE2-Studio/pull/337)): create an album, edit its cover and arrange its songs. The same order and artwork are available through the library tools in MCP.
- **Mix and record in the DJ workspace** ([#353](https://github.com/timoncool/YuE2-Studio/pull/353), [#517](https://github.com/timoncool/YuE2-Studio/pull/517), [#538](https://github.com/timoncool/YuE2-Studio/pull/538), [#558](https://github.com/timoncool/YuE2-Studio/pull/558)): use two decks, loop and scratch within a track, mix stems where available and save a performance. You can discard a pending recording or retry saving it.
- **Compare a selected region in Edit Track** ([#467](https://github.com/timoncool/YuE2-Studio/pull/467)): listen to the original and edited audio over the same region and open the selected take in the library.
- **Install an optional YuE2 HIP runtime for supported Radeon adapters on Windows** ([#447](https://github.com/timoncool/YuE2-Studio/pull/447)): Studio checks the adapter and offers the corresponding package. The performance tables give the measured HIP and Vulkan results on the same Radeon iGPU and separate cold and warm timings for NVIDIA. The [GPU benchmark table](https://github.com/timoncool/YuE2-Studio/blob/v5.0.0/docs/music-gpu-benchmarks.json) records the hardware, models and settings for each result.
- **Save timed lyrics as an LRC file** ([#431](https://github.com/timoncool/YuE2-Studio/issues/431), [#521](https://github.com/timoncool/YuE2-Studio/pull/521)): open a song's details after lyric alignment and choose Download LRC beside SRT. The Windows Save As dialog writes the file to the selected location. Reported by jiangqiang1996.

### Changed

- **Reuse and repair verified files from another Studio installation** ([#283](https://github.com/timoncool/YuE2-Studio/issues/283), [#475](https://github.com/timoncool/YuE2-Studio/pull/475), [#546](https://github.com/timoncool/YuE2-Studio/pull/546)): choose an existing library to check its models and components before downloading. Files that match the expected size and SHA-256 can be reused. A damaged managed file can be repaired, optional downloads have their own progress and cancel controls, and verified installed packages can be reused offline. The public signed channel supplies component updates and mirrors.
- **Install supported tools from their original ZIP when a download fails** ([#241](https://github.com/timoncool/YuE2-Studio/issues/241), [#278](https://github.com/timoncool/YuE2-Studio/issues/278)): the error keeps the failed download details and shows the source link and exact location for the archive. Place the current ZIP there and repeat the same install action to verify and extract it. This includes the karaoke runtime, Captioner and HOT-Step training package. Reported by ryan20261015.
- **Use the newer native speech recognition engine for karaoke and lyric alignment** ([#481](https://github.com/timoncool/YuE2-Studio/pull/481)): the transcribe.cpp component is pinned to the tested 0.4.2-based build, with packages selected for the platform and backend.
- **See what the current audio.cpp task is doing** ([#541](https://github.com/timoncool/YuE2-Studio/pull/541), [#559](https://github.com/timoncool/YuE2-Studio/pull/559)): the job card reports stages around model execution and audio preparation. A cancelled task keeps its terminal status.
- **Keep audio export available when Ableton cannot use the score** ([#530](https://github.com/timoncool/YuE2-Studio/pull/530)): the exported project still contains the song and its available stems when the score comes from another engine. The export explains when it omits the score tracks.
- **Keep a usable score when generation reaches its limit** ([#529](https://github.com/timoncool/YuE2-Studio/pull/529), [#534](https://github.com/timoncool/YuE2-Studio/pull/534)): a score cut short by its length or memory budget can be kept and continued. Create explains when the requested duration is a poor fit for the score settings.
- **Control Windows song notifications in Settings** ([#524](https://github.com/timoncool/YuE2-Studio/pull/524)): the desktop remembers your preference between sessions.

### Fixed

- **Re-rendered songs stay in the library when you delete or restore the original** ([#523](https://github.com/timoncool/YuE2-Studio/issues/523)): in 4.1.1, deleting a short original could also move the longer take you had just made to the trash. Delete and Restore now act on the selected song. The +60-second take keeps its own library entry and audio. Deleting or restoring the original changes only the original. Reported by Tapatvde.
- **Done remembers the installed model set you selected** ([#279](https://github.com/timoncool/YuE2-Studio/issues/279)): changing to another installed set in Settings saves the selection before closing. It is still selected after a restart. Reported by IAMJOYBO.
- **ACE-Step can read LoRA adapters from long Windows paths** ([#528](https://github.com/timoncool/YuE2-Studio/pull/528)): the Windows runtime accepts the long and Unicode paths produced by Studio when discovering adapter files.
- **The chosen training recipe and seed survive a trip back to the dataset** ([#277](https://github.com/timoncool/YuE2-Studio/issues/277)): manual and automatic start both use your selection. On Windows the checkpoint writer also keeps the previous complete checkpoint when interrupted during a write in a long path.
- **A Cover with blank lyrics keeps the instrumental instruction** ([#234](https://github.com/timoncool/YuE2-Studio/issues/234), [#434](https://github.com/timoncool/YuE2-Studio/pull/434)): both composer modes pass the explicit instrumental cue when the lyric field is empty. Reported by alexhanguery.
- **Reusing a song keeps its model, instrumental mode and adapter settings** ([#535](https://github.com/timoncool/YuE2-Studio/pull/535), [#551](https://github.com/timoncool/YuE2-Studio/pull/551)): Reuse Prompt restores those choices before the next request, and the lyric view follows the selected take.
- **A user-selected GPU is remembered for later launches** ([#536](https://github.com/timoncool/YuE2-Studio/pull/536)): Studio keeps the saved device identity when it reads older settings and uses it to resolve the selected card.
- **Completed scores can still be read after a Studio restart** ([#293](https://github.com/timoncool/YuE2-Studio/pull/293), [#368](https://github.com/timoncool/YuE2-Studio/pull/368)): the service saves completed score results so they remain available under their original job IDs. Engine job errors include context that helps identify the affected request.
- **Stopping the Linux service respects active component downloads** ([#513](https://github.com/timoncool/YuE2-Studio/pull/513)): an active download includes its first network check. Cancelling the transfer and then stopping an idle service still works.
- **An immediate retry shows the current download state** ([#519](https://github.com/timoncool/YuE2-Studio/pull/519)): retrying native voice-trainer installation starts a fresh progress record before the interface resumes polling.

## 2026-11-19 — 4.1.1

### Fixed

- **ONNX Runtime downloads** now use the studio mirror because the old links returned 404. Existing valid installations do not need to download ONNX Runtime again.

## 2026-11-16 — 4.1.0

### Added

- **Ruach Studio's fine-tune of YuE2 and their YuE2-VAE-RS x3 decoder, in one "Ruach Studio" preset** (Settings - Models): a fine-tune of the whole model - by its authors' account the first large public one of YuE2 - sings in place of the set's model and their decoder turns the song into sound; one button sets both and downloads what is missing. The fine-tune, RS-TW 2.0×0.75 ("Tsunami Wave"), is not a style LoRA over the base: both halves of the model were taught again, the one that writes the music and the one that makes the sound, on 109,250 tracks (about 6,650 hours, two thirds of them instrumental, the sung part in English, Russian, Hebrew, Greek, Ukrainian and eighteen more languages), on top of a first wave of 32,633 tracks. Its authors chose this strength in blind listening as the one that holds a song together from the first bar to the last, and in their measurements it leaves half the stray tones of the stock model (2.15 a take against 4.33). Their style vocabulary, 2,920 words the fine-tune was taught, is on [its page](https://huggingface.co/goldhub/YuE2-RS-Finetunes). Two things to know before trying it: a LoRA trained on the stock model does not carry over to the fine-tune, and its authors measured a few more misheard words than with the stock model (23.0% against 20.0%). It comes in Q8_0 and Q6_K under CC BY-NC-SA 4.0. The decoder stands beside the VAE, which keeps its other half: a recording given to the VAE is still read by the VAE's own encoder, which the decoder's file does not have. "Decoder" in the model picker offers the v1 and v2 releases and the VAE's own decoder on any set, without the fine-tune. Against the VAE's own decoder it keeps the level of the 10-16 kHz band of the source (the VAE's own loses 1.6-1.9 dB there) and adds nothing above 20 kHz. It is heavier, so the sets keep the VAE's own decoder unless you choose otherwise: it takes 4 GB of the card while it decodes, where the VAE's own takes 2.5 GB, a minute of sound decodes in about a second on an RTX 4090, twice the time, and the file is 0.8 GB. It was checked against its authors' reference on CUDA and on the processor. When the card is short of room the engine decodes in smaller tiles, and it now leaves room for what other programs hold on the card. `models_preset` does the preset for an agent. The catalog entries are from [pull request #250](https://github.com/timoncool/YuE2-Studio/pull/250), the engine's reader from [yue2.cpp pull request #2](https://github.com/timoncool/yue2.cpp/pull/2), both by Ruach Studio.
- **Songs of one request come one by one**: each goes into the library, and into the playlist the request names, as soon as the engine has finished it, and can be played while the rest are still made; the request keeps a card for each song it has yet to make, and a finished song takes the row of its card. A request stopped on the way keeps the songs it finished. `song_job_get` shows the songs so far.
- **The studio in Portuguese** (translation by DJ José Silva): Português is the sixth language of the window, chosen in Settings and taken by itself on a computer set to Portuguese. The whole window, the training guide, the reasons a song failed and the forms for reporting a problem on GitHub are in Portuguese of Portugal; the writing assistant answers in it.
- **Export, in a song's menu** (by jaredlaham): a song is written out as a new file - WAV in 16, 24 bits or 32-bit float, FLAC in 16 or 24, MP3 from 128 to 320 kbps, at its own rate or at 44.1, 48, 88.2 or 96 kHz - and can be brought to a loudness target on the way: -14 LUFS for streaming, -16 for Apple Music and podcasts, -23 for broadcast, or your own. Loudness is measured to ITU-R BS.1770 and set by one gain held under a true-peak ceiling; there is no limiter, and the report says when the ceiling stopped the gain short. Dither is added only when bits are taken away. The report shows the loudness and true peak before and after and everything done to the sound; the song in the library is not touched. An agent does the same with `song_export`. The same window lists the song's MIDI, each file named for where its notes come from: the score the song was generated with - whole, or its lead, voice line or chords alone, at the score's tempo, meter and key with its section markers - and the track's own MIDI, transcribed or edited. And it makes the song an Ableton Live 12 project: a set with the song on a track that plays, its stems on tracks that are switched off and its MIDI on MIDI tracks, at the score's tempo and meter, zipped with the files beside it and a read-me (`song_export_live` for an agent).
- **The models can live on another disk** (after DjagbleyEmmanuel's idea): the setup screen and Settings - Models show where the downloads are kept and how much room that disk has, and "Move to another folder" takes the model sets, LoRAs, the stem separator, karaoke, the assistant's models, the trainer and Audio to MIDI there. A link stays where each folder was, so the studio and the other programs that share its models go on working; on the same disk the move is instant, to another disk the files are copied and checked before the old copy goes. Songs, datasets and training runs never move. "Back into the studio's folder" undoes it; `storage_get` and `storage_set` do the same for an agent.
- **Six more community models: Ruach Studio's IRA and IRAE merges**: IRA carries Mothersuperior's Instrumental and Real Audio adapters in its weights; IRAE, IRAE v2 and v3 add monsterovich's Epic Trailer at three strengths; IRAE-IR and IRAE-IR v2 add his Industrial Rock and are experimental, for rock instrumentals. Settings - Models - Your own YuE2 model lists them in Q8_0 and Q6_K, pinned and checked by SHA-256 like the others.
- **A stem mixer in Tools** (by jaredlaham): a song's stems play together on one transport over the song's waveform, each with mute, solo, volume and pan, and a loop over a section set in seconds or from the playhead - to hear the drums with the bass alone, or the band without the voice. What is set there is for listening; the stem files stay as separated.
- **Two more visualizers, "Black hole" and "Tunnel"** (by telesoho): a black hole with its disk of light, bent as gravity bends it, brightening and tilting with the song; and a flight through a tunnel that jumps on the loud notes, with a threshold of its own. Both sit beside MilkDrop and the spectrum, in the panel and in the visualizer's window.
- **The studio starts without a window for an agent, and can stay in the tray**: `--headless` starts it with no window on screen, only a tray icon, and it stops by itself after ten minutes with no call from an agent and nothing at work; `--stop` ends a running studio whose window is hidden and that is not working; "Keep running in the system tray when the window is closed" in Settings hides the window in place of quitting; a second launch brings up the studio that is running and no longer opens a second window on the same service. From [pull request #251](https://github.com/timoncool/YuE2-Studio/pull/251) by x3vyx.

### Fixed

- **The engine starts on computers whose processor has AVX-512 that the system keeps switched off** ([#237](https://github.com/timoncool/YuE2-Studio/issues/237), [#215](https://github.com/timoncool/YuE2-Studio/issues/215)): the engine chose its processor library by what the processor reports alone, and on such a computer the first AVX-512 instruction closed it at start with 0xc000001d. It now asks the system as well and takes the AVX2 library there.
- **A dataset whose lyrics are in Cyrillic, Chinese or any script but Latin is prepared for training with its words**: HOT-Step's preparation took such lyrics for an instrumental. The training tools, the captioner and the VST host are built from HOT-Step 75923e70 now; a studio that has the earlier tools is offered the new ones once, on the update screen.
- **A failed "Describe by ear" leaves its whole run in the studio's log** ([#204](https://github.com/timoncool/YuE2-Studio/issues/204)): how the captioner was started, every line it wrote and how it ended go to `logs/yue2-studio.log`, which a problem report carries; before, a captioner that fell without a word and without a Windows record left nothing to go by.
- **A recording longer than about four and a half minutes is transcribed into a score** ([#259](https://github.com/timoncool/YuE2-Studio/issues/259), found and explained by anatomix59-bit): the engine refused a request body over 100 MiB, which the 32-bit WAV of such a track exceeds, and the studio said "413 Payload Too Large". The engine now takes a body of 2 GiB.
- **An engine that cannot start is no longer started again every two seconds**: the starts are 5, 15, 30 and 60 seconds apart, then five minutes apart, and at once when the engine settings or the chosen models change; the log says it once and no longer fills with the same failure. From [pull request #256](https://github.com/timoncool/YuE2-Studio/pull/256) by AIwork4me.
- **"Keep models loaded: Auto" leaves the card its headroom** ([#238](https://github.com/timoncool/YuE2-Studio/issues/238), [#235](https://github.com/timoncool/YuE2-Studio/issues/235)): Auto kept the models on a card they only just fitted, and whatever reached the card after the start - the desktop, a browser - pushed the next song into the system's memory, where it runs many times slower and may run out. Auto now keeps the models only where 2.5 GB stay free beside them: a 12 GB card loads them for each song, as before 4.0.0, a 16 GB card keeps the Q8 set and not the BF16 one, a 24 GB card keeps either. The switch saved by a version before 4.0.0 reads as Auto, not as Yes.
- **On Linux the engine is no longer killed in the middle of a song** ([#246](https://github.com/timoncool/YuE2-Studio/issues/246), found and explained by BitOBSessiOn): the engine was tied to the life of the thread that started it, not of the studio, and died with SIGKILL when that thread was retired - about one song in three or four. The engine and the writing assistant's llama-server now start from a thread that lives as long as the studio. From [pull request #248](https://github.com/timoncool/YuE2-Studio/pull/248) by BitOBSessiOn.
- **A song carried on past what the KV cache holds is carried on as far as it holds**: "+N seconds" on a song near the end of the cache was refused with "the prompt and the score take ... so a song can last ... s". The studio now makes it again with the seconds that fit, and the engine log says how many.
- **A model file counts as one download on Hugging Face, not as hundreds** ([#249](https://github.com/timoncool/YuE2-Studio/issues/249), reported by igrbible): a download was cut into 16 MB pieces, about 230 requests for a 3.8 GB model, and Hugging Face counts each request for a file as a download of it. The studio now asks Hugging Face for a file once and takes its pieces from the address that answer leads to, asking again only when that address runs out (about an hour). A file is fetched in one piece a connection, four at most; a dropped connection asks only for the rest of its piece, and a download closed halfway goes on from the last 16 MB it noted. A download left by an earlier version starts over. The single request is from [pull request #250](https://github.com/timoncool/YuE2-Studio/pull/250) by igrbible.
- **A name that came with an example, a reused song or the assistant's draft goes with that one song** ([#252](https://github.com/timoncool/YuE2-Studio/issues/252)): it stayed in the Create form across songs and restarts, so every next song got the same title whatever its words. A name typed by hand stays until it is changed.
- **A download started again after its unfinished file was removed arrives whole**: the notes of how far a download had come could stay beside a removed file (an assistant model's did), the next download of the same file trusted them, skipped those bytes and ended with "its SHA-256 differs from the pinned". A download trusts the notes only beside the file they were written for, and removing an assistant model takes them away.
- **A hub popup is closed for good by any answer**: a button or a link inside it closes it as the cross does, and it does not come back.
- **With LoRA, a score that cannot be sung is written again more times**: five instead of two before the song fails with "the score the model wrote cannot be sung".
- **An engine that exits at its start says why**: the error, and the anonymous report of it, carry the engine's own FATAL line.
- **"The assistant is unreachable" says where its address and model are set** ([#239](https://github.com/timoncool/YuE2-Studio/issues/239)): Settings - Models - Writing assistant.
- **The studio says when the engine ended up on the processor**: with a graphics card in the computer whose CUDA or Vulkan did not start, Auto went on to the processor and the window still read "engine reachable" while songs took tens of minutes. The status line now says the engine computes on the processor, and Settings - Local engine says where the reason is.
- **A card smaller than the smallest set is told so before the first song**: the setup screen and Settings - Local engine say how much video memory the card has and how much the smallest set needs, instead of leaving it to an out-of-memory error.
- **Restarting the engine under a song stops that song, and is not counted as a failure**: the song says the engine was restarted from the studio, not that it "stopped and restarted".
- **Songs a request**: a count the form kept from a time the engine took more is cut to what it takes now instead of refused ([#244](https://github.com/timoncool/YuE2-Studio/issues/244)).
- **"Describe by ear", training, the writing assistant and VST effects no longer depend on the Visual C++ runtime Windows has** ([#204](https://github.com/timoncool/YuE2-Studio/issues/204)): the programs the studio downloads for them came without the runtime they were built with, and with an older one in Windows they stopped at their start with 0xc0000005 and not a word - "the captioner wrote nothing for this song". The studio now puts its own runtime beside every program it starts.
- **The "Load MIDI" window opens over the whole studio** ([#240](https://github.com/timoncool/YuE2-Studio/issues/240)): it was drawn inside the create form, cut by the form's edge with its button under the player.
- **The buttons over a score are readable in the dark theme** ([#236](https://github.com/timoncool/YuE2-Studio/issues/236)): the sheet is white in both themes, and the dark theme drew them pale grey on it.
- **The count beside a search and on the "All songs" tab counts songs**: "4 of 224" and the tab counted each stem of a separated song as a song of its own, while the heading above the list said 190; all three now count songs.
- **The create form can be made wider** ([#243](https://github.com/timoncool/YuE2-Studio/issues/243)): up to 70% of the window instead of 40%, with the song list keeping its 280 pixels.
- **The equalizer, visualizer and Winamp mode keep their sound on Linux** (by DjagbleyEmmanuel): a Web Audio context that the system interrupted - WebKitGTK calls the state "interrupted", where the studio only knew "suspended" - stayed silent while the song played on, and only a restart brought the sound back. The player's context, Winamp's and the visualizer window's are now resumed whenever they stop running.
- **A video export no longer hangs** (by Sheng Gao): the export waited without end for a video encoder that had stopped taking frames, and for a background clip asked for the frame it already showed. A stalled encoder is now given 15 seconds, after which the export starts over with the software encoder, and the progress moves with every few frames.
- **"Edit audio" opens inside the studio** (by DjagbleyEmmanuel): the AudioMass editor was handed to the system browser; it now opens in a window of the studio, like the visualizer, on the file asked for, and a second edit reuses that window. A plain browser still opens it in a tab.

## 2026-11-13 — 4.0.0

### Added

- **System diagnostics and a bug-report pack**, as in ACE-Step Studio and MiniMax Music3 Studio: Settings - Local engine has System diagnostics - the version, the system, the graphics card against the CUDA builds, memory, which models, the own model and the optional parts are in place, which libraries the engine lacks, and the latest log lines - with Copy diagnostics, Make a bug-report pack (a zip of the diagnostics, the journal and the logs in the data folder's `reports`, with Show in folder), Report a problem and Logs folder. Keys never get in. Agents have `diagnostics_get` and `diagnostics_report`.
- **A track compressed to MP3 can be restored**, as in MiniMax Music3 Studio: Tools - Restore after compression runs Apollo on a library track or on an audio file from this computer and removes the artefacts of compression, giving 44.1 kHz in the channels of the source. The result is a new library track beside the source, "<title> · restored", with its words and cover; it plays, downloads and goes to the tools like any track, and restoring the same track again replaces it. The run shows its time and can be stopped. Apollo (66 MB, weights CC BY-SA 4.0) runs in audio.cpp's server on the stems' device and is downloaded when you ask for it, with its size shown first; it is also listed in Settings - Models. Agents have `restore_status`, `restore_start`, `restore_install`, `restore_remove` and `restore_cancel`.
- **Mel-Band RoFormer separates on every card the studio computes on**, as in Dub Studio: an NVIDIA card or driver that runs CUDA 12 only (Maxwell to Volta, GTX 16, a driver older than 580) takes RoFormer's CUDA 12 build with the engine's CUDA 12 libraries instead of the CUDA 13 build, which has no code for it, and an AMD or Intel card takes its Vulkan build instead of the processor, on Windows and Linux. Karaoke's Parakeet on such an NVIDIA card runs transcribe.cpp's CUDA 12 build instead of Vulkan, with the same libraries.
- **A problem can be reported without a GitHub account**: Report a problem (Settings - About and System diagnostics) opens a window - what happened, how to repeat it and what you expected, with the engine log attached - without the styles, lyrics and scores of your songs, which the bug-report pack leaves out of its engine logs too - unless you clear the box - that shows exactly what will be sent, and the studio files it through Studio Hub, whose bot opens a public GitHub issue and gives its number and link. The window has Bug, Idea and Question, each with the fields of its GitHub form. Its main button, Send from your own GitHub account, opens the GitHub form with what you typed already in its fields and its title, and answers come to your GitHub notifications; Send anonymously beside it is for those without an account. When the hub does not take an anonymous message now - too many messages, sending switched off or the hub out of reach - the window says so. The GitHub forms are now one per language: English, Russian, Chinese, Japanese and Korean. Agents have `problem_preview` and `problem_report`.
- **What a stopped download left on disk is shown and can go**: a model set whose download was cancelled or cut off says "Stopped: X of Y downloaded" on its card under Settings - Models, with Continue, which resumes it, and Delete, which takes the unfinished files away so the next download starts from the beginning; Your own YuE2 model shows the same for a community model. X is what really arrived - the unfinished file is reserved at its whole size. Agents read it as `partial_bytes` in `models_catalog` and `models_own_list`, and have `models_own_discard`.
- **The models stay loaded between songs where the card has room**: Settings - Local engine has Keep models loaded - Auto, Yes or No - in place of the switch. Auto keeps both halves of the backbone and the VAE on the card when the set kept whole, a full-context cache for each track and a reserve fit the card's free memory at the engine's start, so the next song does not load them again; kept models are unloaded before stems, Audio to MIDI, karaoke, recognised lyrics or the writing assistant on the card, and after 10 minutes without a song. A switch saved on reads as Yes, off as Auto. Under the choice "Now: ..." says whether the running engine keeps them and why, with the GB it weighed.
- **The KV cache goes to Q8 by itself when F16 does not fit the card**: Settings - Local engine has KV cache - Auto, F16 or Q8 - with Auto by default. Auto keeps the cache in F16 while the model set and a full-context cache for each track of a request fit the card's free memory at the engine's start, and takes Q8 when they do not, before any track is given up. Q8 takes half the memory of the cache: in the studio's runs a 600-second song in BF16 peaked 1.3 GB lower and took 177 seconds instead of 188, a 120-second one 0.5 to 0.6 GB lower in about the same time; it works only with flash attention on an NVIDIA card (CUDA), and on the processor, Vulkan or with flash attention off the cache stays F16 with that reason. The same seed on another type of cache gives another song, so the song's parameters name its cache. The engine log says which cache a start took and why, in gigabytes, Settings shows it under the choice, and the window says once in a run of the studio when Auto has switched to Q8. Agents set it with `engine_options_set` and read it in `engine_options_get`.
- **Four more LoRA in the catalog**: 1980s Italo Disco (trigger `italodisco`) and 1980s Two-Tone Ska (trigger `twotone`) by James E. Petts, both CC0 sound adapters; Keygen Music by monsterovich, a composition and sound pair at AR 0.3 and NAR 0.5 trained on instrumentals; and Instrumental, no voice by stevensu (CC BY-NC), a composition adapter that keeps songs without lyrics from singing, humming or chanting. A LoRA whose strength lies in its file's metadata is now read at that strength.
- **Your own YuE2 model sings in place of the set's** ([#208](https://github.com/timoncool/YuE2-Studio/issues/208)): a YuE2-3B fine-tune in GGUF for yue2.cpp, such as goldhub/YuE2-RS-Finetunes, put in `models/yue2-cpp/own` is chosen under Settings - Models - Your own YuE2 model, and the engine runs it in place of the set's model with the set's VAE; Do not use goes back to the set's. The same list has Community models - the nine merges of Ruach Studio's YuE2-RS-Finetunes in Q8_0 (3.8 GB) and Q6_K (2.9 GB), the authors' choice first - which the studio downloads into that folder when one is chosen, with the percent, Cancel and the Hugging Face mirror, checked against the SHA-256 of a pinned revision; a downloaded one is removed to the recycle bin from the same panel, and the download shows in the panel the moment one is chosen. Create - More and the side panel name the own model when it sings. A file of your own the studio neither downloads nor checks, a chosen file that is gone stops the engine's start by its name, the decoder companion stays off in Auto with it, and LoRA training and dataset preparation still run on the set's model. The song's parameters name the file. Agents have `models_own_list`, `models_own_select`, `models_own_cancel`, `models_own_remove` and `models_own_reveal`.
- **On Linux songs are made on an NVIDIA card through CUDA**, as on Windows: the Linux engine had only Vulkan for every card. It now carries the CUDA 13 build (Turing and newer, driver 580 or newer) and the CUDA 12 build (Maxwell, Pascal, Volta and GTX 16, driver 525 or newer), chosen by the same table as on Windows, so Flash Attention and the KV cache in Q8 work there too; other cards stay on Vulkan. The CUDA runtime and cuBLAS of the build are downloaded from NVIDIA's packages the first time the engine starts on it, with the percent on the start screen, into one folder the audio.cpp server of stems, karaoke and audio to MIDI shares (CUDA 13: about 440 MB, CUDA 12: about 585 MB).
- **A computer without a graphics card to compute on is told what that means**, as in MiniMax Music3 Studio ([#224](https://github.com/timoncool/YuE2-Studio/issues/224)): where songs would be made on the processor - no card, or built-in graphics below the smallest set - the first screen's recommendation and Settings - Local engine say that this is many times slower, tens of minutes and hours, and that a discrete card is faster.
- **A crash of the studio leaves a trace on disk**, as in ACE-Step Studio and MiniMax Music3 Studio: `logs/yue2-studio.log` in the data folder records each start, a panic of any thread and, on Windows, an exception nobody handles (an engine library running an instruction this processor lacks, a bad access) with its module and offset, kept to 8 MB with the previous start's beside it; keys are masked.
- **The style's parts explain their fields** ([#211](https://github.com/timoncool/YuE2-Studio/issues/211)): under the singing language, the tempo, the voice and the sound of Edit style parts a short line in the window's language says what the field sets, what Automatic leaves to the model and what words to type there.
- **Training shows the part of the step it is working on** ([#166](https://github.com/timoncool/YuE2-Studio/issues/166)): under the bar of a run, "Step N of M · part k of K" names what the trainer does now, from the composition's passes to updating the adapter, and the bar moves between whole steps as the parts go by; a slow step no longer looks stuck. Agents read the same in the training status as `step_stage`.
- **A song that ran out of video memory says so**: on Windows with an NVIDIA card a song whose card memory is full does not fail - the driver lends it the computer's memory and it goes on tens of times slower, which looked like a song hanging for hours. The song's card now says "Out of video memory" with what to lower, and the engine log notes it once, while the song goes on. Before that, a request of several tracks makes only as many as the card's free memory holds for its length - a minute's song takes far less than a ten-minute one - and its card says "Fewer tracks" with how many were asked.
- **The MIDI editor splits and joins notes** ([#146](https://github.com/timoncool/YuE2-Studio/issues/146)): Split Notes (Ctrl+E) cuts the chosen notes at the playhead, or where the right-click menu was opened; Join Notes (Ctrl+J) makes one note of the chosen notes of each pitch, from the start of the first to the end of the last, and leaves a pitch alone when a note of it outside the choice lies between. Both are in the right-click menu and in Edit, and each undoes in one step.
- **The writing assistant follows your own rules**, as in ACE-Step Studio ([#209](https://github.com/timoncool/YuE2-Studio/issues/209)): Settings - Models - Writing assistant has Your own rules for the whole song, the style and the lyrics, added after the studio's guide and followed where the two differ, and Words to avoid, typed or loaded from a .txt file; editing a score and laying out recognised or published lyrics keep their words. Agents set them with `assistant_set`.
- **A long song keeps its level after the seam of its sound** ([#183](https://github.com/timoncool/YuE2-Studio/issues/183)): a song longer than the KV cache holds gets its sound in chunks, and the next chunk used to come out 1 to 3 dB quieter for some 20 seconds after the seam. Each next chunk now hears 30 seconds of the song again before it is faded in, which keeps the level after the seam within half a decibel of a song made in one piece, for about 5 seconds more on a 4-minute song. Settings - Local engine has the overlap beside the KV cache, from 0 to 45 seconds.
- **Your own subtitles become a song's karaoke, and its lines can be edited** ([#218](https://github.com/timoncool/YuE2-Studio/issues/218)): on the song panel, Load .srt / .lrc takes a .srt, .ass, .ssa or .lrc file as the song's karaoke in place of the recognised timings, asking first when the song has karaoke already; Edit lists the karaoke's lines with their starts, and a line changed there is saved as written while the lines left alone keep the times of their words. A file reads in the encoding it was saved in: UTF-16 or UTF-8 with its mark, plain UTF-8, or the system's code page such as Windows-1251, GBK or Shift-JIS. Agents have `karaoke_set`.
- **A deleted song goes to a bin and comes back from there**, as in ACE-Step Studio ([#175](https://github.com/timoncool/YuE2-Studio/issues/175)): Delete puts a song in the Bin tab of the library with its stems, its karaoke and its versions, the message after it offers Undo, and Restore on the tab brings it all back for 30 days; after that, or with Delete for good and Empty the bin, the song leaves the library and its files go to the system recycle bin. A cover, a re-render, stems, MIDI, karaoke, a cover image or a video of a song in the bin is refused by its name until it is restored, in the window's language. Agents have `library_trash_list`, `library_trash_restore`, `library_trash_delete` and `library_trash_empty`.
- **Lyrics are heard from a recording on this computer**, as in ACE-Step Studio ([#222](https://github.com/timoncool/YuE2-Studio/issues/222), [#207](https://github.com/timoncool/YuE2-Studio/issues/207)): Tools - Recognise speech can use the recogniser chosen for karaoke (Parakeet or Whisper) as well as OpenRouter, the karaoke recogniser first when one is chosen; and in Cover a button above the lyrics hears what the source sings and puts it in the lyrics to edit, asking first when the lyrics are not empty. The words are laid out in lines: a sentence's end closes a line, a pause opens one, a long line is cut after its last comma. Agents have `lyrics_recognise`.
- **Flash attention can be switched on by hand** ([#228](https://github.com/timoncool/YuE2-Studio/issues/228)): Settings - Local engine has Auto, On and Off in place of the switch that could only turn it off. Under Auto flash attention is on again on RTX 50 cards, as in 3.8.3, where turning it off took twice the time and memory; if in the second half of a song the words turn into meaningless syllables, choose Off.
- **Settings - Local engine says which KV cache the engine runs with and why** ([#203](https://github.com/timoncool/YuE2-Studio/issues/203), [#228](https://github.com/timoncool/YuE2-Studio/issues/228)): an empty field read 24576 while a smaller cache was in use. The field now reads Auto, a line under it names the cache of the running engine (the model's full context, or set by you), and a saved value that has not reached the engine yet says it applies at the next start.
- **The minimum of the sound stage explains itself and warns before it cuts a song off** ([#225](https://github.com/timoncool/YuE2-Studio/issues/225)): a Min tokens close to the length limit kept the song from ending - the model sang the lyrics, then filled the rest with near silence and was cut off at the limit. The field now says what the number means (25 frames are one second; empty lets the model end the song itself), and a minimum of 90 % of the length or more is flagged under it.

### Changed

- **Karaoke and the dataset lyrics hear with CrisperWhisper**, as in ACE-Step Studio and MiniMax Music3 Studio: the Whisper choice is now CrisperWhisper 2.0 turbo, a Whisper large-v3 turbo trained for the time of every word, run in the audio.cpp server the stems and Audio to MIDI already use - on the card's CUDA, Vulkan on another card, the processor or Metal - in place of Faster-Whisper and its CUDA 11 libraries. Segments the model fills a gap with are left out. The update screen downloads CrisperWhisper and then removes Faster-Whisper; a Whisper size left in the settings no longer names a model.
- **Audio to MIDI shows its notes as it hears them** ([#185](https://github.com/timoncool/YuE2-Studio/issues/185)): the player draws the notes while MuScriptor works and says which chunk it is on, instead of staying empty until the end; the finished MIDI is the same as before.
- **The where-it-runs table says what the studio picks on AMD and Intel cards**: HT-Demucs and Mel-Band RoFormer separate the stems through Vulkan there and MuScriptor runs on the processor; the table under Settings - Models and the README said the stems were separated on the processor.
- **The README's tables of files to download by hand name what the studio downloads**: transcribe.cpp 0.2.1 archives, audio.cpp's server for HT-Demucs and MuScriptor, and HT-Demucs as audio.cpp's GGUF, where they still named the ONNX HT-Demucs and HOT-Step's MIDI transcriber.
- **The MIDI editor is updated to the latest signal**, as in ACE-Step Studio: rewind after recording, the direction of curves and lines, the shortest note length and the rest of upstream's work since our last update, with the studio's own mode, chord and section lanes kept.
- **The library search finds a song by any of its words**, as in ACE-Step Studio: the words of a search may come in any order, and it reads the lyrics, your note on the song and the settings it was made with - the seed, the model and the LoRA - besides the title, the style and the tags.
- **The form's and the song panel's blocks fold and stay folded**, as in ACE-Step Studio ([ACE-Step Studio #63](https://github.com/timoncool/ACE-Step-Studio/issues/63)): in the form the style, the lyrics, the score, LoRA and quality fold by their title, and in the song panel Style, Note, Parameters and Lyrics do too; the choice is kept across restarts, and Parameters opens folded until you open it.
- **Tools opens on the song that stems or MIDI are working on**, as in ACE-Step Studio: the progress is in view at once, and the chosen song always stays in the Tools list, first when it would be past the twelve songs the list shows.
- **The agent's guide names every platform the studio ships for**, as in ACE-Step Studio: the first step of the MCP skill said the studio is a Windows program that needs an NVIDIA card; it now points an agent to the Windows, macOS (Apple silicon) and Linux (experimental) packages and says the engine also runs on the processor and on AMD and Intel cards through Vulkan. The README adds the owners' reports of a Radeon RX 7900 XT under Windows and an RX 7900 XTX under Ubuntu 26 ([#196](https://github.com/timoncool/YuE2-Studio/issues/196)).
- **A download that a proxy does not let through names the proxy**, as in MiniMax Music3 Studio: when the studio goes out through the system's proxy or the one set in Settings - Providers and that proxy does not take the connection at all, the message names the proxy by its address (never its login) and says what to do - start the proxy program, or choose No proxy - instead of suggesting HF-Mirror, which sits behind the same proxy. A proxy that takes the connection but cannot reach the site is not blamed, and the mirror is still tried through it. A model download that failed now shows its reason in Settings - Models too, not only on the first start.
- **Engines and tools up to date**: the assistant on llama.cpp b12248 (b11900 before; CUDA 13.5 on Windows and Linux, the same Ubuntu 22.04 limit for its CUDA build), tempo, key and the listening pack on ONNX Runtime 1.31.1 (1.30.0 before) with its Rust binding ort 2.0.0-rc.15, Parakeet on transcribe.cpp engine-0.2.1 and stem separation, karaoke and audio-to-MIDI on the audio.cpp server server-31cb1a4a. The update screen offers them as a components update. On Windows the assistant's CUDA 13 build now comes with the CUDA 13.5 libraries of the same llama.cpp release, so a computer that runs the assistant on CUDA 13 downloads 426 MB of them again.
- **On the processor the sound of a song is computed about 1.2 times faster**: the engine now uses ggml's tinyBLAS matrix kernel on the processor for the Q8_0 and BF16 sets, as llama.cpp does; the same seed on the processor gives another song than in 3.8.5.
- **The tempo of a song is measured on the processor**: in 5 to 7 seconds a song, for Describe by ear and dataset preparation alike. ONNX Runtime no longer runs on the graphics card, and the update screen removes the CUDA, cuDNN and DirectML files of earlier versions: about 3.1 GB on Windows with an NVIDIA card, about 36 MB with DirectML.
- **The writing assistant lets llama.cpp place its layers**: the studio no longer asks for every layer on the graphics card, which on a card of 8 GB or less could stop Gemma from loading, as it did in Dub Studio.
- **Studio Hub notices follow what you do at once**: a notice closed or clicked, and a song that ends, bring the next notice without waiting for the minute's refresh; a link in a notice is counted by its address, and the hub's requests wait while a song is made.
- **A score lost to a strong LoRA says so and makes the song again in one click**: when the LoRA on Composition add up to more than 1.2 and the model could not write the score, the song's error names their strength and offers to make it again with Composition at 1.0 (two LoRA share it, 0.5 each; the sound keeps its strengths and the form keeps yours). The form warns under the LoRA when Composition is set that high. In the studio's own runs one LoRA at 1.2 wrote the score and at 1.5 did not, and two at 1.0 each lost the key every time.
- **A score that lost only its header is kept more often**: the engine also drops the stray text the model wrote in the header before filling in the meter, length and key, where such a score used to fail.

- **Karaoke lines start where they are sung more often**, as in ACE-Step Studio: the alignment counts a recognised word it has to skip, the words heard before the first line included, so a line is no longer pulled onto an earlier word that merely sounds alike.
- **About is three blocks on one screen**: the studio - its name, version and description, with Report a problem and the studio's GitHub; Author - who the author is in his own words and his links as buttons, each "Network · name" (Telegram, X, GitHub); Support the author - a bank card, Boosty, and All the ways, the donation page of the studio's site in the window's language (Apple Pay, Google Pay, crypto and more). The list of the other studios is gone from it. The README and the donation page point to x.com/nerualdreming as well.

### Fixed

- **A stopped Audio to MIDI run says it was stopped**, as in ACE-Step Studio: a run you stopped ends as stopped, said plainly in the window instead of as a failure, and a karaoke made from the song panel that fails says why in the window's language.
- **A song lost to an engine that crashed says what happened in the window's language**, as in ACE-Step Studio: the meaning of the exit code (an access violation, an instruction the processor does not have, a library of the engine that did not load, the computer out of memory and others) and the engine's last line now reach the song's error in all five languages, not only in English.
- **Tools says why Split waits when its model is in**, as in ACE-Step Studio: when the stems model is downloaded but the audio.cpp server it runs in is missing or from an earlier release, the panel says so, with a button to Settings - Models.
- **A screen reader can play a song from the library**, as in MiniMax Music3 Studio ([#171](https://github.com/timoncool/YuE2-Studio/issues/171)): the play control on a song's cover in the library, a playlist and Liked is a real button named by the song ("Play: <title>", "Pause: <title>" while it plays), reached with Tab and pressed with Enter or Space.
- **On Linux the audio.cpp server finds its CUDA libraries**, as in ACE-Step Studio and MiniMax Music3 Studio: the CUDA 13 and CUDA 12 servers behind stems, karaoke and audio to MIDI had no CUDA libraries beside them on Linux and could not start on an NVIDIA card; each now downloads its cuFFT from NVIDIA's packages into its folder and takes the CUDA runtime and cuBLAS from the engine's (see the CUDA engine on Linux above), and is started with both folders on its library path.
- **An error stays on screen until you close it**, as in ACE-Step Studio ([#230](https://github.com/timoncool/YuE2-Studio/issues/230)): an error message vanished after three seconds, often before it could be read; it now stays until closed, a long one scrolls and its text can be selected and copied. Ctrl with the wheel scales the interface over every panel, and an assistant that writes too slowly to finish in three minutes says so instead of reporting that it cannot be reached.
- **A song over a chord bed is sung to a melody** ([#223](https://github.com/timoncool/YuE2-Studio/issues/223)): the bed went to the model as the song's whole score, with the Vocal voice at rest in every bar, so the words were chanted on two or three notes and the song's score showed rests only. A bed under words to sing now opens the plan with its tempo, key and meter and holds each section to its chords, and the model writes the melody over them: the song keeps the score with that melody. An instrumental is played from the bed as before. The line under Write the bed names the chords each section plays - a two-line section plays four chords of its progression - in place of the whole progressions.
- **A cloud recogniser that returns no timings no longer makes a dataset song an instrumental**, as in MiniMax Music3 Studio: an OpenRouter answer without timed words is heard again with the vocal lifted out, as a local "no words" is, and then says to pick a model that returns timings instead of marking the song instrumental; while a LoRA trains, the vocal is lifted out on the processor, a separator that fails leaves no temporary file, and a second hearing that fails for another reason says so.
- **Tools says when the library does not answer**, as in MiniMax Music3 Studio: the song list shows a spinner until the library answers, and an error with Refresh instead of "No songs yet" when it does not.
- **The window keeps up with a slow service**, as in MiniMax Music3 Studio: the setup status, the engine start, the tools, LoRAs, training, the agent panel and the engine log were asked again on a timer whether or not the last answer had come; each is now asked again a pause after its answer, one at a time.
- **A song no longer comes out silent when the card computes something other than sound**: the engine computes such a step again up to three times, and a song still left with numbers that are not sound fails with that reason and a Make again button instead of being saved as silence. How often a step had to be computed again is noted in the studio's log and counted in the anonymous statistics. Agents have `song_job_again`.
- **A training run the studio closed on goes on to where it was meant to end** ([#221](https://github.com/timoncool/YuE2-Studio/issues/221)): Train further on such a run now offers the steps it was started for, not four checkpoints more, and says "The studio closed at step N. Training goes on from checkpoint M up to K."
- **Training on an RTX 20xx card says why it is slow** ([#199](https://github.com/timoncool/YuE2-Studio/issues/199)): when the trainer computes the layers that card has no BF16 for in F32, the run's card says training goes several times slower there and still finishes.
- **A scaled studio in a browser tab fits the window**, as in ACE-Step Studio ([#165](https://github.com/timoncool/YuE2-Studio/issues/165)): at an interface scale other than 100 % the studio and its dialogs fit the tab, with the player at the bottom and no scrolling of the page, and the "slide to turn on" knob and a click on the MIDI player's notes follow the pointer.
- **What the studio starts ends with it, and what it opens for you stays**, as in ACE-Step Studio: the engine, the assistant's server and the other helpers end when the studio closes, also on Linux and macOS and before the update installer runs, while a file manager the studio opened stays open after it closes.
- **Updating karaoke's engine while karaoke has run no longer breaks it**, as in MiniMax Music3 Studio: an install over the engine the studio has loaded stopped at its first file, having removed some of the earlier ones, and karaoke reported the model missing until the next start. Files a running studio holds are now moved aside and removed at the next start, the new engine lands whole, and the update screen says it is used from the next start of the studio. A reserved port range is also found on a Windows in another language.
- **The karaoke of a video moves up to 30 seconds either way, in hundredths** ([#231](https://github.com/timoncool/YuE2-Studio/issues/231)): the lyrics offset in the video window reached only 3 seconds in tenths; it now takes from -30.00 to +30.00 seconds, on the slider and typed in its field.
- **Karaoke on lyrics longer than the song times only what is sung**: when the text repeats verses the song never reaches, every lyric line was put on one moment of the song together with the sung ones. The sung lines now get their own times from the first copies of the text, and lines the song does not reach get none; a first line sung unclearly keeps its place from the first word heard.
- **An instrumental writes a new score each time and keeps No score** ([#217](https://github.com/timoncool/YuE2-Studio/issues/217)): the score written for an instrumental stayed in the form, so the next instrumental was made from the same score, and No score was switched back to Melody + chords. The score written for an instrumental now belongs to that song only, a score you put in the form stays as you wrote it, and No score makes the instrumental without one.
- **Lyrics edited after Reuse prompt stay when you come back to Create** ([#216](https://github.com/timoncool/YuE2-Studio/issues/216)): leaving Create and coming back loaded the reused song's lyrics over your edits; a Reuse now loads the song once.
- **Cloud requests ride out a busy moment**, as in MiniMax Music3 Studio: an OpenRouter request (the assistant, descriptions, covers) that the service answers with 408, 409 or 429 is sent again after the wait it asks for, at most a minute, up to four times; a server that cannot be reached is named by its host.
- **A graphics card chosen in Settings that is no longer in the computer is said so**, as in MiniMax Music3 Studio: the studio no longer points CUDA at a card number that is not there (which left every CUDA part of the studio without a card, and the engine went to the processor without a word); the engine start says the chosen card is not in this computer, Settings - Local engine says so too and asks to choose one, and the engine starts once one is chosen. When nvidia-smi does not answer, the choice is left as it was.
- **The first start says when the engine computes on the card through Vulkan**, as MiniMax Music3 Studio does: next to the card the recommendation is sized for, an AMD or Intel card on Windows and every card on Linux are named as computing through Vulkan.
- **No Windows Terminal tab is left open beside the studio**: on Windows 11 24H2 and later the studio started from a shortcut gets no console of its own and makes one without a window, which the engine and the other programs it starts share, so neither a console window nor a Terminal tab appears; started from a terminal, it still writes its log there. On Windows 11 22H2 and 23H2 with Windows Terminal as the default terminal the tab still opens, as before: those versions have no way to start a console without one.
- **Stems and Audio to MIDI at the same time no longer break each other**: audio.cpp's server at work is never replaced under a run - a run takes it as it is when it carries its model, else waits for the other run to end - and stopping one panel's download of the server leaves the other's going; a run stopped while it waits ends at once.
- **A song is no longer refused because its style, lyrics and score leave too little room for the length asked** ([#203](https://github.com/timoncool/YuE2-Studio/issues/203), [#205](https://github.com/timoncool/YuE2-Studio/issues/205), [#206](https://github.com/timoncool/YuE2-Studio/issues/206), [#213](https://github.com/timoncool/YuE2-Studio/issues/213), [#182](https://github.com/timoncool/YuE2-Studio/issues/182)): 3.8.4 and 3.8.5 held cards of 8 GB or less, and RTX 50 cards of up to 16 GB, to a 9216-token context and stopped a song whose prompt and score left less room than its maximum duration. Every card starts on the model's full 24576-token context again, as in 3.8.3, and when a smaller context is set the engine sings the song as far as the room goes instead of refusing it.
- **A song that stopped at its limit is marked, not mistaken for a finished one**: the library shows "Cut short" on it, with the reason - the length limit (with a click to make it longer) or the style, lyrics and score taking too much of the model's memory.
- **A long song without flash attention keeps its length without running out of memory** ([#201](https://github.com/timoncool/YuE2-Studio/issues/201), [#228](https://github.com/timoncool/YuE2-Studio/issues/228)): without flash attention the sound is now rendered in pieces sized to the card's memory (on a 16 GB card about three minutes each) instead of shrinking the whole context, so the song keeps its full length; a 240-second song rendered in 120-second pieces peaked at 8.2 GB of card memory instead of 14.3 GB in one piece.
- **A song the graphics card runs out of memory on is made once more instead of lost**: the studio starts the engine again with the next smaller KV cache (16384, then 12288, then 8192), makes the song again and keeps that size for this card and model set. The journal says so, Settings - Local engine shows the size as chosen after the card ran out of memory with a button to go back to the full context, and a cache set by hand is never changed. A song stopped by you, or lost while training or stem separation shared the card, is not made again.
- **Describe by ear keeps to the processor when you chose it** ([#204](https://github.com/timoncool/YuE2-Studio/issues/204)): with the processor chosen in Settings - Engine the captioner still ran on the graphics card with its CUDA libraries; it now runs on the processor then, without them.
- **A program of the studio that crashes without a word says where it crashed** ([#204](https://github.com/timoncool/YuE2-Studio/issues/204), [#215](https://github.com/timoncool/YuE2-Studio/issues/215), [#181](https://github.com/timoncool/YuE2-Studio/issues/181)): when the engine fails to start, or the captioner or the trainer stops on an exit code such as 0xc0000005 or 0xc000001d before writing anything, the studio reads Windows' record of the crash and adds the module it happened in, the exception and the offset to the error and the engine log - the file name only, never a path.

## 2026-11-06 — 3.8.5

### Fixed

- **A song no longer runs out of memory on a 12 GB Blackwell card** ([#201](https://github.com/timoncool/YuE2-Studio/issues/201)): 3.8.4 turned flash attention off automatically on Blackwell cards (#194), which raised memory use enough to crash a 12 GB RTX 5070 that had worked in 3.8.3. The key-value-cache cap that already protected 8 GB cards now also applies whenever flash attention is forced off, on any card up to about 16 GB, so the song fits. A cache size set in Settings - Engine still wins.
- **LoRA training runs on Turing cards again** ([#199](https://github.com/timoncool/YuE2-Studio/issues/199)): on RTX 20-series cards (compute 7.5) the trainer stopped with "backend does not support" when a ConvRot8 step needed an F32 result; it now falls back to the F32 path on those cards instead of failing.
- **A long song no longer has an audible seam where its chunks meet** ([#183](https://github.com/timoncool/YuE2-Studio/issues/183)): the acoustic chunks now overlap and crossfade, so two chunks join without a click or a jump; this also smooths the problem behind [#145](https://github.com/timoncool/YuE2-Studio/issues/145).
- **The Hugging Face mirror is used automatically when Hugging Face cannot be reached**: on a network that cannot open huggingface.co — the most common setup failure in the telemetry, networks behind the Great Firewall among them — the studio now falls back to hf-mirror.com on its own, so the models and tools download instead of the setup stalling.

## 2026-11-05 — 3.8.4

### Fixed

- **The second section and the chorus no longer come out as sound-alike nonsense on newer NVIDIA cards** ([#194](https://github.com/timoncool/YuE2-Studio/issues/194)): the 3.8.0 move to a newer ggml brought a CUDA flash-attention kernel that is numerically wrong on Blackwell-generation cards (compute capability 10.0 and up, such as the RTX 5060 Ti), so a song sang the words right at the start and drifted into "sounds like singing but means nothing" later. The studio now turns flash attention off automatically on these cards; other cards are untouched and their speed does not change.
- **Songs are no longer lost to an out-of-memory crash on cards of 8 GB or less**: the smaller key-value cache that kept AMD cards of 8 GB or less stable was never applied to small NVIDIA cards, which crashed with an illegal-memory error mid-song (seen across many crash reports). The cap (9216) now covers any card of 8 GB or less; a cache size set in Settings - Engine still wins.
- **A finished song is no longer lost when the system temp folder cannot be written**: the FLAC was written through a temporary file, and a temp folder gutted or blocked by Windows lost the song at the last step. It is now encoded in memory.
- **Karaoke times original songs whose voice is buried under the mix** ([#192](https://github.com/timoncool/YuE2-Studio/issues/192)): when nothing is heard in the mix and the vocal separator is installed, the voice is lifted out and timed on its own, so a freely generated original is timed where the mix alone reported nothing - now with cloud recognition too.
- **Exported karaoke subtitles end when the line is sung, not at the next line** ([#189](https://github.com/timoncool/YuE2-Studio/issues/189)): SRT and LRC leave instrumental stretches empty instead of holding the last line, and the timings line up with the song.
- **Your chosen maximum duration is kept when a new Create loads a request** ([#184](https://github.com/timoncool/YuE2-Studio/issues/184)): reuse, an example or the writing assistant no longer resets it to the default.
- **The autogenerated lyrics fall back to your language instead of Russian** ([#198](https://github.com/timoncool/YuE2-Studio/issues/198)): a text-language selector was added, and under "Automatic" the lyrics follow the studio's own language when the request does not settle one.
- **Trained LoRA checkpoints show up again** ([#177](https://github.com/timoncool/YuE2-Studio/issues/177)): the studio now also finds checkpoints saved under the trainer's newer names (`*_joint_{ar,nar}_step<N>`), not only the older `native-{ar,nar}` ones.
- **Each changed component on the update screen has its own line** ([#180](https://github.com/timoncool/YuE2-Studio/issues/180)) instead of repeating the HT-Demucs description.
- **A score whose M:/L:/K: header is dropped is sung instead of thrown away**: the engine fills a default time, note length and key as a last resort.
- **The Russian typo in the score-edit assistant's placeholder is fixed** ([#195](https://github.com/timoncool/YuE2-Studio/issues/195)).

### Added

- **A 1980s Eurodisco LoRA is in the adapter catalogue.**

## 2026-10-28 — 3.8.3

### Fixed

- **Every engine runs on any x86-64 processor, with or without AVX2** ([#181](https://github.com/timoncool/YuE2-Studio/issues/181)): the engines are built as all-variants packages with no processor floor, so the 0xc0000005 crash on CPUs without AVX2 (such as older Intel i3) is gone.

## 2026-10-27 — 3.8.2

YuE2 Studio, ACE-Step Studio and MiniMax Music3 Studio are on one version again: 3.8.2 follows 3.8.0 here.

### Fixed

- **The engine starts when its port is taken or reserved**: the engine listens on port 18087, and when another program held it - or Windows had reserved it for Hyper-V, WSL or Docker - every song was lost with "cannot bind 127.0.0.1:18087". The studio now checks the port before the engine starts and, when it cannot have it, gives the engine a free one; the engine log says which program held 18087 (its name and PID) or which reserved range it lies in, and a song lost to a port taken later says so in the window's language.
- **A hub popup stays on screen once shown**, until it is closed, rather than going away when a song starts.
- **An M4A of Apple Lossless is kept as FLAC**: only an M4A or MP4 whose audio is AAC plays in the window as it is.
- **Downloads check, unpack and record their files off the service's workers**, so a gigabytes-large check no longer holds up the window's other requests; the update screen's progress keeps polling while the window around it redraws.

## 2026-10-27 — 3.8.0

### Fixed

- **Stems and Audio to MIDI on a computer with the CUDA Toolkit**: audio.cpp's CUDA 13 server looked for cuBLAS 13 beside itself and beside the engine only, while the engine takes it from an installed CUDA Toolkit and downloads none; the server then counted as not installed and HT-Demucs refused to run. The libraries on PATH, which the server loads too, now count.
- **The assistant starts on Linux with a glibc older than 2.38**: the CUDA builds of llama.cpp need glibc 2.38, so on Ubuntu 22.04 and the like the assistant did not start; there it now runs the card through the Vulkan build, and its settings say why, as in Speech Studio.
- **Programs started from the Linux AppImage no longer load its libraries**: the file manager, nvidia-smi, llama-server, Whisper, the trainer, the captioner and the command-line agents were started with the image's library path and could stop on a newer system («undefined symbol»); they start without it, as in Dub Studio.
- **A program downloaded without its execute bit runs on Linux and macOS**: an archive packed on Windows carries none - audio.cpp's Linux server among them - and the program answered «Permission denied» or was left out of the unpacking; the studio makes it executable.

- **A Radeon of 8 GB or less renders without flash attention and with a smaller cache**: on these cards Vulkan's flash attention made each step several times slower ([#86](https://github.com/timoncool/YuE2-Studio/issues/86)), and AMD cards of 8 GB or less were where songs were lost to "ggml_vulkan: device lost". The engine now starts there with flash attention off and a cache of 9216, the settings an RX 6650 XT user found fastest and stable; a cache size set in Settings - Engine still wins.
- **Style by ear fits the card it runs on** ([#149](https://github.com/timoncool/YuE2-Studio/issues/149), [#168](https://github.com/timoncool/YuE2-Studio/issues/168), [#169](https://github.com/timoncool/YuE2-Studio/issues/169)): MOSS-Music's memory grows with what it hears - from 11 GB for a minute to 18 GB for seven - and a song of five minutes ran a 16 GB card out of memory, while a card under 12 GB could not load it at all. The studio now gives it as much of the middle of a song as the card holds; a card under 12 GB hears with MOSS-Music's smaller Q4_K_M build (5.2 GB instead of 8.7, downloaded with the pack), and a card under 8 GB or one without CUDA 13 describes on the processor, two minutes of each song in a few minutes.
- **Closing the studio on a Mac stops the engine** ([#147](https://github.com/timoncool/YuE2-Studio/issues/147)): on macOS nothing ends a program with the one that started it, so the engine stayed after the studio closed, holding its memory, and the next start took it over with the models it had been started with - SheetSage2 downloaded since was not in it, and Cover said there was no transcriber. The studio now stops the engine as it closes, on every system.
- **Playback in the Linux AppImage run extracted** ([#157](https://github.com/timoncool/YuE2-Studio/issues/157)): the AppImage's GStreamer start-up script runs before the one that finds the AppImage's own folder, so in an extracted AppImage GStreamer looked for the computer's own plugins, loaded a second libsoup into WebKit's media process, and the window froze at the first press of play. The studio now points GStreamer back inside the AppImage before the window opens, and keeps its plugin registry apart from the computer's.
- **Instrumental only renders a score the model wrote without a voice** ([#148](https://github.com/timoncool/YuE2-Studio/issues/148)): with Instrumental only on and no score, Create first writes one, and from lyrics of section tags alone the model often writes no Vocal notes at all; moving the voice to the instrument then refused the score as "instrumental already", and Create stopped without a song. Such a score is now rendered as it is.
- **Every download is checked against the hash its publisher states**: a runtime, a model or a tool the studio fetches - from GitHub releases, Hugging Face, NVIDIA, PyPI - is compared with the SHA-256 its source publishes for the pinned version; a file that differs, cut off or altered on the way, is removed and the download says so with both hashes, instead of being installed. A file another program of timoncool's already has is taken only when it is the same bytes. cuBLAS 12.9 for karaoke and the stems' runtime now comes from NVIDIA's PyPI package, which has a published hash; the files are the same, and a computer that has them from 3.7.0 keeps them without a new download.
- **Karaoke and the stem separator load ONNX Runtime on a computer without the Visual C++ Redistributable**: ONNX Runtime imports msvcp140_1.dll, which the studio did not ship, so it loaded only where Windows already had it; the library now travels beside the engine with the rest of the Visual C++ runtime, and ONNX Runtime finds it there.
- **The style suggestions and the genres of Search speak the window's language** ([#152](https://github.com/timoncool/YuE2-Studio/issues/152)): the style phrases and genres stay in English, the language the model reads its style in, and a window in Russian, Chinese, Japanese or Korean shows each one's meaning beside it - in the suggestions of the style's voice and sounds and on the genre tags of the Search page (dubstep дабстеп, 回响贝斯, ダブステップ, 덥스텝).
- **Every window language is named in its own language**: Settings - Appearance - Language wrote Russian in the window's language («俄语» in a Chinese window, "Russian" in an English one) and, in English, Chinese, Japanese and Korean too, so a reader looking for their language did not always find it; the list now reads Русский, English, 简体中文, 日本語, 한국어 in every window.
- **A download from a server this network cannot reach fails in a minute and a half, not six, and names the server**: a connection that never opened - blocked, refused, timed out, no DNS answer - was tried eight times, 30 seconds each plus waits, before the setup said "could not start ... after 8 attempts"; it now gives up after three such attempts and says "could not connect to <host>", so it is clear whether Hugging Face, GitHub or NVIDIA is out of reach. For Hugging Face the message still points to the HF-Mirror in Settings - Network.
- **The device chosen for the engine is the one it computes on**: since the engine update it reads the device only from `--device`, and the studio still named it the old way, so CUDA, Vulkan or the processor chosen in Settings, Engine was ignored and the engine took its own pick. It is now passed as `--device`, and a device the engine does not have is named at the start with the ones it sees.
- **A failed song's reason is found in a long engine log**: the reason was looked for in the last 512 lines the window follows, and a song with LoRA writes more than that, so its start was gone and the song failed with no cause; the engine log file is read instead.
- **A CUDA failure names the card**: a song lost to a CUDA error says the card, its compute capability, the driver and the engine build it ran, which tells a card the build has no code for from a driver too old for it; a CUDA device the engine cannot open says what CUDA answered.
- **The engine opens files in folders named in any language**: on Windows its tools read paths through the system's ANSI code page, so a folder or file name with characters outside it (Chinese on a Russian or English Windows, Cyrillic on an English one) reached them as "?" and was not found; the engine now runs with the UTF-8 code page.
- **Every missing model file can be downloaded by hand**, as in MiniMax Music3 Studio: under the chosen set, on the first-run page and in Settings - Models, each file not on disk is listed with its exact name and size, its address at the pinned revision on Hugging Face (and on HF-Mirror when that is the source), a copy button and the folder it goes into. The writing assistant's Gemma models are pinned to a revision too, so a re-upload on their repositories cannot change what is downloaded.
- **A runtime of 3.7.0 is updated to today's pin, not taken for it**: llama.cpp and the other runtimes the studio downloaded before it kept records are judged by the one file of each pinned archive that tells the versions apart - its exact size read from the archive's index - so llama.cpp b11236 left on disk shows as not installed and is fetched at b11900, and ONNX Runtime 1.30.0, today's pin, is kept. Every model the studio downloads - Gemma, the karaoke's Whisper, MOSS-Music, Beat This! - comes from a pinned commit instead of a repository's latest files; the assistant's models count as installed only at their pinned size.
- **"Use models I already have" says what it left and why**, as in MiniMax Music3 Studio: besides how many files it took, it names each model file of the chosen folder it did not take - one with the studio's name but another size (another build), a GGUF of none of the studio's sets, or one it could not link or copy.
- **The writing assistant's model downloads through the HF-Mirror** when Settings - Network takes models from it, as the songs' models already did.
- **More audio decodes**: ADPCM WAV, MP1 and MP2 audio, and Matroska and CAF containers.
- **A song lost to an engine that crashed says how it ended**: the exit code the engine left (0xc0000005 an access violation, 0xc000001d an instruction the processor does not have, and others) is noted and told in words.
- **Changing the cover look no longer freezes the window** ([#150](https://github.com/timoncool/YuE2-Studio/issues/150)): switching between Pattern, Photo for the style and AI generation writes the new cover into every track, and the window read the whole library again after each track - with the replay data of every song, megabytes for a library of a few hundred - so clicks and typing stopped answering until the pass was over. The library list now leaves the replay data out (a re-render reads it from the song), and a burst of changes is read at most every two seconds.
- **Style by ear shows what it is missing** ([#168](https://github.com/timoncool/YuE2-Studio/issues/168)): the card in Settings - Models stayed red with every file of it downloaded, because the tempo model also needs ONNX Runtime and the card did not list it; the runtime is now a row of the card with its own download, and a failed install is said on the card instead of only in the service log.
- **Variations no longer stop the engine** ([#134](https://github.com/timoncool/YuE2-Studio/issues/134)): with Variations at 2 or more the graphics card failed with "CUDA error: an illegal memory access" and the song was lost - the most frequent failure of 3.7.0. The flash attention kernel that skips masked keys read past its mask for the second variation; it now reads the one mask every variation shares, and both variations render.
- **A note written while the song is being made stays** ([ACE-Step Studio #25](https://github.com/timoncool/ACE-Step-Studio/issues/25)): the note of a song still in the making was cleared when the song was done; it now goes into the finished songs and is saved with them.
- **Show JSON stays open** from song to song in the song's details, to compare their settings ([ACE-Step Studio #48](https://github.com/timoncool/ACE-Step-Studio/issues/48)).
- **The create form keeps its settings** ([YuE2 Studio #134](https://github.com/timoncool/YuE2-Studio/issues/134)): the steps, the solver, guidance, sampling and the other generation settings went back to their defaults at every start and every F5; they now stay, as the words, the length and the file format do, until "Reset to reference" puts the defaults back.
- **Change cover works in the Library** ([ACE-Step Studio #48](https://github.com/timoncool/ACE-Step-Studio/issues/48)): the button showed on the Library's songs but opened nothing; it opens the cover editor as on the create page.
- **Mel-Band RoFormer and HT-Demucs download from Settings - Models - Split into stems** ([YuE2 Studio #134](https://github.com/timoncool/YuE2-Studio/issues/134)): the card's Download button sent the engine's name, which the studio did not know ("unknown asset roformer"), so neither separator could be installed from there in 3.7.0; it now installs the engine whole on the chosen device, the bin removes that engine's files (it always removed HT-Demucs before), and the runtime downloading after HT-Demucs's model shows its progress instead of "not installed".
- **Karaoke recognition no longer closes the studio on processors without AVX-512**: the transcribe.cpp engine of 3.7.0 was built for the processor it was built on and used AVX-512 instructions, so on most Intel and older AMD processors the first karaoke stopped the studio without a word. The engine is now built for every x86-64 processor with AVX2 (Intel since 2013, AMD since 2017), as fast as before, and on a processor without AVX2 the studio says so instead of closing.
- **Karaoke recognition on the graphics card without the CUDA Toolkit**: the recogniser's CUDA build looked for cuBLAS in the program's folder and on PATH, not beside itself, so on a computer without the CUDA Toolkit it did not load (error 126) though cuBLAS had been downloaded next to it; it now finds the libraries beside it. A recogniser left by an earlier version is no longer taken for the current one: it shows as not installed until Download replaces it.
- **Describe by ear for a recording from disk** ([#131](https://github.com/timoncool/YuE2-Studio/issues/131)): on the Cover page the button showed only for a track of the library, so a recording chosen from disk had no way to get its style by ear; it now shows for either, and agents describe a file with `recording_describe_style`.
- **Make it longer carries on a song that had ended** ([#142](https://github.com/timoncool/YuE2-Studio/issues/142)): a song that stopped on its own had sung its whole score, so the seconds added had nothing to follow and came out as silence. The score is now written on first, from the section before its close, and the new part plays it in the same key, tempo and chords. A song cut short by its length still carries on under the score it has left.
- **A chord bed plays to its end** ([#141](https://github.com/timoncool/YuE2-Studio/issues/141)): the bed left the band one long rest a row ("Z4"), and over such rests the model lost count of the bars, so a song came out shorter than its bed or ran on to the length limit. The bed now writes a rest in every bar, and a 3:29 bed rendered to 3:23 on each seed we tried, where it had ranged from 3:38 to the 5:00 limit.
- **SheetSage2 counts as installed only with its MERT** ([#137](https://github.com/timoncool/YuE2-Studio/issues/137)): the transcriber reads MERT of its own precision, a file the models page never showed. With SheetSage2 on disk and its MERT missing, the page said "installed" while the engine ran without a transcriber and Cover said there was none. The page now shows it as not installed, and Download fetches the missing MERT.
- **Style by ear on macOS and Linux** ([#138](https://github.com/timoncool/YuE2-Studio/issues/138)): the captioner was only published as a Windows build, so the download said "is a Windows build and is not available on this platform yet". The Mac app and the Linux packages now carry their own captioner, built with the MIDI transcriber.
- **A new model set no longer costs the songs in the making**: when a model download finished or another set was chosen, the engine was restarted at once, and the songs queued or rendering on it were lost. The restart now waits until every song sent to the engine is back in the library, and new songs wait for the restart.
- **A lost song names the right last line**: after a run with LoRA songs the engine log held more lines than the studio read, so a song lost when the engine stopped was told the restarted engine's "[Server] Listening" instead of what the engine was doing when it stopped.
- **The training warning gives advice that works** ([#144](https://github.com/timoncool/YuE2-Studio/issues/144)): when the card's own memory was full, Fast, Balanced and Thorough were told to lower the rank, a setting those recipes do not have; they are now told to close what uses the card or to choose the As before recipe and lower its rank.
- **Training writes a step as one line**: each trained step rewrote the run's whole file with every step so far, and the training page read the whole training log twice a poll; steps now go into a file of their own a line at a time, and the log is read once.
- **Songs reach the library again with the updated engine**: the engine now sends the VAE latents of each track after its audio, and the studio refused the whole result ("unsupported engine result part content type: application/octet-stream"), so every song failed at the end. The latents are now read with their track.
- **A note written while the song is being made always reaches it** ([ACE-Step Studio #25](https://github.com/timoncool/ACE-Step-Studio/issues/25)): when the library showed the finished song before the job's answer was read, the note, the details moving to the song and the ready notice were skipped; they now happen either way, and the note shows in the details as soon as it is saved.
- **Mel-Band RoFormer says when the processor cannot run it**: its builds need AVX2, FMA, F16C and BMI2, and on an older processor the separator closed without a word; the studio now names what the processor lacks before it starts.
- **Auto does not try Vulkan on an NVIDIA card that runs CUDA**: after a failed CUDA start Auto went on to Vulkan on the same card, the path that hung NVIDIA cards until a driver reset in MiniMax Music3 Studio; such a card now goes from CUDA to the processor. An NVIDIA card neither CUDA build runs on still uses Vulkan.
- **A component downloaded by an earlier version is updated with the studio**: the engine's CUDA libraries, the writing assistant's llama.cpp, the karaoke recogniser, the stem separators and the other runtimes counted as installed as soon as files of their names were on disk, so after an update a computer kept the old build - the way ACE-Step Studio 3.7.0 kept a recogniser built with AVX-512 that closed the studio on most processors. Each download now leaves a record of the version it came from beside it, a component of another version shows as not installed and Download replaces it, removing only the files its old record lists; a download from before records is kept only when its files are those of today's version.
- **A song lost to the computer's memory says so**: an engine stopped by `std::bad_alloc` was reported as the graphics card running out of memory, and under Auto could even leave the card for the session; it now says the computer's memory (RAM) ran out, for a lost song and for a failed load, and keeps the card.
- **A score the model wrote wrong is written again**: when the planned score had no key, meter or note length, or no bars to sing ("its header has no well-formed K:"), the song stopped with that error. The engine now plans it again up to twice with the next seeds before giving up, and the same request still gives the same song ([ServeurpersoCom/yue2.cpp#21](https://github.com/ServeurpersoCom/yue2.cpp/pull/21)).
- **The Library shows a song's details beside the list**, as the create page does ([ACE-Step Studio #48](https://github.com/timoncool/ACE-Step-Studio/issues/48)): a click on a row chooses the song without playing it and the details open at the side on a wide window, over the page on a narrow one; the details button opens and closes them. In Russian the Library is called Медиатека.

### Changed

- **The update screen**, as in ACE-Step Studio and Dub Studio: the first start of this version shows what it changed in what the studio downloads - what is updated (old version → new, size), what is new, and what earlier versions left that nothing reads any more (the ONNX HT-Demucs, HOT-Step's MIDI transcriber, the ONNX Parakeet) with the space it frees - each with its reason. One button downloads it all and removes the leftovers only once what takes their place is in, and until then everything stays where it was; Later puts it off, and Settings - Models keeps it. An update downloads the new version beside the old one and removes the old files only after the new download has arrived and matched its hash. Agents read and apply it with `models_update_plan`, `models_update_apply` and `models_update_later`.
- **Stems and Audio to MIDI run on audio.cpp's server**, the one Speech Studio and Dub Studio run: HT-Demucs 6s separates from audio.cpp's own GGUF (f16, 55 MB) on CUDA, on Vulkan on AMD and Intel cards, or on the processor; MuScriptor of every size reads its folder as before and transcribes medium about twice as fast as HOT-Step's port, with the same notes, on an NVIDIA card or a Mac, and on the processor elsewhere. The studio downloads the server and its CUDA libraries itself; the server stops when its work is done, so it holds none of the card the songs need, and Stop ends a run at once. The Quality setting of the stems goes: audio.cpp cuts and joins the segments itself. The ONNX HT-Demucs and HOT-Step's transcriber of earlier versions are removed at start.
- **llama.cpp b11900** for the writing assistant; the Windows CUDA runtimes of llama.cpp are the same files and are not downloaded again. ONNX Runtime stays at 1.30.0 and now starts with its usage telemetry off - Microsoft's builds send it unless told not to - and the studio stops with the reason if it cannot turn it off.
- **Notices from Studio Hub as every studio shows them**: popups show to everyone, not only in the test channel, and wait until no song, re-render, cover or timing is being made; the sections a notice names are the hub's (create, library, news, tools, settings); a link in a popup counts as its click; the hub's news stand among the release notes by date with their picture, all their buttons and the ad label. The window's own status reads are no longer counted as features used.
- **The interface can be scaled** ([#165](https://github.com/timoncool/YuE2-Studio/issues/165)): Settings - Appearance - Interface scale draws the whole studio from 90 to 150 % and keeps it for the next start; Ctrl + plus and Ctrl + minus, or Ctrl with the mouse wheel, change it too, and Ctrl + 0 returns to 100 %.
- **Karaoke timings download as SRT too** ([#153](https://github.com/timoncool/YuE2-Studio/issues/153)): beside Download LRC in the song's details, Download SRT saves the same timings as subtitles for video editors that take SRT and not LRC (CapCut, Jianying, Premiere): each line runs until the next one starts, the last for three seconds.
- **An Analyzer look for the spectrum**, as in ACE-Step Studio ([ACE-Step Studio #58](https://github.com/timoncool/ACE-Step-Studio/issues/58)): one continuous curve over every point of the FFT, 20 Hz to 22 kHz, with a frequency scale in Hz and a level scale in dB; the Hi-Fi look now reaches 22 kHz instead of stopping at about 16.7 kHz.
- **Why a song failed is said in the studio's language**: a song refused before it is sent, lost with an engine that restarted, given up by the engine or not taken into the library is told in English, Russian, Chinese, Japanese or Korean, as the window is set - among them a song longer than the prompt and the score leave room for, and a score the model wrote that cannot be sung; the service keeps the English text for its log, the statistics and agents, with a code and fields beside it.
- **Engine updated from yue2.cpp upstream**: the latest ggml and the --device choice of the compute device; our fixes stay on top.

## 2026-10-21 — 3.7.0

### Added

- **Cleaner vocals with Mel-Band RoFormer.** Settings - Models - Stems now offers Mel-Band RoFormer voc_fv6 (Q8_0), Dub Studio's separator run by BSRoformer.cpp, beside HT-Demucs: it splits a track into the vocals and the instrumental, more cleanly, and the vocals of vocals-only songs and of training are separated with it too; on an NVIDIA card it runs on the engine's cuBLAS, elsewhere on the processor. HT-Demucs stays the default for six stems ([#108](https://github.com/timoncool/YuE2-Studio/issues/108)).
- **Sing again with new words.** A song's menu - Sing again with new words: the song comes to the create form with its score and both seeds, without the take that sang the old words, so the new lyrics are what is sung; under the lyrics the studio names every sung line whose syllable count left the old one, since such a line moves the melody. Agents count syllables with `lyrics_syllables` ([#108](https://github.com/timoncool/YuE2-Studio/issues/108)).
- **LoRA from your own folder, without a copy.** LoRA page - Add from folder: every LoRA of a folder you keep for all your programs (ComfyUI, a trainer) and its subfolders is taken in place - a folder with adapter_config.json is one LoRA, elsewhere each .safetensors is one - by a hard link, copied only from another drive, and the studio says which; agents use `lora_import_folder` ([#98](https://github.com/timoncool/YuE2-Studio/issues/98)).
- **Instrumental only.** A switch on the create page above Create: the voice of the score turns into rests before anything is sung (a score is written first when the form has none), the lyrics keep only their section tags, and the Instrumental LoRA is added to the song's LoRA list, downloaded first when it is not installed; the button then reads Create instrumental. Agents set it with `instrumental` in `create_form_set` ([#115](https://github.com/timoncool/YuE2-Studio/issues/115)).
- **A saved stem names its song's tempo and key.** A vocal or any other stem saved for a DAW is named like `Song - vocals - 109 BPM, D major.wav`, read from its score ([YuE2 Studio #108](https://github.com/timoncool/YuE2-Studio/issues/108)).
- **A unique pattern for every song.** Settings - Covers - Pattern - Unique pattern of each song: the shapes come from the song's lyrics (a song without lyrics, its title) and the colours from its style, out of the pattern style's own palette, so songs of one style share their colours and new lyrics draw new shapes; a changed style or text draws the pattern again. The choices now read Pattern, Photo, Generation; a photo for the style stays the default ([ACE-Step Studio #52](https://github.com/timoncool/ACE-Step-Studio/issues/52)).
- **Your own agent CLI writes the words.** Settings - Models - Writing assistant - Agent (CLI): Claude Code, Codex, opencode, Antigravity or Muse Code installed on this computer writes the lyrics, styles and layouts on your own account with it, one hidden run per draft, without tools; the panel shows which are installed, how to install and sign in, and tests one with a short draft. Antigravity runs only sandboxed. Agents see the CLIs with `assistant_cli_agents` ([#112](https://github.com/timoncool/YuE2-Studio/pull/112), thanks to GuilhermeAmado).
- **An agent reaches everything the studio does.** A test now holds every route of the studio to a tool or to a written reason, and the agent gains what it lacked: the network proxy and the HF-Mirror (get, set, test), access from the network, the Activity journal, the look of tracks without a cover, photo and pattern covers and photo search, video background search, a song's note, its own MIDI file, a playlist by itself, the score's MIDI export and import, instrumental, vocal octave and section marks, the graphics cards, the downloadable parts' state, and taking an ended job's card off the page.
- **Lyrics in a video clip, found where they are.** The video screen's Text tab always shows the lyrics overlay: a song without karaoke timing gets a button that makes it there, and the overlay turns on when it is done; without karaoke set up it says where to set it up. Until now the overlay section was hidden for such a song ([#118](https://github.com/timoncool/YuE2-Studio/issues/118)).
- **Fade in and fade out.** The create page's extra settings take seconds for a fade at the start and at the end of the made song, so an ending no longer stops abruptly; the studio applies them to the song it keeps, Reuse Prompt and a re-render keep them, and agents give `fade_in` and `fade_out` ([#109](https://github.com/timoncool/YuE2-Studio/issues/109)).

### Fixed

- **Karaoke on an instrumental no longer hangs on "downloading"**: the studio checked the song after fetching the recogniser and left that download's line running when it then refused the track; the song is checked first, and a finished download ends its line.
- **LoRA training on Linux** ([#126](https://github.com/timoncool/YuE2-Studio/issues/126) by boiler): the training page read the engine's CUDA build, which the Linux package never has, and refused a CUDA 13 card; it now reads what the card and driver run, and on Linux the trainer you build (`YUE_TRAIN_BIN`, `YUE_CAPTION_BIN`) links the system's CUDA. Karaoke on Linux takes the CUDA build of transcribe.cpp the same way.
- **A long step no longer gets the engine restarted** ([YuE2 Studio #129](https://github.com/timoncool/YuE2-Studio/issues/129)): an engine inside a long step does not answer its health check in time, and the studio took that for a crash and restarted it, losing the song; while a job is running and the engine process is alive, it is at work.
- **Auto stays on the graphics card after a silent engine exit** ([YuE2 Studio #127](https://github.com/timoncool/YuE2-Studio/issues/127), [#128](https://github.com/timoncool/YuE2-Studio/pull/128) by ramishi): an exit with no device error in its log (out of memory, a kill, a slow start) no longer moves Auto to the processor for the rest of the session.
- **The create form keeps its words** ([ACE-Step Studio #54](https://github.com/timoncool/ACE-Step-Studio/issues/54)): the name, the style and the lyrics stay across restarts, as the length and the file format do, until Reset clears them.
- **The training page says where to install the card runtime.** When preparation measures tempo on the processor, its notice now names the way to the graphics-card ONNX Runtime for this machine's card: Settings → Models → Optional extras → Split into stems → Graphics card on NVIDIA, Karaoke timings → Graphics card on AMD and Intel (DirectML).
- **A computer's memory as its box says it.** The studio counted RAM in 10⁹-byte gigabytes, so a 32 GB computer read 34 GB (in the issue form too); memory is now counted in 2³⁰-byte gigabytes, as video memory already was, and so are the model sets' needs.
- **A cover from a FLAC, OGG or M4A recording.** The engine reads WAV and MP3 only, and any other recording stopped at "cannot decode audio"; the studio now decodes it itself and gives the engine a WAV ([#121](https://github.com/timoncool/YuE2-Studio/issues/121), [#93](https://github.com/timoncool/YuE2-Studio/issues/93)).

### Changed

- **Karaoke's Parakeet on transcribe.cpp.** Parakeet v3 and Parakeet Ultra run as GGUF Q8_0 on transcribe.cpp, the engine Dub Studio and Speech Studio use, instead of ONNX Runtime: its CUDA build on an NVIDIA card with a CUDA 13 driver, its Vulkan build on any other card (and on Linux without the system's CUDA 13 cuBLAS), its processor build without a card; on a Mac Metal on Apple silicon and the processor on Intel. The files have Dub Studio's names and folders, so one program's copy serves the others, and the model leaves the graphics card when a recognition ends, so the card is the music engine's again. A saved fp32 choice becomes Parakeet v3 (full weights are not kept), and the ONNX Parakeet folders of 3.6 and earlier are removed at start.
- **Whisper on the graphics card keeps int8 weights** (int8_float16) instead of float16.
- **Audio to MIDI and the training pack are one download.** The MIDI transcriber, the trainer and the captioner come from one HOT-Step build that shares its graphics-card libraries, in one folder: 133 MB once instead of 126 and 132 MB apart, and installing either one installs both ([YuE2 Studio #104](https://github.com/timoncool/YuE2-Studio/issues/104)).

## 3.6.1 — not released on its own; its fixes are part of 3.7.0

### Fixed

- **An agent sees the window as you do.** Through the studio's MCP it now sees folded sections (open or closed) and the options of open lists, reads a field by its own label rather than by the options inside it, and a field it fills while the window is in the background saves as after your own click.
- **LoRA preparation says which song does not fit and why.** A song longer than the model's 24576 tokens (prompt, score and audio together) passed preparation and failed at its end with "prepared manifest failed reader roundtrip"; the trainer now names the song and its sizes, and a roundtrip failure carries the reader's reason ([#110](https://github.com/timoncool/YuE2-Studio/issues/110)).
- **Karaoke and stems on a Mac.** The Mac build downloaded the Windows ONNX Runtime and could not load it; it now takes Microsoft's macOS arm64 build, runs Parakeet and the separator on the processor, and the app may load that library (it is signed by Microsoft, not with the app). Whisper and the CUDA and DirectML parts are not offered on a Mac, where they cannot run ([#105](https://github.com/timoncool/YuE2-Studio/issues/105)).
- **A download Hugging Face does not answer says why and what to do.** The error kept only "error sending request" and lost the cause (the name not found, a timeout, a refused connection); it now names it, and when the model comes from Hugging Face it points to Settings - Network, which can take models from the HF-Mirror instead.
- **Karaoke that cannot start says why and ends.** An ONNX Runtime the studio could not load stopped the recogniser with a panic: the karaoke stayed "running" for ever and every later try answered "Mutex poisoned" until a restart. The library is now loaded before any work and a failure is that work's error, with the library's path; a recogniser that stops ends its karaoke as failed ([#106](https://github.com/timoncool/YuE2-Studio/issues/106)).
- **The song details button is back on wide windows.** 3.6.0 hid it on the create page whenever the details could sit beside the list; it shows at every width again ([#99](https://github.com/timoncool/YuE2-Studio/issues/99)).
- **The Linux AppImage starts its engine again.** The AppImage put the MIDI tool's older ggml library on the path every program inherits, so the engine loaded it instead of its own and stopped at once ("undefined symbol: ggml_prec_set_acc"). Every program the studio starts now loads the libraries beside it first: the engine, the writing assistant, the trainer, Audio to MIDI and the karaoke recogniser ([#97](https://github.com/timoncool/YuE2-Studio/issues/97)). Thanks to angelside, who found the cause.
- **The writing assistant works on Linux.** It downloaded the Windows builds of llama.cpp and could never start; it now takes llama.cpp's Linux builds for the processor, Vulkan and CUDA ([#114](https://github.com/timoncool/YuE2-Studio/issues/114)).

## 2026-10-16 — 3.6.0

### Added

- **A library as roomy as a music service's.** Compact rows show three times as many songs; the tabs count their songs and the filters say how many of how many are shown. Filters pick where songs came from (made in the studio, imported, stems and processing) and those with karaoke or processed versions; Recently played joins the orders. A right click on a song opens its menu, which gains Play next and Add to queue. In a selection the bar stays on screen while the list scrolls, Shift+click takes a range, Ctrl+A every song and Esc leaves it, and the chosen songs can be liked, queued or downloaded at once. Liked and Playlists say what to do when they are empty.
- **Playlists to keep and play.** A playlist's name and description change in place, its songs move by dragging or Alt+Up/Down, and songs are found and added on its own page; a song taken out comes back with Undo. Its picture is the covers of its songs, the same on its card and its page; the song playing is marked; Shuffle plays it in a mixed order, and a card has Play on its cover and a menu on a right click. Adding songs says which playlist they went to and which were there already. Back from a playlist returns to the Playlists tab. Agents queue songs with `player_queue_add`; `playlist_update` takes the whole order.
- **Winamp plays the studio's playlists.** The studio's shuffle and repeat go into Winamp and come back; LOAD LIST and ADD open the studio's playlists, the liked songs and the whole library, and SAVE LIST writes over the playlist the music came from or into a new one.
- **A track's file carries how it was made.** Besides the title, lyrics and cover, the file now holds the song's note as its comment, its whole style, and its generation settings (a JSON document of seed, models and options, without paths on your computer) in fields of the studios' own. Importing such a file back fills Reuse Prompt with what it was made with, in the studio that made it; any file brings its title and lyrics, and the library says how many files came in. Tracks made before get theirs at the first start. Settings › Privacy turn it off, and every stored track is tagged again ([ACE-Step-Studio #50](https://github.com/timoncool/ACE-Step-Studio/issues/50)).
- **Several tracks to MIDI at once.** Choose songs in the library or on the create page and press To MIDI: they are turned into MIDI one after another, Studio tools shows which track it is on and how many are done, Stop ends the set, and a track that fails is named while the rest go on. Agents give `song_ids` to `midi_transcribe` ([YuE2-Studio #94](https://github.com/timoncool/YuE2-Studio/issues/94)).
- **Sorting out a long list of songs.** A song's row has a Delete button beside Add to playlist, and the chosen songs of a selection go to a playlist in one go. The Library's All and Liked tabs have the create page's search, filters, selection, Like, Add to playlist and Delete, and a details button that opens the song's details over the page and closes them again ([ACE-Step-Studio #48](https://github.com/timoncool/ACE-Step-Studio/issues/48)).
- **OGG and FLAC songs can be imported into the library**, beside MP3 and WAV, and turned into MIDI, stems or karaoke like any other ([YuE2-Studio #94](https://github.com/timoncool/YuE2-Studio/issues/94)).
- **The version in the window title and under the studio's name**, with "Portable" on a portable copy, so a copy waiting to be updated tells which it is ([ACE-Step-Studio #40](https://github.com/timoncool/ACE-Step-Studio/issues/40)).
- **Every settings slider takes a typed number.** The value beside a slider is a field: type `0.40` for a LoRA's strength, `2:10` for a duration or `6` for an equalizer band, and Enter sets it, kept within the slider's range (a comma works as the decimal point, Escape puts the value back). On LoRA strength, the creation settings, audio processing, the equalizer, the Winamp size and the video clip editor.
- **Any engine launch flag and a hand-built engine.** Settings - Local engine take one line of extra flags for the engine, split as a shell would and placed after the studio's own, and an engine executable of your own build, picked in a file dialog and checked when saved. The restart button saves the page first and starts what it shows; an old engine still holding the port is waited for and refused instead of being reused with its old flags. Ported from [@wuyue92tree](https://github.com/wuyue92tree)'s change to ACE-Step Studio ([ACE-Step-Studio #46](https://github.com/timoncool/ACE-Step-Studio/pull/46)).

### Fixed

- **"Instrumental" is not a genre.** A style that starts with "instrumental" no longer files the track under the genre Instrumental in its file; the next phrase that names music is taken, or none.
- **An installation under Program Files downloads the engine's libraries.** The studio put NVIDIA's cuBLAS beside the engine, where Windows lets no program write without administrator rights, so an installed studio stood at "Downloading the engine library - 0%" for ever. Where the engine's folder cannot be written, the libraries now go to the studio's data folder and the engine finds them there ([ACE-Step-Studio #49](https://github.com/timoncool/ACE-Step-Studio/issues/49)).
- **Stems, karaoke and Audio to MIDI work on Linux.** The studio downloaded the Windows builds of their runtimes on Linux and stopped there without a word. It now takes Microsoft's and NVIDIA's Linux builds of the same versions - ONNX Runtime with CUDA, cuBLAS, cuDNN, cuFFT, cuRAND - and Purfview's Linux Whisper, runs the separator and recogniser on an NVIDIA card there, and the Linux packages carry the MIDI transcriber ([YuE2-Studio #95](https://github.com/timoncool/YuE2-Studio/issues/95)).
- **A download that cannot start says so in its panel** instead of leaving the bar where it was.
- **"Use models I already have" takes only the models in the folder.** A file was taken for every model of the same size, and many models of one architecture weigh the same to the byte, so four files came in as a dozen models with the wrong weights under their names; a file under another name is now taken only when its contents are that model's ([ACE-Step-Studio #40](https://github.com/timoncool/ACE-Step-Studio/issues/40)).
- **One version everywhere.** The studio's version is written in `desktop/src-tauri/tauri.conf.json` alone: the window, the service, the interface, the project page and the release all read it there, and the studio names itself to the sites it asks with it instead of 0.1.0.
- **An agent's command to a closed window fails at once.** A window that closed without saying so kept the agent waiting the full five minutes for its answer; the command now fails as the window goes, and the next call reaches another open window or says none is open.
- **The window gets the microphone it asks for.** WebView2 left the request with no answer and no prompt, so recording in the audio editor waited for ever; the studio's own page is now allowed the microphone, nothing else is.
- **A song lost to the graphics card names the error.** "The graphics card failed" now carries the engine's own CUDA or Vulkan error, and a song lost to an engine that ended without a word says the last thing it wrote, so the cause can be told apart instead of guessed.
- **A recording that will not play says why.** The player of a training song or a stem turned to Pause and stayed silent when the window could not play the file; it now stays on Play and names the reason the window gave ([YuE2-Studio #75](https://github.com/timoncool/YuE2-Studio/issues/75)).
- **Training songs play in the window.** The player of a song in a training set asked the window's own page for the recording instead of the studio, so in the window it stayed silent while a browser played it ([YuE2-Studio #75](https://github.com/timoncool/YuE2-Studio/issues/75)).
- **Access from the network can be turned on from a browser on the studio's own computer**, not only in its window, so a studio on a server without a desktop is reachable; and access turned on by hand in `studio-settings.json` without a key now gets one when the studio starts instead of staying on this computer only ([ACE-Step-Studio #47](https://github.com/timoncool/ACE-Step-Studio/issues/47)).
- **Downloads that stall come back.** A connection that stopped sending held the download at the same byte for ever, with no error and no retry - most visibly the engine libraries from NVIDIA, which kept the start screen at "Downloading the engine libraries - 0%" ([YuE2-Studio #92](https://github.com/timoncool/YuE2-Studio/issues/92)). A silent connection is now dropped after a minute and the piece is fetched again, and a server that refuses a file says so at once instead of after two minutes of retries.
- **Only the studio's own window and agents can use it.** A web page open in your browser could send requests to the studio on this computer, and the studio answered any site; it now refuses pages of other sites, and requests that reach it under another site's name (DNS rebinding), as Dub Studio does.

## 2026-10-14 — 3.5.5

### Fixed

- **The engine starts on macOS.** The bundled engine looked for its libraries in the build machine's folder and never started on a Mac; it now finds them beside itself ([#79](https://github.com/timoncool/YuE2-Studio/issues/79), [#81](https://github.com/timoncool/YuE2-Studio/issues/81)).
- **The writing assistant works with OpenRouter.** Saving the model put the assistant back on a local provider, so with a key and a model chosen it still said "not installed" and the wand opened the setup page; the choice now stays, and the providers page no longer undoes a choice made on the models page ([#80](https://github.com/timoncool/YuE2-Studio/issues/80)).
- **Imported tracks show their real length.** An MP3 was measured as if it were 128 kbps, so a 320 kbps file showed two and a half times longer in the library than in the player; files are measured from their own headers, and tracks already imported are measured again on start ([#77](https://github.com/timoncool/YuE2-Studio/issues/77)).
- **The song details button stays on wide windows.** It disappeared above a certain width, and once the side panel was closed nothing opened it again ([#84](https://github.com/timoncool/YuE2-Studio/issues/84)).
- **The audio editor keeps the sample rate.** It decoded every file at 44.1 kHz, so a 48 kHz song was resampled on opening and saved at 44.1 kHz; it now opens and saves at the file's own rate ([#83](https://github.com/timoncool/YuE2-Studio/issues/83)).
- **"Without stopping" stops when a song fails.** It sent the same request again and again although each one failed - a deleted source song, a card out of memory - hundreds of times in a row; a failed song now switches it off and says why.
- **A failed song names the cause.** The message showed the engine's last complaint, such as "encode failed", instead of the first one that caused it.
- **Models not downloaded yet are called that.** "Not installed" next to a model read as a broken installation.

## 2026-10-11 — 3.5.4

### Fixed

- **Exports from the MIDI editor are saved.** Export WAV, Export MP3 and the MIDI download filled their progress bar and then did nothing in the desktop window; they now open the Save dialog, named after the song ([YuE2-Studio #71](https://github.com/timoncool/YuE2-Studio/issues/71), [#72](https://github.com/timoncool/YuE2-Studio/issues/72)).
- **Playback on Linux.** The AppImage now carries the GStreamer libraries and plugins the window plays sound with, so playing a song no longer crashes on systems such as Arch ([YuE2-Studio #70](https://github.com/timoncool/YuE2-Studio/issues/70)).
- **Songs stay on this computer's engine.** Settings from an older build could switch song-making to OpenRouter with no model chosen, and every song then stopped with "OpenRouter music requires a selected model"; songs go back to the studio's own engine, and OpenRouter can be picked for songs only once its catalog offers a model ([ACE-Step-Studio #37](https://github.com/timoncool/ACE-Step-Studio/issues/37)).
- **The "Classical Music" example was a Christian song** (mislabelled at its source); it is now named for what it is ([#69](https://github.com/timoncool/YuE2-Studio/issues/69)).
- **Lengthening a song adds the seconds asked for.** Re-render with "+N s" carried on from a track that had already ended, so the model often ended it again at once and the song stayed as long as before; the end now waits until most of the added seconds are composed.
- **A context of 4096 no longer stops every song.** The score alone can take 4096 tokens, so the engine setting now starts at 8192, and a smaller saved value is raised.

## 2026-10-10 — 3.5.3

### Fixed

- **Works offline.** With the computer offline the window held every read and change until a network came back:
  a song stood at its last stage although it was made, and a song deleted came back when Wi-Fi was turned on.
  The window talks to the studio on this computer and no longer waits for a network.
- **Describe by ear hears FLAC songs.** Since songs are kept as FLAC the captioner refused them; they are handed
  to it as WAV.
- **WAV (32-bit float)** is offered again beside FLAC and MP3, in the form and in Re-render.
- **Audio to MIDI keeps the size you pick.** The models page put the choice back to medium while a download ran,
  so small and large looked impossible to get; the largest size downloaded is now the one offered first, on the
  models page and on the tools page.
- **Send to the form keeps the sound seed.** A song with only the sound seed fixed came to the form with the random
  switch on, which threw that seed away; the switch is now off whenever the song has a seed.
- **Linux packages run on Ubuntu 22.04** and other systems with glibc 2.35 or newer; they needed 2.38.

## 2026-10-10 — 3.5.2

### Added

- **News strips.** Short notes from the author appear as a strip across the top of the window, in the
  window's language, with a link and a close button; the first one is about Dub Studio, the video dubbing
  studio. A closed strip does not come back.

### Fixed

- **Quitting and updating ask in the studio's own language.** The question about quitting while a song is
  being made and the update offer are now part of the window, in its language and look, instead of English
  system dialogs. Closing the window a second time still quits if the window stopped answering.
- **The day's statistics leave when the studio closes** instead of at its next start.
- **A model set put together by hand is counted as it was when the song started**, not as it was when the
  song ended.
- **Statistics count finished songs by job** as well as by song, so the share of failed songs compares
  like with like.
- **Linux builds are marked experimental** in the README, with an invitation to Linux users to polish them
  and send pull requests.

## 2026-10-10 — 3.5.1

### Added

- **The score plays with a cursor.** Listen marks the notes sounding and moves a cursor along the
  staves, scrolling to each new line; clicking a note plays from it (during playback it jumps there),
  the slider beside Listen moves through the score with its time shown, and Pause keeps the place.
- **Edit beside Listen** opens the score in the note editor (piano roll, tracks, chords): in the
  create form the form's score, on a song its score, sent to the form first.

### Fixed

- **Statistics name the model set in full.** A set put together by hand is reported by its parts, and a day
  on several sets reports each with its number of songs; a failed song reports its reason, with paths, names,
  links and quoted text cut out on this computer before it leaves.
- An agent's Play no longer takes over the player while you listen: a song you are playing is neither
  switched nor paused, and the agent is told you are listening.
- Quitting while the service is slow to answer stops the songs being made as asked, instead of letting
  them start again at the next launch.
- A like is a heart everywhere: the song list and its Liked filter showed a thumbs-up while the
  player and the side panel showed a heart.
- On the start screen the statistics checkbox, its label and What is sent stand on one line in one
  colour; the link sat lower than the label and in another colour.
- The notes of 3.4.0 and 3.5.0 in News are laid out like the earlier ones: a summary line, then each
  change as a point with its name in bold.

## 2026-10-08 — 3.5.0

### Added

- **Anonymous statistics and news from the hub.** The start screen and Settings - Anonymous statistics have
  a checkbox, on by default, with which the studio sends once a day how many songs were made, failed or
  were cancelled, the model set used, its version, the OS and the class of the graphics card - never lyrics,
  prompts, audio or file names; What is sent shows the report, and DO_NOT_TRACK=1 or STUDIO_TELEMETRY=0
  turns it off entirely. News from the author arrive without an update, on top of the bundled ones.
- **AB2 solver** under Advanced (Riff's idea): one network evaluation a step instead of two, so the
  sound stage takes about half the time at the same steps; in our comparison it sounded the same
  as midpoint, which stays the default. Agents set `solver`.
- **A song from a seed** (Mothersuperior's hum-to-song, its first part): with "Continue the song from
  this score" the score is only an opening - hummed and transcribed, played on the keyboard or
  written - and the model writes the rest of the song on from it in its key and meter, the opening
  coming back as a hook; silent bars at its end are dropped. Agents set `abc_continue`.
- **Chord bed** beside Compose the score (gary4juce's idea): a score of chords over rests written at
  once in the tempo, key and meter you set, one section per lyrics tag, verses, choruses and a bridge
  each on a common progression of their own; the model writes the melody and the arrangement over
  it and the planning step is skipped. Agents use `score_chord_bed`.
- **Chords and sections** under Advanced, for the score the model writes (Yeufonic's idea): chord
  variety lowers the chords heard among the recent changes so the song stops looping one
  progression, a section can be kept from opening the way the one before did, chords outside
  the key can be favoured, and the score can be held to the lyrics' sections in their order.
  Off by default; agents set it with `harmony` on song_create and score_compose.
- **Extend a song.** Re-render takes an extension of 15 seconds to 2 minutes: the track keeps
  its own semantic tokens to the last frame and the model composes on from there.
- **Words follow the score** (HOT-Step's lyric schedule): with a supplied score each section's
  words stay out of the composer's sight until the score reaches them, so covers and long songs
  keep the voice with the band. On by default; a switch under Advanced.
- **Realaudio decoder: Auto, On, Off.** Auto decodes with the YuE2 checkpoint alone, as its
  authors, audio.cpp and ComfyUI render it, and merges Mothersuperior's decoder adapter only
  under a LoRA trained in the studio, which was trained over it. On and Off force it.
- **Hugging Face mirror** in Settings - Network (hf-mirror.com) for downloads where
  huggingface.co is slow or blocked, after wangsoft's fork.
- **Score as PDF.** The score view saves the notation as an A4 PDF, each system whole.
- **The model set fits the computer's memory, not only the card's.** On integrated graphics or the
  processor the weights live in RAM, so a laptop is now offered the set its memory holds, and every
  set that needs more memory than the computer has says so on the start screen instead of stalling
  half loaded. The studio no longer recommends the unquantised BF16 set: Q8_0 is near lossless at
  half the memory, and the BF16 set stays in the list.
- **Match sections to the score** for a cover (after HOT-Step's Cover Studio): the source recording is
  heard by the karaoke recogniser and each lyric block is tagged with the score section it is sung in.
  Words never change; a chorus written once is copied into later chorus sections, sections without
  voice get an empty tag, blocks not heard clearly keep their place and are listed. The proposal is
  shown before and after and applied only on Apply. Also an MCP tool, `score_match_sections`.
- **Voice an octave down or up**: the score view moves only the vocal line by an octave, the band,
  chords and key stay. The written register decides who sings, so an octave down brings in a man; and
  a vocal line whose middle leaves C4–A#5, where the model writes the voice itself, is flagged.
- **Russian stress**: a stress mark (U+0301, Alt+0769) after a vowel puts the sung stress on it; the
  lyrics hint says so.
- **Engine progress on the card**: the stage, its step counter and the time left.
- **Video export settings**: frame size from 1080p to 240p and AAC from 128 to 320 kbps.
- Songs up to 10 minutes. The window keeps its size, place and maximised state; the player its
  repeat and shuffle. Quitting while a song is made asks first and stops it; a song the studio
  was closed on starts again. From [pull request #51](https://github.com/timoncool/YuE2-Studio/pull/51) by
  stalexxx, which also runs the service on macOS with Metal.
- **Instrumental from a score.** A button in the score view moves every Vocal note to the
  instrument part with its pitch and length, as m-a-p's yue2-instrumental skill does, and keeps
  the chords; the instrument keeps what it played where the voice was silent.
- **A note on every song, and its parameters** sent to the form, shown as JSON and saved to a
  file, as in ACE-Step Studio.
- **Parakeet Ultra int8** for karaoke: Moondream's fine-tune of Parakeet, quantized, a recogniser
  of its own beside v3, which stays as it was.
- Catalog: raspy rock-soul, quiet storm R&B and dark Sufi fusion LoRAs by becausereasons.
- The particle slider LoRAs of ntc-ai at their v2 release.

### Fixed

- Long songs no longer fail now and then at the sound stage with a CUDA illegal memory access: the
  engine's attention keys are padded to the flash attention kernels' tile (the sound is unchanged,
  and that stage got faster).
- A cover's melody score no longer shrinks to a quarter of its size in the score view and its PDF:
  the voice's multi-bar rests are drawn bar by bar.
- A score the model wrote as garbage (no key, no meter, colons in the notes; LoRA strengths far past
  their limits do this) stops the song in seconds with the reason, instead of minutes of singing
  from it.
- A LoRA trained in the studio gets the style phrase it was trained on ("T, in the style of T.").
- Audio to MIDI no longer needs CUDA 13: it runs on CUDA where the engine does and on the
  processor elsewhere (Pascal, AMD, Intel); the new package is fetched once.
- The MIDI editor kept notes in place after an unknown meta event (files from Reaper); a file of
  instrument parts no longer turns one into the voice; Save MIDI of the score wrote a broken file.
- The exported video's visualizer moves as in the player; its background no longer freezes on
  zoom and pan.
- Models from a folder: the window says what was taken, copied and still missing, and the start
  screen shows why the engine did not start.
- Updating a LoRA from the catalogue left its old weights beside the new ones, and the engine
  refused the pair.
- Linux groundwork from SkySlider's fork: the graphics card is named on Linux, child processes
  end with the studio, and setup no longer claims a download that is not happening.

### Changed

- **A song is kept as the model made it.** The engine hands over its float output and the
  studio encodes it once, changing nothing on the way: lossless 24-bit FLAC by default, written
  by libFLAC 1.5.0, the reference encoder; MP3 by LAME when chosen. Generation no longer
  normalises the peak: Normalise is a stage under Process, after mastering.
- **Tags in every kept format** (lofty): title, artist, genre, tempo, lyrics and cover go into
  a FLAC's Vorbis comments and picture block as into an MP3's ID3v2.4.
- **Engine: yue2.cpp of 8 October.** SheetSage2 reads MERT-v2 from a file of its own (F32 or
  Q8_0); the new transcriber is downloaded once in Settings - Models, and the studio runs without
  it until then. Covers transcribe exactly as before.
- **Trainer: HOT-Step of 7 October**, about 14% faster per step with identical weights.

## 2026-10-01 — 3.4.0

### Added

- **Song and render controls.** Voice and tempo fields; section, line/stanza and case operations; Keep/Words lyric preservation and exact checkpoint tokens. Batch score-plan selection and repeated-section chord mirroring, MIDI grid/octave controls, −24 to +24 semitone transposition, native HT-Demucs vocals-only MP3/32-bit WAV output, and individual LoRA switches with −10 to +10 weights.

- **Structured song writing.** Compose the style from musical fields and lyrics from editable sections, or edit their plain text. The writer accepts a language, a target of 8–32 lines and additional instructions.

- Editable chord and section lanes above the MIDI piano roll; chord timing and section markers survive saving and reopening.

- **The MIDI editor.** A piano roll with tracks, instruments and drums (signal, MIT, played
  through the A320U SoundFont) opens in three places: in Studio tools on a new song, played
  in from a MIDI keyboard or the computer's keys, recorded or drawn; on a track's MIDI, kept
  on the track in place of the transcription; and on the create form's score, read in as MIDI
  and put back into the form by Apply. A new song is saved to the library as a track, its
  audio rendered through the same SoundFont and its MIDI kept beside it, and To cover opens
  the cover form on it with its MIDI read into the score.
- **A MIDI file becomes the score.** The tracks are listed with the voice and the instrument
  chosen, chords read from a Chords track or guessed, the file's karaoke words offered for
  the lyrics; a tune without sections has the lyrics laid along its phrases when the song is
  made.

### Changed

- **Training on the card with HOT-Step's recipe of 29.09:** Fast 100 x 4, Balanced 200 x 4,
  Thorough 300 x 8, the decoder on 60-second pieces, LoKr 128/4/256. Training is offered only
  where the engine runs its CUDA 13 build (driver 580 or newer); a trainer whose CUDA does not
  load stops and names the driver it needs instead of training on the processor.
- **The decoder companion** (Mothersuperior's nar_lora_joint_v9) is part of every model set:
  the engine merges it under every render and the trainer keeps it frozen under every LoRA.
  It leaves the LoRA catalogue, and a copy already in a library keeps working.

## 2026-09-30 — 3.3.0

### Added

- **A cover for every track.** A track without a cover of its own gets one chosen in
  Settings - Cover art: a free (CC0) photograph from Wikimedia Commons that fits the genres,
  moods and instruments of its style, found without a key; a pattern in one of 21 DiceBear
  styles (CC0), waves by default; or a cover generated through OpenRouter for every new track,
  the prompt templates shown in that mode. The picture is chosen by the track's seed, so it
  stays the same after a restart, and a stem wears its song's.
- **Save the cover into the track**, on by default: the photograph or pattern is stored with
  the track and written into the MP3's tags, tracks made before included, so a player shows
  it after the download; off, it is only shown in the studio. Changing the look draws the
  placeholders again, and a cover of the track's own is never touched.
- **The cover window** offers the same choices for one track: Commons photographs by search,
  starting from the scenes its style calls up, the track's pattern in any style with Another
  variant, generation through OpenRouter, or a file of one's own; a chosen photograph keeps a
  link to its page.
- **The video editor's background and centre picture** are chosen in the same window, the
  background also from Commons clips free of copyright; the Random background is a
  photograph for the track's style.
- **Activity**, the last item of the sidebar, after News: a log of every change an agent
  makes through the MCP server - a generation started, a song edited or deleted, a playlist,
  stems, karaoke, a dataset and its preparation, training, a LoRA, a model downloaded or
  removed, a setting - and of every message the studio shows, kept by the service (the latest
  500) and read by every window in its own language, with how long ago and the exact moment.
  (#34)
- **Sort** beside Filters on the Create page and beside the library's tabs: newest or oldest
  first, by title, by length, and recently liked in Liked Songs; each list keeps its own, and
  songs being made stay on top. (#34)
- **The Create list shows the playlist the songs go into**, the way a workspace does: with a
  playlist chosen in "Into playlist" the list beside the form is that playlist and its songs
  being made; "Nowhere" is the whole library. (#34)
- Song rows say when a song was made, how long ago with the exact moment on hover, and the
  details give the date with the time. (#34)

### Changed

- The hand-written pattern generator is replaced by DiceBear 11, drawing the same picture in
  the window and in the service, which writes it into the track as a PNG.
- The Pexels browser, which needed an API key, and the random photograph from picsum.photos,
  which answers Russia with 403, are gone.
- "Draw a cover for every new track" is now the Generation mode of Settings - Cover art.
- **A like is kept with the song** in the library instead of one window's storage: every
  window and the agent see the same likes (the agent without an open window), they survive a
  profile change, and Liked Songs start from the latest. Likes an earlier version kept in the
  window move into the library once. (#34)
- **A stem is shown under the song it was separated from**, behind "Stems · N" with its
  parts' icons, on the Create page and in the library: the song count no longer counts stems,
  a list plays its songs and a stem plays alone. Covers, re-renders and processed songs stay
  songs of their own. (#34)
- Separating a song again asks first, naming the stems it replaces; separating a stem is
  disabled with the reason, and the service refuses it to an agent too. (#34)
- The playlist page reads the shared library, so a deletion, an edit or a song made anywhere
  shows at once, and deleting a playlist asks in the studio's own dialog.
- Tools that write over stored content (song, playlist, dataset and LoRA edits, a dataset
  prepared again, stems, karaoke, MIDI, covers, the OpenRouter key) are marked destructive,
  so the agent's client asks before them. (#34)

### Fixed

- A playlist created, changed or deleted in one window shows in the others at once.
- An agent's song edit that leaves the metadata out keeps what the studio stores there - the
  like, processed versions, karaoke, the cover - instead of wiping it.
- An agent's command goes to the window the person turned to, not the one opened last. (#34)
- Every icon button of the player, the song card and the library rows has a name for screen
  readers, the same words as its tooltip. (#34)
- While the library is being read, the list says so instead of "no songs match the filters".
- Stem names are shown in the window's language.

## 2026-09-30 — 3.2.0

### Added

- **One page for everything the studio downloads and runs.** Settings - Models lists, besides
  the engine sets, the assistant, stems and karaoke, the training pack, the style-by-ear pack and
  Audio to MIDI with its sizes, each fetched, cancelled and removed there as where it is used. The
  optional parts are closed rows marked optional, and the ready-made sets say that one is enough.
- **What runs where**, on that page and in the README: which part of the studio uses an NVIDIA
  card, an AMD or Intel card, or the processor. The AMD and Intel paths are experimental.
- **AMD and Intel cards.** The writing assistant runs on llama.cpp's Vulkan build, and karaoke's
  Parakeet and the tempo model run on the card through DirectML. Stems separate on the processor,
  and training, which needs an NVIDIA card with CUDA, is no longer offered where it cannot run.
  (#25)
- **A new playlist from the Create form**: "+ New playlist…" in the playlist choice, which is
  shown even before there is any playlist.
- **The maximum duration is kept** between sessions. (#27)
- **"Take as they are" on the train step** too, so songs whose lyrics layout or style no
  assistant wrote can be trained without one.

### Changed

- **"Without stopping" starts by a slide**: pull its knob to the end to switch it on; once on,
  the same place is a bright button that switches it off. A stray click no longer starts it; the
  keyboard does with the right arrow, Enter or Space.
- **The library stays still when a song arrives**: the generation's card becomes the song in its
  own row, songs being made stay on top, and the row keeps its height.
- **Progress comes from the engine** as it works, pushed to the window, and a song is streamed
  with byte ranges, so it starts and seeks at once.

### Fixed

- **Play on a song that has just finished** while other songs are still being made. (#28)
- **The trainer on any processor**: the training pack carries every processor build of ggml
  beside CUDA, so the trainer and the captioner start without AVX2 or an NVIDIA card instead of
  "no backend available". An installed studio downloads the new trainer once and no longer calls
  an older one with options it does not know ("unknown option --loudness-lufs"). (#29, #30)
- **Style by ear without the training pack**: the captioner carries its own libraries, so
  describing a song by ear works on a machine that never downloaded the trainer - an AMD or Intel
  one included - on the processor there.
- **Tags and lyric files in a legacy code page** - Chinese GBK, Windows-1251 and others - are
  read as Windows reads them instead of as mojibake. (#26)
- **Settings and panels on Windows 7 and 8.1** (WebView2 before 111) are no longer transparent.
  (#26)
- **The style assistant starts from the style you wrote** and keeps its instruments and
  constraints. (#33)
- **The assistant cannot loop inside a title or a style**: short fields have a length limit, so
  a local model no longer runs to its token limit. (#32)
- Separation, karaoke timing and the tempo on an AMD card no longer try CUDA. (#25)

## 2026-09-29 — 3.1.0

### Added

- **Training the way the base model was trained.** The LoRA recipe is now HOT-Step's
  base-matched one, its default since 27 September after listening tests on a full album: AdamW
  with the YuE2 report's settings, several songs per step, the whole song through the sound half,
  no KL stop and no lyric timing, so no vocal separation either. Three sizes - Fast (50 steps of
  4 songs), Balanced (100 of 4, the default) and Thorough (200 of 8). The previous recipe stays as
  "As before: stop by KL", and a run started in 3.0 trains further the way it started. The
  training guide says the same in all five languages.
- **LoRA for ComfyUI.** A trained LoRA is saved as one file for ComfyUI's native YuE2 - both
  halves in one, every module a plain LoRA, so the stock loader and the YuE2 LoRA node take it
  whole. On the LoRA page and as `lora_export_comfyui` for agents.
- **The studio from another computer** (Settings - Appearance - Access from the network, off by
  default). The service listens on the network and hands a browser the studio itself; the access
  key is shown in the settings and asked once. A tunnel or proxy on the same computer needs the
  key too. (#22)
- **The card to compute on.** With two or more NVIDIA cards, Settings - Engine picks the one the
  engine, the trainer and the assistant run on. (#19)
- **Stop after this track**, a fourth position of the repeat button. (#17)
- **Player buttons in the sidebar** can be hidden: Winamp, equalizer, visualiser. (#19)
- **Without stopping and bigger queues.** The Create form takes more than ten songs at once, and
  "Without stopping" keeps making songs from the form as it was when turned on. New songs can go
  straight into a playlist.
- **Listen to the score** and download it as MIDI, played on the studio's own voices.
- **Stems of any library track**, imported ones included, from the song's panel.
- **A cover's style by ear**: "Describe by ear" hears the source track with MOSS-Music and writes
  the style from it.
- **A key for your own assistant server** (Settings - Assistant). (#24)
- **Seven more LoRA in the catalogue**: militant reggae, chanson, qawwali, Bulgarian voices, folk
  troubadour, canzone italiana and melodic death metal, each with its trigger.
- **A switch for the stock photo** of a track without a cover (Settings - Cover art), on by
  default as before; off, the track shows its drawn pattern and nothing is fetched. (#16)
- AIFF and Apple Lossless (ALAC) files are read wherever audio is taken.

### Fixed

- **The library keeps up**: stems, processed versions, a song an agent made and a song
  deleted in another window show up at once, without reopening the page.
- **Cancel all stops everything**: the song still on its way to the engine too, and "Without
  stopping" switches off instead of starting the next one.
- Stem separation starts on Auto: the card when its runtime is installed, the processor
  otherwise, instead of showing the card chosen and quietly running on the processor.
- A playlist names each song's artist as the player does.
- **Preparation without an assistant** no longer fails every song: it says an assistant writes
  the lyrics layout and the style, with "Set up the assistant" and "Take as they are". (#23)
- **The writing wand** explains why it opens the assistant settings: music models do not write
  lyrics, and the built-in assistant is one button away. (#18)
- **"yue-server returned 404: job not found"** now says why the engine restarted - out of video
  memory, a CUDA error - instead of the bare code.
- **The assistant on GTX 900 and 10-series cards and older drivers**: llama.cpp's CUDA 12 build
  where CUDA 13 does not run. (#19)
- **WebView2 that will not install** stops the installer with a plain message and Microsoft's
  standalone installer link.
- **A slow training run says why**: it shows what it computes on, and warns when that is the
  processor or when the card's memory is full.
- The training card could fail while a run was going; playlist durations showed NaN; a suggested
  cloud model never filled in; a song title and creator answered clicks with an error.
- An assistant answer no longer carries the model's reasoning into a style or lyrics.
- Engine calls ride out a dropped local connection instead of failing the song.
- MOSS-Music describes the whole track, not its intro.
- The licence text matches YuE2's: individual creators may sell the songs they make. (#21)

### Updated

- llama.cpp b11236, the yue2.cpp engine with upstream's ggml, the HOT-Step trainer at 3e7a0778.
- Tauri 2.12, React 19.3, Vite 8, Tailwind 4, TypeScript 7, vitest 5, lucide 1; Rust crates on
  their current majors (reqwest 0.13, symphonia 0.6, rusqlite 0.40, sysinfo 0.39, tower-http 0.7,
  zip 8, ort 2.0.0-rc.13).

## 2026-09-26 — 3.0.0

### Added

- **An equalizer.** Ten bands on Winamp's frequencies, -12 to +12 dB, and a preamp, with the
  curve the filters really play drawn above the sliders. The band gains are solved as Spotifast
  does, so neighbouring bands no longer pile up and a preset sounds as its sliders show. Winamp's
  eighteen presets, presets for situations (Bass Booster, Vocal Booster, Small Speakers, Night
  Listening...), the user's own, and Winamp's .EQF files in and out. Balance and mono work with
  the equalizer off too.
- **A visualiser.** MilkDrop through Butterchurn with several hundred presets, or a spectrum
  analyser in ten looks from Winamp bars to a radial one. It floats over the studio and is sized
  by its corner, goes fullscreen, or moves into a window of its own that hears the studio live.
  Next and previous, hold a preset, random or in order, as MilkDrop's keys N, P, L, R, T and F.
- **A Winamp mode.** The whole window becomes a classic Winamp 2 player: main window, equalizer,
  playlist and MilkDrop, skinned. Its windows move apart and dock as Winamp's did, the playlist
  and MilkDrop resize, and a click between them goes to whatever lies below. Winamp's own base
  skin comes with the studio, and ten more (the Classified trio and Webamp's own favourites);
  every skin is drawn sharp at any scale, resampled once to the screen's pixels. The Winamp Skin
  Museum is one button away, and a .wsz is added with a click or dropped on the player. Scale
  from 100 to 300 %, always on top, random skin, and a
  "don't ask" that starts it at once from the player bar or the sidebar. The song, its place,
  the volume and the equalizer go over to Winamp and come back to the studio; Ctrl+M switches.
- **All of it for agents.** equalizer_*, visualizer_*, winamp_* tools; library_songs_list takes
  since/until (today, yesterday, a date), library_liked and library_song_like give the user's
  best, player_play plays a list of songs as the queue, ui_press_key takes shortcuts, and
  ui_screenshot now shows MilkDrop.
- **Save as, and a Files panel.** Songs, stems, MIDI, lyric sheets, scores, requests and videos
  are saved where the user says, in Windows' own Save dialog, which starts in the folder chosen
  last - before, the browser dropped them in Downloads without a word. Each save shows in a Files
  panel, from Dub Studio: a chip in the sidebar, or a panel dragged anywhere, with its progress
  while it is written and "Show in folder" once it is.
- **A proxy for the whole studio** (Settings - Providers - Proxy): as Windows is set, the
  user's own, or none. HTTP, HTTPS, SOCKS5 and SOCKS4, with a login, written in any usual form -
  `host:port`, `host:port:login:password`, `login:password@host:port` or
  `socks5://login:password@host:port`; SOCKS5 resolves site names on the proxy. Model downloads,
  Hugging Face, OpenRouter, lyrics lookups and updates go through it and take a change at once;
  the window's own image and video search takes it at the next start. "Check" tries Hugging Face
  and OpenRouter through the proxy on the form before it is saved and says why one fails.

### Fixed

- **A news item without tags no longer blanks the window**, and **a Hugging Face error on the
  LoRA page stays in its own tab** and clears on the next attempt instead of hanging over the
  page until a restart. The repository pins the MSVC Rust toolchain, so a machine whose rustup
  defaults to GNU builds too, and the changelog script builds from a source archive with no git
  history. Thanks to @Astemiir for all four.
- **Checked in four review rounds.** Leaving Winamp always gives the window its frame and size
  back, also after a reload; floating panels keep their place through a small window; training a
  run further no longer races an install; an unreadable saved proxy is said in Settings; a failed
  save leaves no half file; the local assistant's model list says why it is empty.
- **The writing wands are always there.** With no assistant set up they were hidden, and nothing
  said the studio could write a style or lyrics at all; now they open the assistant's settings.
- **The engine is found behind a proxy.** A proxy set in HTTP_PROXY or ALL_PROXY took the
  studio's requests to its own engine on 127.0.0.1 as well, and the window waited on "Loading the
  models into memory" for good. The studio's own traffic, and the local network's, now always goes
  straight.
- **The Library page scrolls.** Everything below the first screen of it was cut off.
- **Covers keep the song's key and chords.** SheetSage2 spells keys and chords its own way
  (A#:minor, Db:maj in the key of C# minor), and the ABC score YuE2 is given took those names
  as written, so a cover could come out in the wrong key or with the wrong harmony. The score
  is now written as ComfyUI writes it since its fix of the same thing: the key named by its
  usual tonic and each chord spelled for the key it sits in. Checked against ComfyUI on every
  key and chord SheetSage2 can decode.
- **The writing assistant stops.** With Ollama the magic wand could not be stopped: the
  studio named no length, Ollama generates without end when none is named, and a small model
  that never closed the style string listed words until the app was restarted. Stop also left
  the model writing, because the service went on reading an answer nobody waited for. A local
  server is now told how long each answer may be, a run that reaches it ends with a message
  instead of a wait, and Stop closes the connection, which is what makes the model stop.
- **A local server's address saves as soon as it is typed.** The window asked every half-typed
  address for its models, one request per keystroke, each waiting out its timeout, and the save
  queued behind them for seconds: the wand could say no assistant was set up. The models are
  asked for once the address stops changing.
- **A local server's context is checked before the assistant writes.** The writing
  instructions take about 7,000 tokens, and LM Studio loads a model with 8,192 by default,
  Ollama with less: LM Studio cut the answer in seconds, and Ollama silently dropped the start
  of the instructions, so the model wrote with none and ran on. The studio now reads the
  context LM Studio or Ollama runs the model with and, when it is too short, says so at once
  with where to raise it; an answer cut short says whether the context or the length ran out.
- **Cyrillic letters in the assistant's answer** no longer turn into `�`: a letter split
  between two pieces of the stream was decoded piece by piece.
- **A song added to a dataset brings its lyrics** from its own tags (ID3 USLT, Vorbis
  LYRICS) when no text file lies beside it.

## 2026-09-26 — 2.1.2

### Fixed

- **Songs and LoRA an agent makes appear in the window at once.** A song an agent started
  over MCP only showed after a reload, and so did a LoRA it installed: the service now tells
  the window when an agent changes something, and the window reads its songs, jobs, LoRA and
  settings again. Songs the window sends itself are told apart by a mark on the request.
- **Deleting a song removes its files.** The song left the library but its audio, stems and
  cover stayed on disk: the paths were compared as written, and one side was written with
  `\\?\`.
- **Titles for songs without one.** A prose description is named after what it describes,
  and a LoRA's trigger word is never the title.
- **Song counts** take the form each language asks for: 2 песни, 13 песен, 21 песня.
- **A model download** counts only what comes down, not the files of the set already on disk.

## 2026-09-25 — 2.1.1

### Fixed

- **Create video everywhere.** The song menu of the Library page, of the song details and of
  the player had no Create video (nor Re-render, Reuse prompt or Delete in some of them): each
  place built its own menu. There is one song menu now, the same wherever it opens, and Create
  video is also a button on every track row and in the song details.
- **A menu near the bottom of a panel** opens upward, or the panel scrolls it into view,
  instead of hiding its last items under the edge.

## 2026-09-25 — 2.1.0

### Added

- **Train further.** A run that is not there yet goes on from its latest checkpoint: set
  the steps to reach and press **Train further** on the run. The same recipe and songs, the
  optimizer as it was; the loss chart and the checkpoints continue instead of starting over.
  Stops at that step. MCP: `training_continue`; `training_status` shows each run's
  `resume_step`.
- **Section tags for your own lyrics.** The tag button beside the lyrics lays them out in
  [Verse 1], [Chorus], [Bridge]... without changing a word: the assistant only says where
  each section starts, and the lines go under the tags as written. Tags already there are
  replaced. MCP: `assistant_sections`.
- **The song details show the sampling** of each stage when it was changed from the
  model's own.

### Fixed

- **Renaming a track.** The pencil in the song details and the title in the library did
  nothing for most tracks: songs of the local library carried no owner, so the studio took
  them for someone else's. Every track can be renamed from both places now, and the library
  row shows a pencil on hover.
- **Models kept in several folders.** **Use models I already have** looked only at the top
  of the folder you pick; it now searches its subfolders too (hidden ones aside), off the
  window's thread.
- **Wider side panels.** The create panel and the song details stretch up to 1200 px on a
  wide screen, never past 40% of the window; a double click on the edge puts the default
  width back, and the arrow keys move the focused edge.
- **Max tokens above 9000 did nothing.** The engine caps the audio codes at the duration
  times 25, so a longer budget never reached it and a long song stopped where the duration
  ended. The form now says how long the stage is for the duration set, and warns when max
  tokens asks for more. Songs per request and variations say what each of them does.

## 2026-09-25 — 2.0.0

### Added

- **Any track to MIDI.** A song, a stem or a processed take becomes multi-instrument MIDI -
  34 instrument groups and drums, each on its own channel - with MuScriptor (Kyutai & Mirelo)
  on the GPU through HOT-Step's native port. It is on the tools page and in every track's
  menu (**To MIDI**); a piano roll fills in while it listens, the MIDI plays against the
  original with a crossfade and per-instrument mute and solo, and the .mid is kept beside the
  track and saved from there. Nothing is installed up front: the transcriber (126 MB) and the
  chosen model - small 0.4 GB, medium 1.2 GB, large 5.5 GB - download the first time, or
  ahead from the tools page. The weights come from an open mirror of the official files, so
  no Hugging Face sign-in is needed; they are CC BY-NC 4.0, for non-commercial use. MCP:
  `midi_transcribe`, `midi_get`, `midi_status`, `midi_install`, `midi_remove`,
  `midi_delete`, `midi_cancel`, and `studio_wait until: midi`.
- **Tracks made by tools are tracks of the library.** Stems, a kept processing, a re-render and a cover of a library song
  are new tracks linked to the one they were made from: the list says **Made from «...»**
  with the tool, the click opens the original, and the track keeps the tool's settings.
  Splitting a song again replaces its stems instead of adding more.
- **An MCP server in the studio.** `http://127.0.0.1:8791/mcp` gives an agent 160 tools: every
  route of the studio's API, called inside the process, and the window itself - a
  screenshot, its controls, the player and the video editor - through a bridge the page
  answers. Files are passed by their path; the model's writing rules and official
  examples are tools, resources and prompts, so a connected agent writes instead of the
  studio's small assistant. `docs/mcp-skill.md` is the
  skill an agent reads.
- **The agent as the studio's assistant.** Pick **Agent (MCP)** as the writing assistant and
  the write buttons and a dataset preparation ask the connected agent what they would ask
  the local model, with the same instructions and answer schema. Settings has an **Agent
  (MCP)** page: whether an agent and the window are connected, the address and the lines to
  paste into Claude Code or any other client.
- **MCP 2026-07-28.** The server speaks the stateless revision (`server/discover`, per-request
  `_meta`, `Mcp-Method`/`Mcp-Name` headers checked against the body, cacheable lists,
  structured results) and the handshake revisions for older clients, and answers only this
  computer's agents and its own window. An agent reads and fills the create page's form,
  sees every control of the window with its label and the song it belongs to, shows the user
  a message and reads the window's console. `llms.txt` and the README tell an agent given
  the repository how to install, connect and start.
- **A dataset in one drop.** The training page is a three-step wizard: drop a folder of
  songs, check them, train. Albums with a cue sheet are cut into songs; titles and artists
  come from the tags, the file name and the folders.
- **Lyrics from the databases players use.** LRCLIB, then QQ Music, then Kugou, matched by
  title, artist and length, kept word for word. Only a song none of them knows has its
  vocals separated and is heard by Whisper, which is told the language the found lyrics are
  in and has its usual hallucinations (subtitle credits, captions of sounds, 674 known
  phrases in 11 languages) filtered out.
- **Sections without touching the words.** For a published sheet the assistant only says
  where each section starts; the studio puts the sheet's own lines under the tags, so no
  line can be lost or merged. Lines sung more than once are marked so the chorus stands out.
- **Every song shows where it is.** Lyrics and descriptions appear as each song is done,
  with the stage and its count on top. One model is on the card at a time, each loaded once
  for the whole batch.
- **Picks up after a restart.** Each song keeps its lyrics and style state in the dataset,
  and the job itself is kept on disk: after a crash or a restart the preparation carries on
  by itself and redoes nothing. A failed or unfinished song has a button that finishes just
  that song.
- **A trigger word from the start.** Every dataset gets a rare word made from its name
  (`nrmnkhffn` for "Нейромонах Феофан"); a word the user clears stays cleared.
- **README lists every model** the studio downloads — training, listening, lyrics, stems,
  assistant — with its direct link, size and the folder it goes in.
- **Stop by drift or by epochs.** The run stops when the composition half drifts too far
  from the base, or after a set number of passes over the songs.
- **Describing by ear on the card.** MOSS-Music listens to every song and the assistant
  writes its YuE2 style; the tempo is measured by Beat This! on the card, loaded once. The
  key is no longer measured: YuE2's style never states it and the score's key comes from
  SheetSage2.

### Fixed

- **Resampling to 16 kHz is band-limited.** Every reader of 16 kHz audio - Whisper, Parakeet,
  and now MIDI - got the audio through linear interpolation, which folds everything above
  8 kHz back into the band as noise: MuScriptor heard a clean vocal as distorted guitar and
  drums. The studio now filters before it decimates.
- `studio_wait` until idle waited for songs, the preparation and training only; it now waits
  for stems, MIDI, covers, karaoke and processing too, and refuses a `job_id` that names no
  job instead of saying "still running" forever.
- A LoRA passed to `song_create` without strengths ran at zero on every slot; it now starts
  where the create page starts it - its own strengths, else full on every slot it touches.
- A song's delete names the files it could not remove (a player holding one) instead of
  only logging them. MCP names the studio's own version.
- `video_set` and `create_form_set` refuse a field or a value the window does not have
  (`aspectRatio`, not `aspect_ratio`), instead of saying "Set" and changing nothing.
- A kept processing is named by its label; a render started by an agent can no longer leave
  the next manual export going to the studio's folder.
- A seed left to chance was drawn by the engine as a 64-bit number, more than the page's
  JavaScript numbers hold exactly, so a song made without one could not be made again; the
  studio now draws a 32-bit one.
- `writing_examples` no longer ranks official requests by words like "with" and "the".
- The assistant's JSON schema reached llama-server in a field it does not read, so local
  answers were never held to it; it now goes where llama-server reads it.
- The engine watcher no longer starts the music engine, and with it unloads the assistant,
  while a preparation or a training run holds the card.
- A song deleted during a preparation fails alone instead of stopping the job.
- A title that starts with a number keeps it ("99 Luftballons").

## 2026-09-24 — 1.1.2

### Fixed

- **Runs on every NVIDIA card from the GTX 900 series on.** A GTX 1660 Super stopped at the
  first song with "PTX was compiled with an unsupported toolchain"
  ([#2](https://github.com/timoncool/YuE2-Studio/issues/2)): the engine carried only PTX for
  Turing, which a driver older than the CUDA toolkit cannot compile. The studio now ships two
  CUDA builds of the engine with compiled code for every architecture, and picks the one the
  card and its driver run:
  - CUDA 13 for Turing and newer — GTX 16, RTX 20–50, Tesla T4, A100, RTX A-series, L4/L40,
    H100 — with driver 580 or newer;
  - CUDA 12 for Maxwell, Pascal and Volta — GTX 900/1000, Titan X/Xp/V, Tesla M40, P40, P100,
    V100 — and for any card on a driver from 525 to 579.

  The cuBLAS of that build is downloaded once, as before.
- **A 6 GB card has room for the song.** The engine reserved its cache for the model's full
  context whatever the song's length: 5.4 GB for a song under guidance, more than a 6 GB card
  holds beside the model. The cache is now sized to the song — about 1.5 GB for 130 seconds —
  and the audio comes out the same to the byte.
- **Cards before Ampere** (Maxwell, Pascal, Volta, Turing) get the engine's FP16 clamp on
  their own: their tensor cores accumulate in FP16, which can overflow into silence.

### Engine

- yue2.cpp e4f7a64: the cache sized per stage, and the CUDA backend chosen by the studio.

## 2026-09-24 — 1.1.1

### Fixed

- **The create page keeps what was typed in it.** Leaving it for the library, search or any
  other page reset it to the defaults: the style, the lyrics, the score and every setting
  were lost. The page now stays as it was left
  ([#1](https://github.com/timoncool/YuE2-Studio/issues/1)).
- **Songs play after the studio's folder moves.** The library kept each song's full path,
  so a drive that came back under another letter after a restart, or a portable folder
  copied elsewhere, left every song saying it was no longer available while the files
  sat in the media folder. Songs are now found by name in the studio's own media folder.
- **Errors say why.** Stem separation, karaoke and cover art showed only the first line
  of a failure ("load the separation model ..."), without its cause; the whole reason is
  shown now. When the graphics card cannot load the separation model, the message says
  to choose the processor instead.

### Added

- **Select everything in the LoRA catalogue** that is not downloaded yet, in one click,
  and download it as one set.

## 2026-09-24 — 1.1.0

### Added

- **LoRA.** A LoRA page with the installed files, a catalogue of ready ones (styles,
  artists, sound, sliders, with their authors credited) and a search on Hugging Face that
  downloads what you pick. In the create form each LoRA gets its own strength for the
  composition and for the sound, and its trigger word goes into the style for you. The
  engine merges LoRA and LoKr at load (yue2.cpp fork `adapters`, 7647831), honours the
  rsLoRA scale, and refuses DoRA and LoHa files by name instead of playing them wrong.
- **Training your own LoRA.** An optional tab on the LoRA page. 5–20 songs of one artist
  or style become a LoRA on your card with HOT-Step's trainer and its tuned recipe: LoKr
  64/4, Prodigy, a stop when the composition half drifts past a KL of 1.4, a checkpoint
  every 50 steps, and lyric timing from the MMS forced aligner, which now reads Cyrillic
  too. Every setting of the recipe is editable under Advanced, with the defaults one
  click away. The vocals of each song are separated first, so the aligner hears the voice.
  The assistant fills in a song's lyrics by ear, and each checkpoint goes into the LoRA
  library in one click. The trainer and its weights (about 8 GB) download only when you
  open training; it needs an RTX 30-series card or newer with 11 GB of VRAM.
- **Datasets travel between studios.** A dataset is a folder with `dataset.json` and its
  audio; import one from MiniMax Music3 Studio or show the folder to take it there.
- **Audio processing.** Noise reduction, the Spectral Lifter, a vocal naturaliser, your own
  VST3 plugins in a chain, and mastering to a reference track, in that order. Plugins are
  found in the system VST3 folders, each is set up in its own window, and they run in a
  host process of their own, so a plugin that crashes does not take the studio with it.
  Compare before and after while it plays; keep the result as a version of the track,
  next to the untouched original, or throw it away.

### Changed

- **MP3 is made by the studio.** The engine renders 32-bit float and the studio encodes
  the MP3 with LAME, so nothing is lost before the encoder.
- **Section tags keep the order they are pressed in**, and the LoRA list in the create form
  is no longer cut off by its card.

## 2026-09-24 — 1.0.4

### Fixed

- **The audio editor opens with the track.** It opened blank: the waveform library it
  runs on was left out of every build since 1.0.0, so the editor stopped on start. The
  library is back, and a test now checks that every file the editor loads is built in.

### Changed

- **Newer runtimes for the add-ons.** The assistant downloads llama.cpp b11146 (CUDA 13.4)
  instead of b9966, and karaoke and stem separation download ONNX Runtime 1.30.0
  instead of 1.24.2. Add-ons already installed keep working on the versions they have.

## 2026-09-23 — 1.0.3

### Fixed

- **Karaoke follows the song through repeated choruses.** A line used to jump to a later
  repeat of itself when the recogniser heard that one more clearly, and every line sung
  in between was squeezed into a second at the end or left hanging for half a minute.
  Lines are now placed together, in order, so each chorus keeps its own lines, a line
  nobody heard is filled in between its neighbours, and a chorus the model sang twice in
  a row shows its words as they are first sung.

### Changed

- **Covers say what they need.** The cover card now says that the words must fit the
  transcribed melody: the original lyrics, or new ones with the same syllables in every
  line and the stresses on the same notes.

## 2026-09-23 — 1.0.2

### Fixed

- **Updates install from inside the studio.** Pressing Install closed the studio and
  nothing changed: the installer was started inside the studio's own process group,
  which Windows ends together with the studio, so it died a moment after starting.
  The installer is now let go before the studio exits, and it is told the folder the
  studio lives in: started from the studio it used to miss the previous folder and put
  a second copy into the default one. Versions 1.0.0 and 1.0.1 still
  carry the old behaviour, so from them the update is downloaded once by hand; from
  1.0.2 on the studio updates itself.

## 2026-09-23 — 1.0.1

### Added

- **Listen to the recording you cover.** The cover card shows the chosen track with a
  waveform player: play, pause, click the waveform to seek. After transcription the
  studio stays in Cover mode, with the score right below.

### Changed

- **No Instrumental switch.** YuE2 is trained on songs with vocals and sings whatever it
  is given: with empty lyrics it makes words up. The switch promised something the model
  does not do, so it is gone.

### Fixed

- **Deleting a song frees its disk space.** Its audio, its six stems and its cover are
  removed with it; before, they stayed in the media folder.

## 2026-09-23 — 1.0.0

The first release of YuE2 Studio: the studio of MiniMax Music3 Studio, rebuilt around
YuE2 and [yue2.cpp](https://github.com/ServeurpersoCom/yue2.cpp) at commit `ea07706`.

### Added

- **Full songs from a style and lyrics** on YuE2-3B, up to six minutes, rendered by
  `yue-server` on the GPU. Progress follows the engine's own stages: score, audio codes,
  acoustic rendering, decoding.
- **The score as a first-class part of every song.** The ABC score comes back with each
  track, is engraved as sheet music, and can be edited and sung again. Three modes —
  melody with chords, melody only, no score — with a warning and a one-click fix when a
  melody-mode score still carries chord symbols.
- **Compose the score alone** — the planning stage without singing, in seconds.
- **Covers** — SheetSage2 transcribes an uploaded recording or a library track, melody
  only or with chords, straight into the score.
- **Exact replay** — every track keeps its request and audio codes: re-render it bit for
  bit, or with other steps, a new sound seed, several variations, another format.
- **Every engine setting** — both sampling presets in full, guidance, both seeds, songs
  per request and variations, peak normalisation, MP3 bitrate or 16/24/32-bit WAV, and the
  server's own launch options (song limit, KV cache size, VAE tiling, flash attention,
  FP16 clamping, keep-loaded).
- **Prompt files in the engine's format** — JSON or YAML, compatible with the yue2.cpp
  WebUI and `yue-synth --request`; a prompt that carries audio codes asks whether to render
  the same take or sing a new one.
- **The 110 examples** that ship with yue2.cpp, one click to load.
- **Model sets** from Serveurperso/YuE2-GGUF pinned to `64b030e`: Full native BF16,
  Quality Q8_0, Balanced Q6_K, Light Q5_K_M, each with the matching SheetSage2, or a
  custom mix role by role. The studio names the set that fits your card; every file is
  checked by SHA-256 and downloads resume.
- **A writing assistant** tuned to YuE2's style tags and lyric sections, local (Gemma via
  llama.cpp) or through OpenRouter; it can also edit the score on request.
- **CUDA, Vulkan and CPU backends** in one engine, loaded at run time. NVIDIA runs on CUDA
  (cuBLAS is fetched once, on NVIDIA only). AMD and Intel run on Vulkan, experimentally:
  the Vulkan path is verified on NVIDIA, but AMD Radeon integrated graphics gave
  unintelligible vocals and discrete AMD and Intel cards are untested. The FP16 clamp is on
  for Vulkan, which stops the engine crashing on the silence it otherwise rendered.
  Settings → Local engine chooses the device.
- **Interface in five languages** — English, Russian, Chinese, Japanese, Korean.
- **Windows installer with auto-update** and a portable archive.

### Kept from MiniMax Music3 Studio

Library, playlists, word-level karaoke (Parakeet or Whisper), six-stem separation with
HT-Demucs, cover art from prompt templates, MP3 tagging, the resource monitor.

### Removed

- Cloud music generation through OpenRouter: music is always YuE2 on your machine. Cover
  art, transcription and the assistant can still use OpenRouter.
- Everything specific to MiniMax Music3: its engine, model sets, RVQ encoder and prompting
  skill.
