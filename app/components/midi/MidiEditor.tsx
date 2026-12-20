import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AudioLines, Check, Library, Loader2, Piano, Save, X } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { errorNoteStrings } from '../../i18n/errorNote';
import { ruFixEditorStrings } from '../../i18n/ruFixEditors';
import type { TranslationKey } from '../../i18n/translations';
import { addMidiTrack, base64Of, keepTrackMidi, MIDI_EDITOR_PAGE, MidiEditorLink, scoreFromMidi, StaleTrackMidi, trackMidiSnapshot, type EditorEvent, type ScoreMidiEdit, type ScoreMidiError } from '../../services/midiEditor';
import { mapNativeLibrarySong } from '../../services/nativeLibrary';
import { DraftConflict, DraftStoreError } from '../../services/scoreEditorDraft';
import { failed, markScore, scoreMidi } from '../../services/scoreApi';
import type { Song } from '../../types';
import { ConfirmDialog } from '../ConfirmDialog';
import { ErrorNote } from '../kit/ErrorNote';
import { Notice } from '../kit/Notice';

/**
 * What the editor opens and where it goes back to: a new song, kept as a
 * library track; a library track's MIDI, kept on the track; or the create
 * form's score, read into the editor as MIDI and put back into the form as a
 * score by "Apply". The score window opens on the complete MIDI the form kept
 * beside its ABC (or, without one, on the ABC drawn as MIDI) and hands the
 * complete MIDI back with the ABC it projects to; `onApply` commits both or
 * rejects, and a rejection leaves the window open on its edits.
 */
export type MidiEditorSource =
  | { kind: 'new' }
  | { kind: 'track'; songId: string; title: string }
  | { kind: 'score'; abc: string; midi: ArrayBuffer | null; title: string; chords: boolean; style?: string; lyrics?: string; cot?: string; onApply: (abc: string, lyrics: string | null, midi: ArrayBuffer) => Promise<void> };

type EditorFailure = keyof typeof ruFixEditorStrings.en;
type EditorStatus = { text: string } | { error: EditorFailure; detail: string };
type PendingApply = { edit: ScoreMidiEdit; data: ArrayBuffer };

const theme = (): 'dark' | 'light' => (document.documentElement.classList.contains('dark') ? 'dark' : 'light');

const BUTTON = 'inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50';
const PLAIN = `${BUTTON} border border-zinc-300 text-zinc-700 hover:border-pink-400 hover:text-pink-600 dark:border-white/15 dark:text-zinc-200`;
const MAIN = `${BUTTON} bg-linear-to-r from-orange-500 to-pink-600 font-bold text-white hover:brightness-110`;
const START_TIMEOUT_MS = 30_000;

const APPLY_ERRORS: Record<ScoreMidiError['code'], TranslationKey> = {
  chord_unreadable: 'midiEdChordUnreadable',
  chords_overlap: 'midiEdChordsOverlap',
  sections_overlap: 'midiEdSectionsOverlap',
  invalid_data: 'midiEdMidiUnreadable',
  midi_too_large: 'midiEdMidiTooLarge',
  midi_unreadable: 'midiEdMidiUnreadable',
  timing_unreadable: 'midiEdTimingUnreadable',
  score_unwritable: 'midiEdScoreUnwritable',
  apply_failed: 'midiEdApplyFailed',
  draft_store_failed: 'midiEdDraftStoreFailed',
  stale_revision: 'midiEdStaleRevision',
};

/**
 * The one piano-roll editor of the studio (signal, in a frame) in a window
 * over the page, whichever place opened it.
 */
