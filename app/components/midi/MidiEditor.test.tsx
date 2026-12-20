import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { midiEditorStrings } from '../../i18n/midiEditor';
import type { EditorEvent } from '../../services/midiEditor';
import { MidiEditor } from './MidiEditor';

const bridge = vi.hoisted(() => ({
  readyOnListen: true,
  attempts: [] as { frame: HTMLIFrameElement; receive: (event: EditorEvent) => void; stop: () => void }[],
  newSong: vi.fn(),
  open: vi.fn(),
  midi: vi.fn(async () => ({ data: new Uint8Array([1, 2, 3]).buffer, name: 'Song' })),
  saved: vi.fn(),
}));

vi.mock('../../context/I18nContext', async () => {
  const { midiEditorStrings } = await import('../../i18n/midiEditor');
  const strings: Record<string, string> = midiEditorStrings.en;
  return { useI18n: () => ({ language: 'en', t: (key: string) => strings[key] ?? key }) };
});

vi.mock('../../services/midiEditor', async importOriginal => {
  const actual = await importOriginal<typeof import('../../services/midiEditor')>();
  return {
    ...actual,
    MidiEditorLink: class {
      constructor(private readonly frame: HTMLIFrameElement, private readonly onEvent: (event: EditorEvent) => void) {}
      listen() {
        const stop = vi.fn();
        bridge.attempts.push({ frame: this.frame, receive: this.onEvent, stop });
        if (bridge.readyOnListen) this.onEvent({ type: 'ready' });
        return stop;
      }
      newSong = bridge.newSong;
      open = bridge.open;
      look() {}
      midi = bridge.midi;
      saved = bridge.saved;
    },
  };
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLElement;

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  bridge.readyOnListen = true;
  bridge.attempts.length = 0;
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function findButton(label: string) {
  const button = Array.from(document.body.querySelectorAll('button')).find(button => button.textContent === label);
  expect(button, label).toBeDefined();
  return button!;
}

async function click(label: string) {
  await act(async () => findButton(label).click());
}

function convertedScore(unusedTracks: string[]) {
  return {
    ok: true,
    abc: 'edited ABC',
    lyrics: '[Verse]',
    facts: { karaoke: true },
    unused_tracks: unusedTracks,
  };
}

async function renderScore(midi: ArrayBuffer | null = null, onApply = vi.fn(async (_abc: string, _lyrics: string | null, _midi: ArrayBuffer) => {}), abc = '') {
  const onClose = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<MidiEditor
    source={{ kind: 'score', title: 'Song', abc, midi, chords: false, onApply }}
    onClose={onClose}
  />));
  return { onApply, onClose };
}

async function renderTrack(songId = 'song-a') {
  const onClose = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<MidiEditor source={{ kind: 'track', songId, title: 'Track' }} onClose={onClose} />));
  return { onClose };
}

async function applyScore(reply: object) {
  const fetcher = vi.fn(async () => Response.json(reply));
  vi.stubGlobal('fetch', fetcher);
  const { onApply, onClose } = await renderScore();
  await click('Apply');
  expect(fetcher).toHaveBeenCalledWith('/v1/score/from-midi', expect.objectContaining({
    body: JSON.stringify({ data: 'AQID', editor: true }),
  }));
  return { onApply, onClose, fetcher };
}

it('times out without ready and retries with a new frame and the original score', async () => {
  vi.useFakeTimers();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  bridge.readyOnListen = false;
  const { onClose } = await renderScore();
  const [first] = bridge.attempts;
  expect(document.body.textContent).toContain('Starting the MIDI editor…');
  expect(findButton('Apply').disabled).toBe(true);
  expect(document.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.disabled).toBe(false);

  act(() => {
    first.frame.dispatchEvent(new Event('load'));
    first.receive({ type: 'dirty', dirty: true, name: 'Old frame' });
    vi.advanceTimersByTime(29_999);
  });
  expect(document.body.textContent).toContain('Starting the MIDI editor…');
  expect(document.body.textContent).toContain('Old frame');
  expect(document.body.textContent).toContain('not saved');
  act(() => { vi.advanceTimersByTime(1); });
  expect(document.body.textContent).not.toContain('Starting the MIDI editor…');
  expect(document.querySelector('[role=alert]')?.textContent).toContain('The MIDI editor did not respond in time.');
  expect(document.querySelector('[role=alert]')?.textContent).not.toContain('Details');
  expect(log).toHaveBeenCalledExactlyOnceWith('[MIDI editor] No ready message after 30000 ms.');
  expect(first.stop).toHaveBeenCalledTimes(1);
  expect(first.frame.isConnected).toBe(false);
  expect(document.querySelector('iframe')).toBeNull();
  expect(findButton('Retry').disabled).toBe(false);

  await click('Retry');
  expect(bridge.attempts).toHaveLength(2);
  const [, second] = bridge.attempts;
  expect(second.frame).not.toBe(first.frame);
  expect(document.querySelector('iframe')).toBe(second.frame);
  expect(first.stop).toHaveBeenCalledTimes(1);
  act(() => {
    first.receive({ type: 'ready' });
    first.receive({ type: 'dirty', dirty: true, name: 'Late event' });
    vi.advanceTimersByTime(29_999);
  });
  expect(document.body.textContent).toContain('Starting the MIDI editor…');
  expect(document.body.textContent).toContain('Score editor — Song');
  expect(document.body.textContent).not.toMatch(/not saved|Late event/);
  expect(findButton('Apply').disabled).toBe(true);
  expect(bridge.newSong).not.toHaveBeenCalled();

  act(() => {
    second.receive({ type: 'ready' });
    vi.advanceTimersByTime(30_000);
  });
  expect(document.querySelector('[role=alert]')).toBeNull();
  expect(document.body.textContent).not.toContain('Starting the MIDI editor…');
  expect(findButton('Apply').disabled).toBe(false);
  expect(second.stop).not.toHaveBeenCalled();
  expect(bridge.newSong).toHaveBeenCalledExactlyOnceWith('Song');
  expect(log).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
});

