import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../context/I18nContext';
import { MidiImportDialog } from './MidiImportDialog';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.setItem('language', 'en');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.removeItem('language');
  vi.unstubAllGlobals();
});

const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
  .find(element => element.textContent?.trim() === text);

it.each([false, true])('keeps MIDI lyrics only if the checkbox is selected (%s)', async keepLyrics => {
  const abc = 'X:1\nK:C\nC|';
  const lyrics = 'MIDI words';
  const fetcher = vi.fn(async () => Response.json({
    ok: true, abc, lyrics, parts: [], notices: [],
    facts: { bpm: 120, meter: '4/4', bars: 1, seconds: 2, key: 'C', key_source: 'file', karaoke: true },
  }));
  vi.stubGlobal('fetch', fetcher);
  const onOpen = vi.fn();
  await act(async () => root.render(
    <I18nProvider><MidiImportDialog chordsWanted={false} initialFile={new File(['MIDI'], 'song.kar')}
      onCancel={vi.fn()} onOpen={onOpen} /></I18nProvider>,
  ));
  const option = [...document.querySelectorAll('label')].find(label => label.textContent?.trim() === 'Keep lyrics from the MIDI file')
    ?.querySelector<HTMLInputElement>('input');
  expect(option?.checked).toBe(false);
  if (keepLyrics) act(() => option!.click());
  expect(button('Use as the score')?.disabled).toBe(false);
  act(() => button('Use as the score')!.click());
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ abc, mode: 'melody', lyrics: keepLyrics ? lyrics : null }));
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('passes the chosen score MIDI, not the raw input, to the score editor without text decoding (#667)', async () => {
  const meta = [0, 0xff, 0x51, 3, 7, 0xa1, 0xff, 0, 0xff, 0x2f, 0];
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({
    ok: true, abc: 'X:1\nQ:1/4=120\nK:C\nC|', lyrics: '', parts: [], notices: [],
    facts: { bpm: 120, meter: '4/4', bars: 1, seconds: 2, key: 'C', key_source: 'file', karaoke: false },
    editor_midi: btoa(String.fromCharCode(...meta)),
  }));
  vi.stubGlobal('fetch', fetcher);
  const onOpen = vi.fn();
  await act(async () => root.render(
    <I18nProvider><MidiImportDialog chordsWanted={false} preserveTempo initial={{ name: 'song.mid', data: 'TUlESQ==' }}
      onCancel={vi.fn()} onOpen={onOpen} /></I18nProvider>,
  ));
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ preserve_tempo: true });
  act(() => button('Use as the score')!.click());
  expect([...new Uint8Array(onOpen.mock.calls[0][0].editorMidi)]).toEqual(meta);
});

it('offers another file when a MIDI contains no notes', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    ok: false, error: 'No score could be written from this file: the file has no notes.', parts: [],
  })));
  const onOpen = vi.fn();
  await act(async () => root.render(
    <I18nProvider><MidiImportDialog chordsWanted initial={{ name: 'empty.mid', data: 'TUlESQ==' }}
      onCancel={vi.fn()} onOpen={onOpen} /></I18nProvider>,
  ));
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('This MIDI file has no notes.');
  expect(button('Choose another')).toBeDefined();
  expect(button('Use as the score')?.disabled).toBe(true);
  expect(onOpen).not.toHaveBeenCalled();
});
