import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ScoreView } from './ScoreView';

const saveFile = vi.hoisted(() => vi.fn(async (_name: string, _source: { blob: Blob }) => 'saved'));
const scoreMidi = vi.hoisted(() => vi.fn());

vi.mock('../services/saveFile', () => ({ saveFile }));
vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ language: 'en', t: (key: string) => key }),
}));
vi.mock('../services/scoreApi', async importOriginal => ({
  ...(await importOriginal<typeof import('../services/scoreApi')>()),
  scoreMidi,
}));

const abc = [
  'X:1', 'T:', 'M:4/4', 'L:1/16', 'Q:1/4=92',
  'V: Vocal clef=treble name="Vocal Melody" snm="Vocal"',
  'V: Ins clef=treble name="Ins Melody" snm="Inst."',
  'K:Dm', '% intro',
  'V: Vocal', '"Dm"z16|"Bb"z16|',
  'V: Ins', 'D4F4A4d4|c8B8|',
  '% chorus',
  'V: Vocal', '"Gm"z16|"A"z16|',
  'V: Ins', 'B4A4G4F4|E8D8|', '',
].join('\n');

/** A minimal server-style MIDI file: one track carrying the FF 06 markers "intro" and "chorus". */
const serverMidi = new Uint8Array([
  0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0,
  0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 21,
  0x00, 0xff, 0x06, 0x05, 0x69, 0x6e, 0x74, 0x72, 0x6f,
  0x81, 0x00, 0xff, 0x06, 0x06, 0x63, 0x68, 0x6f, 0x72, 0x75, 0x73,
  0x00, 0xff, 0x2f, 0x00,
]);

const markers = (bytes: Uint8Array) => {
  const found: string[] = [];
  for (let i = 0; i < bytes.length - 2; i++) {
    if (bytes[i] === 0xff && bytes[i + 1] === 0x06) found.push(new TextDecoder().decode(bytes.slice(i + 3, i + 3 + bytes[i + 2])));
  }
  return found;
};

async function withScore(run: (pick: (name: string) => Promise<void>, container: HTMLDivElement) => Promise<void>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.useFakeTimers();
  saveFile.mockClear();
  scoreMidi.mockReset();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const pick = async (name: string) => {
    act(() => [...container.querySelectorAll('button')].find(button => button.textContent === 'scoreDownload')!.click());
    const item = [...document.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')].find(button => button.textContent === name)!;
    await act(async () => { item.click(); });
  };
  try {
    act(() => root.render(<ScoreView abc={abc} title="Demo song" />));
    act(() => { vi.advanceTimersByTime(250); });
    await run(pick, container);
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
}

it('saves the MIDI the studio service writes, with the section markers of the score', async () => {
  await withScore(async pick => {
    scoreMidi.mockResolvedValue({ ok: true, bytes: serverMidi });
    await pick('MIDI');
    expect(scoreMidi).toHaveBeenCalledWith(abc);
    expect(saveFile).toHaveBeenCalledOnce();
    const [name, { blob }] = saveFile.mock.calls[0];
    expect(name).toBe('Demo song.mid');
    expect(blob.type).toBe('audio/midi');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect([...bytes]).toEqual([...serverMidi]);
    expect(markers(bytes)).toEqual(['intro', 'chorus']);
  });
});

it.each([
  ['the service refuses the score', () => scoreMidi.mockResolvedValue({ ok: false, error: 'no notes' })],
  ['the service cannot be reached', () => scoreMidi.mockRejectedValue(new TypeError('Failed to fetch'))],
])('reports the failure and saves nothing when %s', async (_case, arrange) => {
  await withScore(async (pick, container) => {
    arrange();
    await pick('MIDI');
    expect(saveFile).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Could not export the MIDI.');
  });
});