it('cancels the deadline when listen delivers ready synchronously', async () => {
  vi.useFakeTimers();
  await renderScore();
  expect(vi.getTimerCount()).toBe(0);
  act(() => { vi.advanceTimersByTime(30_000); });
  expect(document.querySelector('[role=alert]')).toBeNull();
  expect(document.body.textContent).not.toContain('Starting the MIDI editor…');
  expect(findButton('Apply').disabled).toBe(false);
});

it('keeps observed frame errors in timeout details and the console', async () => {
  vi.useFakeTimers();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  bridge.readyOnListen = false;
  await renderScore();
  const { frame } = bridge.attempts[0];
  const frameWindow = document.createElement('div');
  const script = document.createElement('script');
  script.src = 'https://example.test/midi-editor/assets/missing.js';
  frameWindow.append(script);
  Object.defineProperty(frame, 'contentDocument', { get: () => ({ defaultView: frameWindow }) });
  act(() => {
    frame.dispatchEvent(new Event('load'));
    frameWindow.dispatchEvent(new ErrorEvent('error', { message: 'Frame script error' }));
    frameWindow.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: 'Frame promise rejected' }));
    script.dispatchEvent(new Event('error', { bubbles: false }));
    vi.advanceTimersByTime(30_000);
  });
  const detail = `Frame script error\nUnhandled rejection: Frame promise rejected\nFailed to load script: ${script.src}`;
  expect(log).toHaveBeenCalledExactlyOnceWith(`[MIDI editor] No ready message after 30000 ms.\n${detail}`);
  expect(document.querySelector('[role=alert]')?.textContent).not.toContain('Frame script error');
  expect(document.querySelector('[role=alert]')?.textContent).not.toContain(script.src);
  await click('Details');
  expect(document.querySelector('[role=alert]')?.textContent).toContain(detail);
});

it('blocks Apply until the original ABC opens successfully on explicit retry', async () => {
  const abc = 'X:1\nK:C\nC D E F|';
  let respond!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { respond = resolve; });
  const fetcher = vi.fn().mockReturnValueOnce(pending)
    .mockResolvedValueOnce(Response.json({ ok: true, data: 'CQgH' }));
  vi.stubGlobal('fetch', fetcher);
  const { onApply, onClose } = await renderScore(null, undefined, abc);
  const [first] = bridge.attempts;
  expect(first.frame.hasAttribute('inert')).toBe(true);
  expect(findButton('Apply').disabled).toBe(true);
  await click('Apply');
  await act(async () => respond(Response.json({ ok: false, error: 'Missing Vocal and Ins' })));
  expect(document.querySelector('[role=alert]')?.textContent).toContain('Could not open the project in the MIDI editor.');
  expect(document.body.textContent).not.toContain('did not respond in time');
  expect(document.querySelector('iframe')).toBeNull();
  expect(first.stop).toHaveBeenCalledOnce();
  expect(findButton('Apply').disabled).toBe(true);
  await click('Apply');
  await click('Details');
  expect(document.body.textContent).toContain('Missing Vocal and Ins');
  expect(onClose).not.toHaveBeenCalled();
  expect(onApply).not.toHaveBeenCalled();
  expect(bridge.midi).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledOnce();

  await click('Retry');
  expect(bridge.attempts).toHaveLength(2);
  const second = bridge.attempts[1];
  expect(second.frame).not.toBe(first.frame);
  act(() => {
    first.receive({ type: 'ready' });
    second.receive({ type: 'ready' });
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
  for (const [url, init] of fetcher.mock.calls) {
    expect(url).toBe('/v1/score/midi');
    expect(init.body).toBe(JSON.stringify({ abc }));
  }
  expect(bridge.open).toHaveBeenCalledExactlyOnceWith(new Uint8Array([9, 8, 7]).buffer, 'Song');
  expect(bridge.newSong).not.toHaveBeenCalled();
  expect(document.querySelector('[role=alert]')).toBeNull();
  expect(second.frame.hasAttribute('inert')).toBe(false);
  expect(findButton('Apply').disabled).toBe(false);
});

it('ignores a late score response after closing with the close button', async () => {
  let respond!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { respond = resolve; })));
  const { onApply, onClose } = await renderScore(null, undefined, 'X:1\nK:C\nC|');
  act(() => document.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click());
  expect(onClose).toHaveBeenCalledOnce();
  act(() => root.render(null));
  await act(async () => respond(Response.json({ ok: true, data: 'AQID' })));
  expect(bridge.open).not.toHaveBeenCalled();
  expect(onApply).not.toHaveBeenCalled();
});

