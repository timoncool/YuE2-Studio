import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { MidiEditor } from './MidiEditor';

const bridge = vi.hoisted(() => ({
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
      constructor(_frame: HTMLIFrameElement, private readonly onEvent: (event: { type: 'ready' }) => void) {}
      listen() {
        this.onEvent({ type: 'ready' });
        return () => {};
      }
      newSong() {}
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
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function click(label: string) {
  const button = Array.from(document.body.querySelectorAll('button')).find(button => button.textContent === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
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

async function applyScore(reply: object) {
  const fetcher = vi.fn(async () => Response.json(reply));
  vi.stubGlobal('fetch', fetcher);
  const onApply = vi.fn();
  const onClose = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<MidiEditor
    source={{ kind: 'score', title: 'Song', abc: '', chords: false, onApply }}
    onClose={onClose}
  />));
  await click('Apply');
  expect(fetcher).toHaveBeenCalledWith('/v1/score/from-midi', expect.objectContaining({
    body: JSON.stringify({ data: 'AQID', editor: true }),
  }));
  return { onApply, onClose, fetcher };
}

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
