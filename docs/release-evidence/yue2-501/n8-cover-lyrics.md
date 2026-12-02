# #604 / N8 — Validate long-cover vocal source and timestamp offsets

## Inputs

- Base and final tested code revision (worktree HEAD): `d582da8f040217ebd356fc35fedffb11f8e71b9d`. This evidence-only change is uncommitted; the landing SHA is assigned by the supervisor. The brief's source snapshot was `c40f8dfa777f9d63ecf7f302647b662ae28e15e7`; the named symbols were reconciled against HEAD. The brief identifies `744bcbb9` and `20a4a620` as prior implementation, not work to repeat.
- Existing fixtures in `crates/music-server/src/lib.rs`: two distinct temporary byte sentinels (`mix` and `isolated vocals`, not decodable recordings); a 61 s silent 8 kHz WAV; a 32 s 16 kHz WAV with a pause at 29.4–29.6 s and a loud marker for a word at 29.8–30.4 s; a 30 s WAV with a late pause. The fake callbacks return inline verbose speech JSON; they call neither a local recognizer nor OpenRouter.

## Reproduction

Run these isolated CPU-only tests:

```text
cargo test --locked --offline --jobs 6 -p music-server --lib cover_lyrics_use_the_library_vocal_stem_when_it_exists
cargo test --locked --offline --jobs 6 -p music-server --lib cloud_lyrics_
```

For the **unrun integrated fixture**, use two different 196 s, mono, 16 kHz PCM WAVs (3,136,000 frames each) in a temporary library: the track's full mix and its separately saved vocal stem. Use distinguishable signals, the same pause and crossing-word ranges as above, a fully silent middle chunk, and a late marker at 190 s. Save byte hashes and track metadata before the calls. Through a fake verbose speech response, return words with chunk-local starts derived from the decoded WAV, an empty `words` response for silence, and a late hit. Run once with the stem and once with it held out of the library to verify the fallback. Separately replay a duplicate boundary word in adjoining responses, return nonmatching words, and inject a provider 413. Log the selected source, provider/call site, chunk lengths and offsets, boundary word counts, HTTP response and visible wording, and compare hashes and unrelated track fields afterwards.

## Result

The source selector filter exited 0: `1 passed; 0 failed`. The cloud lyrics filter exited 0: `3 passed; 0 failed`. Both ran directly in the worker worktree. The Bash supervisor wrapper could not start (exit 256: `*** fatal error - CreateFileMapping S-1-5-21-585173881-2070368209-4144864046-1001.1, Win32 error 5.  Terminating.`).

| Case | Passing assertion or source finding | Expected integrated result |
| --- | --- | --- |
| Source | The selector test reads the mix without a stem, the exact vocal file and its distinct bytes with one present, and returns no source when neither exists. | The fake request's audio follows the selected file; recognition reports `source: vocals` or `source: mix` with the existing `text` and `provider` fields. |
| Clock and silence | The 61 s case checks 16 kHz mono output, no more than 960,044 WAV bytes per request, and chunk sizes 480,000 / 480,000 / 16,000 frames. Outputs at 1.5 s and 60.25 s are increasing, with no output for the silent middle response. The 32 s case checks that the split falls in the pause, accounts for all frames, and yields exactly one `whole` at 29.8 s; the 30 s case checks a single chunk at offset zero. | Seven bounded chunks with no shared audio frames; the boundary word appears once at 29.8 s and the late hit at 190 s. Non-overlapping input avoids a duplicated audio boundary but does not establish deduplication of overlapping provider output. The accumulator adds offsets and appends results without cross-response sorting or deduplication. |
| Empty words and no match | The 32 s fake supplies `{"text":"","words":[]}` for the chunk without the word. Source review: an entirely empty cloud result becomes `karaoke.no-timings` if no retry succeeds; the local no-words sentinel is `karaoke.no-words`. Karaoke alignment with no match returns HTTP 502 `karaoke.no-match`; unmatched score blocks are marked `unsure`, not a karaoke error. | Distinguish a silent chunk from a completely empty result and from recognizer output that fails to align; retain current route/status and in-app wording. |
| 413 and writes | Source review only: oversized decoded uploads return HTTP 413 with “the recording exceeds 256 MiB”; a provider 413 takes the recognizer's HTTP 502 error path with OpenRouter detail, not the upload's 413. Library audio is opened for reading on the cloud path; the handler only removes its own uploaded temp file and does not update the source song. The section-matching route returns a proposal. | Inject and distinguish both 413 paths without live traffic; verify the original track and audio hashes are unchanged. |

The fake callback exercises the cloud chunking seam, not the outbound HTTP call. Dispatch review shows that local Parakeet/Whisper use `parakeet_words`/`crisper_words`; only the OpenRouter branch uses `karaoke_words_from_openrouter`. No provider was observed live and no response field or in-app copy was changed.

## Open checks

- **Music-server / ASR owner:** Run the integrated 196 s replay with two real WAV fixtures, unrelated-track write checks, duplicate boundary response, all-empty and no-match cases, and mocked provider 413 plus upload 413. Capture redacted request traces and assertion counts. If the provider repeats a boundary word or supplies out-of-order starts, route any sort/deduplication or other working-code change as a separate bounded brief; this worker does not implement D2 again.
- **Local offline manual gate:** With an existing installed recognizer, independently capture the local call, source selection and visible statuses for the long cover with and without the stem. No models, GUI, or real engines were run here.
- **Authorized cloud manual gate:** Separately audit OpenRouter only once approved. Capture redacted speech call counts, size/duration limits, timestamps, upstream error and in-app wording; exclude keys and audio payloads. No paid or remote action was taken.