it('blocks save and cover during track loading and after failure, and allows Escape', async () => {
  let respond!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { respond = resolve; })));
  const { onClose } = await renderTrack();
  const cover = midiEditorStrings.en.midiEdCover;
  expect(findButton('Save MIDI').disabled).toBe(true);
  expect(findButton(cover).disabled).toBe(true);
  await act(async () => respond(Response.json({ error: 'Track unavailable' }, { status: 503 })));
  expect(findButton('Save MIDI').disabled).toBe(true);
  expect(findButton(cover).disabled).toBe(true);
  expect(findButton('Retry').disabled).toBe(false);
  expect(document.querySelector('iframe')).toBeNull();
  expect(document.activeElement?.closest('[role=dialog]')).toBe(document.querySelector('[role=dialog]'));
  await click('Details');
  expect(document.body.textContent).toContain('Track unavailable');
  expect(onClose).not.toHaveBeenCalled();
  findButton('Retry').focus();
  await click('Retry');
  await act(async () => respond(Response.json({ error: 'Still unavailable' }, { status: 503 })));
  expect(document.activeElement?.closest('[role=dialog]')).toBe(document.querySelector('[role=dialog]'));
  act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(onClose).toHaveBeenCalledOnce();
  expect(bridge.midi).not.toHaveBeenCalled();
});

it('warns about unused tracks before applying the returned score on confirmation', async () => {
  const { onApply, onClose, fetcher } = await applyScore(convertedScore(['Strings', 'Track 6']));
  expect(document.querySelector('[role=alert]')?.textContent).toContain(
    'Tracks “Strings”, “Track 6” stay in the editable MIDI. The score uses the engine’s existing parts: the model sings one voice and one instrument.',
  );
  expect(onApply).not.toHaveBeenCalled();
  expect(bridge.saved).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();

  await click('Apply and keep MIDI');
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(bridge.midi).toHaveBeenCalledTimes(1);
  expect(onApply).toHaveBeenCalledExactlyOnceWith('edited ABC', '[Verse]', expect.any(ArrayBuffer));
  expect(Array.from(new Uint8Array(onApply.mock.calls[0][2]))).toEqual([1, 2, 3]);
  expect(bridge.saved).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('dismisses the notice without applying or closing the editor', async () => {
  const { onApply, onClose } = await applyScore(convertedScore(['Strings']));
  await click('Back to editing');
  expect(document.querySelector('[role=alert]')).toBeNull();
  expect(document.querySelector('iframe')).not.toBeNull();
  expect(onApply).not.toHaveBeenCalled();
  expect(bridge.saved).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

it('applies immediately when no tracks are unused', async () => {
  const { onApply, onClose } = await applyScore(convertedScore([]));
  expect(document.querySelector('[role=alert]')).toBeNull();
  expect(onApply).toHaveBeenCalledExactlyOnceWith('edited ABC', '[Verse]', expect.any(ArrayBuffer));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('opens the complete MIDI the form kept, as a copy, without drawing the ABC again', async () => {
  const fetcher = vi.fn(async () => Response.json({}));
  vi.stubGlobal('fetch', fetcher);
  const kept = new Uint8Array([9, 8, 7]).buffer;
  await renderScore(kept);
  expect(bridge.open).toHaveBeenCalledTimes(1);
  const [sent, title] = bridge.open.mock.calls[0] as unknown as [ArrayBuffer, string];
  expect(sent).not.toBe(kept);
  expect(Array.from(new Uint8Array(sent))).toEqual([9, 8, 7]);
  expect(title).toBe('Song');
  expect(kept.byteLength).toBe(3);
  expect(fetcher).not.toHaveBeenCalled();
});

it('keeps the window open on its edits when the score changed after it was opened', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(convertedScore([]))));
  const { DraftConflict } = await import('../../services/scoreEditorDraft');
  const { onApply, onClose } = await renderScore(null, vi.fn(async () => { throw new DraftConflict(); }));
  await click('Apply');
  expect(onApply).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[role=alert]')?.textContent).toContain('This changed somewhere else after you opened it');
  expect(bridge.saved).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  expect(document.querySelector('iframe')).not.toBeNull();
  expect(findButton('Apply').disabled).toBe(false);
});

it('names a draft store failure and keeps the window open', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(convertedScore([]))));
  const { DraftStoreError } = await import('../../services/scoreEditorDraft');
  const { onClose } = await renderScore(null, vi.fn(async () => { throw new DraftStoreError('open the score draft: IndexedDB is not available in this window.'); }));
  await click('Apply');
  expect(document.querySelector('[role=alert]')?.textContent).toContain('The browser would not store the score draft');
  await click('Details');
  expect(document.querySelector('[role=alert]')?.textContent).toContain('IndexedDB is not available');
  expect(bridge.saved).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

function trackFetch(options: { saves: (init: RequestInit) => Response }) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') return options.saves(init);
    expect(url).toMatch(/\/v1\/library\/songs\/song-[ab]\/midi\/file$/);
    return new Response(new Uint8Array([1]), { headers: { ETag: url.includes('song-a') ? '"rev-a1"' : '"rev-b1"' } });
  });
}

