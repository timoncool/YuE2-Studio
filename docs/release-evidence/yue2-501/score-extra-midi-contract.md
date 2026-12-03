# YuE2 #614: score editor keeps the complete MIDI

Subject: tracks beyond Vocal, Ins and Chords (strings, drums, anything else) survive Apply, reopening the editor, a window restart and Undo. The engine still reads only the ABC projection (Vocal, Ins, chords, sections).

Base: `d02b38c3` (`next-5-0-1`). Branch: `yue2-614-full-midi`. Final SHA: the head of that branch.

## Inputs

- Existing control fixture: `editor_reports_other_pitched_tracks_without_using_them` (`crates/music-server/src/score/import/tests.rs`). A Strings track inserted after Vocal/Ins/Chords is reported in `unused_tracks` and the produced ABC is byte-identical to the three-track score. This is the three-track legacy control: the projection does not change.
- Data owners:
  - Create form: one IndexedDB record, key `create`, `{draftId, revision, abc, midi}`; `midi` is the full SMF `ArrayBuffer` or `null`. Replaced whole in one `readwrite` transaction, only over the revision the writer last saw (`app/services/scoreEditorDraft.ts`).
  - Library song: its own `.mid` plus the JSON sidecar, published as one snapshot (`song_midi::publish_own_midi`); the sidecar carries `revision` (a UUID); `GET /v1/library/songs/{id}/midi/file` returns it as a strong `ETag`; `PUT` honors `If-Match` / `If-None-Match: *`, `DELETE` honors `If-Match`; a refused condition is 412 and leaves bytes and sidecar as they were. A sidecar from before revisions has none: its validator is `"legacy-<sha256 of the MIDI bytes>"`, computed on read without writing, and the first write gives it a UUID.
  - ABC: the projection for the engine only. MIDI bytes are never put into the ABC, `YueRequest`, `replay_request`, file tags or localStorage.
- Limits: 8 MiB decoded SMF (the server's existing limit), stored as binary.
- Signal ABI (pinned fork `d40becac`): `open` takes `{data: ArrayBuffer, name}`, `midi` answers `{data: ArrayBuffer, name}`; the opener sends `midi.slice(0)` because `postMessage` transfers the buffer.

## Reproduction

- `cargo test --locked --offline --jobs 6 -p music-server --lib editor_reports_other_pitched_tracks_without_using_them`
- `cargo test --locked --offline --jobs 6 -p music-server --lib editor_applies_chord_changes_and_honors_cleared_lanes`
- `cargo test --locked --offline --jobs 6 -p music-server --lib song_midi::tests` (revisions, 412, legacy validator, delete, Windows open-file refusal)
- `npx vitest run services/scoreEditorDraft.test.ts components/midi/MidiEditor.test.tsx components/CreatePanel.test.tsx` from `app` (identity and CAS on a deterministic fake behind the real store interface; fake bridge for Signal)

## Result

- Apply: one `MidiEditorLink.midi()` snapshot serves the check (`/v1/score/from-midi`, `editor:true`), the mark and the commit. ABC and MIDI are written together in one transaction after the mark succeeded; only then the form shows the new ABC and the editor closes. Any failure leaves the editor open with its bytes and the record untouched.
- Reopen: the editor opens on the stored MIDI (`slice(0)`); with no stored MIDI (legacy ABC) it opens on the ABC drawn as MIDI as before.
- Undo and replacement: any ABC change that is not an Apply detaches the MIDI (new draft id); Undo returns the earlier ABC with its MIDI and draft id under a new revision. A change that only flips the `keep` flag in a comment keeps the attachment.
- Stale results: an Apply whose editor was opened before an Undo, reset, replacement or A, B, A is refused (`DraftConflict`) by generation and revision; a second window with the same expected revision loses and keeps its bytes.
- Storage failure: an unreadable or refusing IndexedDB is named (`DraftStoreError`, localized, with the raw reason); the editor stays open; a legacy ABC still opens.
- Library song: `kind:'track'` Save sends the `ETag` its own GET returned, moves to the `ETag` of its own successful save, keeps the dirty flag on 412 and never retries.
- Export of a song's own MIDI and the score-part export are unchanged.

## Open checks

- Live Signal, free channel: that a Strings track on a non-zero channel with its program, notes, tempo and markers survives `serialize -> import -> serialize` in the pinned Signal is not proven by a fake bridge. It needs the pinned Signal in a window (LIVE-614).
- Live IndexedDB: reopening after a real window restart under the same profile and origin, and two real windows racing one revision (the fake store implements the same compare-and-set but is not the browser's transaction).
- Library `Save` from two real windows of one track against the running server (the 412 path is covered at the server unit level and at the client with a fake `fetch`).
- Not done on purpose: an automated check of the pinned Signal's exact byte stream; a re-serialized snapshot need not be byte-identical, an untouched stored snapshot is returned exactly.