export const MidiEditor: React.FC<{ source: MidiEditorSource; onClose: () => void }> = ({ source, onClose }) => {
  const { t, language } = useI18n();
  const say = useCallback((key: string, values: Record<string, string | number> = {}) => Object.entries(values).reduce((text, [name, value]) => text.split(`{${name}}`).join(String(value)), t(key as TranslationKey)), [t]);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const failurePanel = useRef<HTMLDivElement | null>(null);
  const link = useRef<MidiEditorLink | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [startFailure, setStartFailure] = useState<{ kind: 'timeout' | 'open'; detail: string | null } | null>(null);
  const [ready, setReady] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [name, setName] = useState(source.kind === 'new' ? '' : source.title);
  const [made, setMade] = useState<Song | null>(null);
  const [busy, setBusy] = useState<'save' | 'cover' | 'apply' | null>(null);
  const [status, setStatus] = useState<EditorStatus | null>(null);
  const [pendingApply, setPendingApply] = useState<PendingApply | null>(null);
  const [applyError, setApplyError] = useState<ScoreMidiError | null>(null);
  const [staleTrack, setStaleTrack] = useState(false);
  // The snapshot of the track this window opened on: its id and the revision the next Save must find.
  const trackSnapshot = useRef<{ songId: string; revision: string } | null>(null);
  const [asking, setAsking] = useState(false);
  // Signal ignores unsupported launch locales without replacing its saved language.
  const [page] = useState(() => `${MIDI_EDITOR_PAGE}?studio=1&lang=${language}&theme=${theme()}`);
  // Re-renders and retries must keep the source the window was opened on.
  const start = useRef({ source, untitled: say('midiEdUntitled') });

  // The frame can announce itself before a passive effect subscribes.
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const { source: opening, untitled } = start.current;
    let disposed = false;
    let opened = false;
    const frameErrors = new Set<string>();
    const startup = new AbortController();
    const recordError = (event: Event) => {
      if ('message' in event && typeof event.message === 'string' && event.message) {
        frameErrors.add(event.message);
        return;
      }
      const script = event.target as HTMLScriptElement | null;
      if (script?.tagName === 'SCRIPT' && script.src) {
        frameErrors.add(`Failed to load script: ${script.src}`);
      }
    };
    const recordRejection = (event: PromiseRejectionEvent) => {
      frameErrors.add(`Unhandled rejection: ${String(event.reason)}`);
    };
    const watchFrame = () => {
      const target = element.contentDocument?.defaultView;
      target?.addEventListener('error', recordError, { capture: true, signal: startup.signal });
      target?.addEventListener('unhandledrejection', recordRejection, { signal: startup.signal });
    };
    element.addEventListener('load', watchFrame, { signal: startup.signal });
    watchFrame();

    const deadline = window.setTimeout(() => {
      const detail = frameErrors.size > 0 ? [...frameErrors].join('\n') : null;
      dispose();
      const message = `[MIDI editor] No ready message after ${START_TIMEOUT_MS} ms.`;
      console.error(detail ? `${message}\n${detail}` : message);
      setStartFailure({ kind: 'timeout', detail });
    }, START_TIMEOUT_MS);
    const finishStartup = () => {
      window.clearTimeout(deadline);
      startup.abort();
      frameErrors.clear();
    };
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      finishStartup();
      stopListening();
      link.current = null;
    };
    const editor = new MidiEditorLink(element, async (event: EditorEvent) => {
      if (disposed) return;
      if (event.type === 'dirty') {
        setDirty(event.dirty);
        if (event.name) setName(event.name);
        return;
      }
      if (opened) return;
      opened = true;
      finishStartup();
      try {
        if (opening.kind === 'track') {
          const { data, revision } = await trackMidiSnapshot(opening.songId);
          if (disposed) return;
          editor.open(data, opening.title);
          trackSnapshot.current = { songId: opening.songId, revision };
        } else if (opening.kind === 'score' && opening.midi) {
          editor.open(opening.midi.slice(0), opening.title);
        } else if (opening.kind === 'score' && opening.abc.trim()) {
          const answer = await scoreMidi(opening.abc);
          if (disposed) return;
          if (failed(answer)) throw new Error(answer.error);
          editor.open(answer.bytes.slice().buffer, opening.title);
        } else {
          editor.newSong(opening.kind === 'score' ? opening.title.trim() : untitled);
        }
        setReady(true);
      } catch (problem) {
        if (disposed) return;
        const detail = problem instanceof Error ? problem.message : String(problem);
        setStartFailure({ kind: 'open', detail });
      }
    });
    link.current = editor;
    const stopListening = editor.listen();
    return dispose;
  }, [attempt, startFailure]);

  useLayoutEffect(() => {
    if (startFailure) failurePanel.current?.focus();
  }, [startFailure]);

  useEffect(() => {
    if (ready) link.current?.look(language, theme());
  }, [language, ready]);

  useEffect(() => {
    if (!ready) return;
    const watch = new MutationObserver(() => link.current?.setTheme(theme()));
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => watch.disconnect();
  }, [ready]);

  const editor = (): MidiEditorLink => {
    if (!link.current) throw new Error('the MIDI editor is not open');
    return link.current;
  };

  const keepNew = async (): Promise<Song> => {
    const { data, name: songName } = await editor().midi();
    setStatus({ text: say('midiEdRendering') });
    const wav = await editor().wav();
    const song = await addMidiTrack(songName || say('midiEdUntitled'), wav, data);
    editor().saved();
    setMade(song);
    setStatus({ text: say('midiEdSavedNew', { title: song.title }) });
    return song;
  };

  /** The song read back into a score and put into the form. */
  const apply = async (confirmed: PendingApply | null) => {
    if (source.kind !== 'score') return;
    // One snapshot of the editor serves the check, the confirmation and the commit.
    const data = confirmed?.data ?? (await editor().midi()).data;
    const answer = confirmed?.edit ?? await scoreFromMidi(base64Of(data));
    if (answer.ok === false) {
      setApplyError(answer);
      return;
    }
    if (!confirmed && answer.unusedTracks.length > 0) {
      setPendingApply({ edit: answer, data });
      return;
    }
    let abc = answer.abc;
    if (source.style !== undefined) {
      const marked = await markScore(abc, source.style, source.lyrics?.trim() || answer.lyrics || '', source.cot || (source.chords ? 'full' : 'melody'), /%yue2-words [a-f0-9]{16} keep/.test(source.abc));
      if (failed(marked)) throw new Error(marked.error);
      abc = marked.abc;
    }
    await source.onApply(abc, answer.lyrics, data);
    editor().saved();
    onClose();
  };

  const run = async (what: 'save' | 'cover' | 'apply', confirmed: PendingApply | null = null) => {
    setBusy(what);
    setStatus(null);
    setApplyError(null);
    setStaleTrack(false);
    let failure: EditorFailure = 'midiEdSaveFailed';
    try {
      if (what === 'apply') {
        await apply(confirmed);
        return;
      }
      let song: Song;
      if (source.kind === 'track') {
        const { data } = await editor().midi();
        const snapshot = trackSnapshot.current;
        if (!snapshot) throw new Error("The track's MIDI was not read, so there is no revision to save over.");
        const revision = await keepTrackMidi(snapshot.songId, data, { ifMatch: snapshot.revision });
        if (trackSnapshot.current === snapshot) trackSnapshot.current = { songId: snapshot.songId, revision };
        editor().saved();
        window.dispatchEvent(new CustomEvent('yue:midi-changed', { detail: { songId: snapshot.songId } }));
        setStatus({ text: say('midiEdSavedTrack', { title: source.title }) });
        if (what === 'save') return;

        failure = 'midiEdCoverTrackOpenFailed';
        const response = await fetch(`/v1/library/songs/${encodeURIComponent(source.songId)}`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        song = mapNativeLibrarySong(await response.json());
      } else {
        song = what === 'cover' && source.kind === 'new' && made && !dirty ? made : await keepNew();
      }
      if (what === 'cover') {
        window.dispatchEvent(new CustomEvent('yue:cover-midi', { detail: { song } }));
        onClose();
      }
    } catch (problem) {
      const detail = problem instanceof Error ? problem.message : String(problem);
      if (what === 'apply') {
        if (problem instanceof DraftConflict) setApplyError({ ok: false, code: 'stale_revision' });
        else if (problem instanceof DraftStoreError) setApplyError({ ok: false, code: 'draft_store_failed', detail });
        else setApplyError({ ok: false, code: 'apply_failed', detail });
      } else if (problem instanceof StaleTrackMidi) {
        setStaleTrack(true);
      } else {
        setStatus({ error: failure, detail });
      }
    } finally {
      setBusy(null);
    }
  };

  const close = () => {
    if (dirty) setAsking(true);
    else onClose();
  };

  const retry = () => {
    const { source: opening } = start.current;
    setStartFailure(null);
    setReady(false);
    setDirty(false);
    setName(opening.kind === 'new' ? '' : opening.title);
    setAttempt(current => current + 1);
  };

  const backToEditing = () => {
    setPendingApply(null);
    setApplyError(null);
  };

  const scoreWindow = source.kind === 'score';
  const title = scoreWindow ? 'midiEdScoreTitle' : 'midiEdTitle';
  const errorValues: Record<string, string | number> = {};
  if (applyError && 'bar' in applyError) errorValues.bar = applyError.bar;
  if (applyError && 'beat' in applyError) errorValues.beat = applyError.beat;
  if (applyError && 'notes' in applyError) errorValues.notes = applyError.notes.join(', ');

  return createPortal(
    <>
      <div className="fixed inset-0 z-70 flex items-center justify-center bg-black/60 p-2 sm:p-4">
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="midi-editor-title"
          onKeyDown={event => {
            if (event.key !== 'Escape' || asking) return;
            event.preventDefault();
            event.stopPropagation();
            if (busy === 'apply') return;
            if (pendingApply) backToEditing();
            else close();
          }}
          className="flex h-[calc(var(--vh)*94)] w-full max-w-[1600px] flex-col overflow-hidden rounded-2xl bg-white shadow-2xl dark:bg-zinc-900"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-zinc-200 px-4 py-3 dark:border-white/10 sm:px-5">
            <h3 id="midi-editor-title" className="flex min-w-0 items-center gap-2 text-base font-bold text-zinc-900 dark:text-white">
              <Piano size={18} className="shrink-0 text-pink-500" />
              <span className="truncate">{name.trim() ? say(`${title}Of`, { title: name.trim() }) : say(title)}</span>
              {dirty && <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">{say('midiEdUnsaved')}</span>}
            </h3>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {status && 'text' in status && (
                <span role="status" className="max-w-[28rem] truncate text-xs text-zinc-500" title={status.text}>
                  {status.text}
                </span>
              )}
              {scoreWindow ? (
                <button type="button" onClick={() => void run('apply')} disabled={!ready || busy !== null || pendingApply !== null} title={say('midiEdApplyHint')} className={MAIN}>
                  {busy === 'apply' ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                  {say('midiEdApply')}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void run('save')}
                    disabled={!ready || busy !== null}
                    title={say(source.kind === 'track' ? 'midiEdSaveTrackHint' : 'midiEdSaveNewHint')}
                    className={PLAIN}
                  >
                    {busy === 'save' ? <Loader2 size={13} className="animate-spin" /> : source.kind === 'track' ? <Save size={13} /> : <Library size={13} />}
                    {say(source.kind === 'track' ? 'midiEdSaveTrack' : 'midiEdSaveNew')}
                  </button>
                  <button type="button" onClick={() => void run('cover')} disabled={!ready || busy !== null} title={say('midiEdCoverHint')} className={MAIN}>
                    {busy === 'cover' ? <Loader2 size={13} className="animate-spin" /> : <AudioLines size={13} />}
                    {say('midiEdCover')}
                  </button>
                </>
              )}
              <button type="button" onClick={close} disabled={busy === 'apply'} className="ml-1 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200" aria-label={say('midiEdClose')} title={say('midiEdClose')}>
                <X size={18} />
              </button>
            </div>
          </div>
          {status && 'error' in status && (
            <div className="px-4 py-2 sm:px-5">
              <ErrorNote compact text={ruFixEditorStrings[language][status.error]} detail={status.detail} onClose={() => setStatus(null)} />
            </div>
          )}
          {applyError && (
            <div className="px-4 py-2 sm:px-5">
              {'detail' in applyError
                ? <ErrorNote compact text={say(APPLY_ERRORS[applyError.code])} detail={applyError.detail} onClose={() => setApplyError(null)} />
                : <Notice role="alert" text={say(APPLY_ERRORS[applyError.code], errorValues)} />}
            </div>
          )}
          {staleTrack && (
            <div className="px-4 py-2 sm:px-5">
              <Notice role="alert" text={say('midiEdStaleRevision')} />
            </div>
          )}
          {pendingApply && (
            <div className="px-4 py-2 sm:px-5">
              <Notice
                role="alert"
                text={say('midiEdUnusedTracks', {
                  names: pendingApply.edit.unusedTracks.map(name => say('midiEdQuotedTrack', { name })).join(', '),
                })}
                action={{ label: say('midiEdApplyWithoutTracks'), primary: true, disabled: busy !== null, run: () => void run('apply', pendingApply) }}
                second={{ label: say('midiEdBackToEditing'), disabled: busy !== null, run: backToEditing }}
              />
            </div>
          )}
          <div className="relative min-h-0 flex-1" inert={busy === 'apply' || pendingApply !== null}>
            {!startFailure && (
              <iframe key={attempt} ref={frame} inert={!ready} src={page} title={say(title)} allow="midi; autoplay" className="absolute inset-0 h-full w-full border-0" />
            )}
            {!ready && (
              <div className="absolute inset-0 flex items-center justify-center gap-2 overflow-auto bg-white text-sm text-zinc-500 dark:bg-zinc-900">
                {startFailure ? (
                  <div ref={failurePanel} tabIndex={-1} className="m-auto max-w-full p-4">
                    <ErrorNote
                      compact
                      text={startFailure.kind === 'timeout' ? say('midiEdStartTimeout') : ruFixEditorStrings[language].midiEdOpenFailed}
                      detail={startFailure.detail}
                      action={{ label: errorNoteStrings[language].retry, run: retry }}
                    />
                  </div>
                ) : <><Loader2 size={16} className="animate-spin text-pink-500" /> {say('midiEdLoading')}</>}
              </div>
            )}
          </div>
        </div>
      </div>
      <ConfirmDialog
        isOpen={asking}
        title={say('midiEdCloseTitle')}
        message={say('midiEdCloseMessage')}
        confirmLabel={say('midiEdCloseOk')}
        cancelLabel={say('midiEdKeepEditing')}
        onConfirm={() => { setAsking(false); onClose(); }}
        onCancel={() => setAsking(false)}
      />
    </>,
    document.body,
  );
};