it('saves a track over the revision it opened on and moves on to the one it got back', async () => {
  const sent: Record<string, string>[] = [];
  vi.stubGlobal('fetch', trackFetch({ saves: init => {
    sent.push(init.headers as Record<string, string>);
    return Response.json({}, { headers: { ETag: `"rev-a${sent.length + 1}"` } });
  } }));
  await renderTrack('song-a');
  await click('Save MIDI');
  await click('Save MIDI');
  expect(sent.map(headers => headers['If-Match'])).toEqual(['"rev-a1"', '"rev-a2"']);
  expect(bridge.saved).toHaveBeenCalledTimes(2);
});

it('refuses to overwrite a track that changed, keeps the edits unsaved and never retries', async () => {
  const fetcher = trackFetch({ saves: () => Response.json({ error: 'changed' }, { status: 412 }) });
  vi.stubGlobal('fetch', fetcher);
  await renderTrack('song-b');
  await click('Save MIDI');
  expect(document.querySelector('[role=alert]')?.textContent).toContain('This changed somewhere else after you opened it');
  expect(bridge.saved).not.toHaveBeenCalled();
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
  expect((fetcher.mock.calls.find(([, init]) => init?.method === 'PUT')?.[1]?.headers as Record<string, string>)['If-Match']).toBe('"rev-b1"');
  expect(findButton('Save MIDI').disabled).toBe(false);
});

it('does not replace the previous track MIDI if the export is interrupted', async () => {
  const fetcher = trackFetch({ saves: () => Response.json({}, { headers: { ETag: '"rev-a2"' } }) });
  vi.stubGlobal('fetch', fetcher);
  bridge.midi.mockRejectedValueOnce(new Error('the MIDI editor was closed'));
  const { onClose } = await renderTrack('song-a');

  await click('Save MIDI');
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(0);
  expect(bridge.saved).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();

  await click('Save MIDI');
  const saves = fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT');
  expect(saves).toHaveLength(1);
  expect((saves[0][1]?.headers as Record<string, string>)['If-Match']).toBe('"rev-a1"');
  expect(bridge.saved).toHaveBeenCalledOnce();
});

it('does not open a track the studio sent without a revision', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1]))));
  await renderTrack('song-a');
  await click('Details');
  expect(document.querySelector('[role=alert]')?.textContent).toContain('without a revision');
  expect(bridge.open).not.toHaveBeenCalled();
});

it('explains an unreadable chord without saving, applying, or closing', async () => {
  const { onApply, onClose } = await applyScore({
    ok: false,
    code: 'chord_unreadable',
    bar: 2,
    beat: 2,
    notes: ['C4', 'E4', 'G#4'],
  });
  expect(document.querySelector('[role=alert]')?.textContent).toBe(
    'Bar 2, beat 2: the notes C4, E4, G#4 on the Chords track do not make a score chord. Fix or delete them.',
  );
  expect(document.querySelector('iframe')?.closest('[inert]')).toBeNull();
  expect(onApply).not.toHaveBeenCalled();
  expect(bridge.saved).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});
