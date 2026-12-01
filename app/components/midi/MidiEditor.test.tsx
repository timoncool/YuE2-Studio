import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { EditorEvent } from '../../services/midiEditor';
import { MidiEditor } from './MidiEditor';

const bridge = vi.hoisted(() => ({
  readyOnListen: true,
  attempts: [] as { frame: HTMLIFrameElement; receive: (event: EditorEvent) => void; stop: () => void }[],
  newSong: vi.fn(),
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

async function renderScore() {
  const onApply = vi.fn();
  const onClose = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<MidiEditor
    source={{ kind: 'score', title: 'Song', abc: '', chords: false, onApply }}
    onClose={onClose}
  />));
  return { onApply, onClose };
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

it('warns about unused tracks before applying the returned score on confirmation', async () => {
  const { onApply, onClose, fetcher } = await applyScore(convertedScore(['Strings', 'Track 6']));
  expect(document.querySelector('[role=alert]')?.textContent).toContain(
    'Tracks “Strings”, “Track 6” will not go into the score: the model sings one voice and one instrument.',
  );
  expect(onApply).not.toHaveBeenCalled();
  expect(bridge.saved).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();

  await click('Apply without them');
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(bridge.midi).toHaveBeenCalledTimes(1);
  expect(onApply).toHaveBeenCalledExactlyOnceWith('edited ABC', '[Verse]');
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
  expect(onApply).toHaveBeenCalledExactlyOnceWith('edited ABC', '[Verse]');
  expect(onClose).toHaveBeenCalledTimes(1);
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
