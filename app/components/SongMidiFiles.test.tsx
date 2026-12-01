import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../context/I18nContext';
import { apiUrl } from '../services/apiBase';
import { saveFile } from '../services/saveFile';
import { SongMidiFiles } from './SongMidiFiles';

vi.mock('../services/saveFile', () => ({ saveFile: vi.fn().mockResolvedValue('saved') }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const songId = 'song /1';
const partsUrl = '/v1/library/songs/song%20%2F1/midi/parts';
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.setItem('language', 'ru');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.removeItem('language');
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const mountListing = async (songTitle: string, listing: object) => {
  const fetcher = vi.fn(async () => Response.json(listing));
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(
    <I18nProvider><SongMidiFiles songId={songId} songTitle={songTitle} /></I18nProvider>,
  ));
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(apiUrl(partsUrl));
};

const scoreListing = (part: string) => ({
  score: {
    bpm: 92, meter: '4/4', key: 'Dm',
    files: [{ part, notes: 6, chords: 0, file_name: 'track - Part (from score).mid' }],
  },
  own: null,
});

const clickDownload = (label: string) => {
  const item = [...host.querySelectorAll('li')].find(row => row.textContent?.startsWith(label));
  const button = item?.querySelector('button');
  expect(button?.textContent).toBe('.mid');
  act(() => button!.click());
};

it.each([
  ['score', 'Вся партитура'],
  ['lead', 'Ведущая линия'],
  ['voice', 'Линия голоса'],
  ['chords', 'Аккорды'],
  ['bass', 'Неизвестная партия'],
])('localizes the %s score part without changing its download URL', async (part, label) => {
  await mountListing('Ночной поезд', scoreListing(part));
  clickDownload(label);
  expect(saveFile).toHaveBeenCalledExactlyOnceWith(`Ночной поезд - ${label}.mid`, { url: `${partsUrl}/${part}` });
});

it.each([
  ['edited', 'MIDI, правленный в MIDI-редакторе'],
  ['transcribed', 'Аудио в MIDI (оценка)'],
])('uses the own MIDI label for the %s origin', async (origin, label) => {
  await mountListing('Запись', { score: null, own: { origin, file_name: 'track - MIDI.mid' } });
  expect(host.textContent).toContain('Песня сделана без партитуры, поэтому MIDI из партитуры у неё нет.');
  clickDownload(label);
  expect(saveFile).toHaveBeenCalledExactlyOnceWith(`Запись - ${label}.mid`, { url: `${partsUrl}/own` });
});

it.each(['', '  '])('uses the localized untitled name for a blank title (%j)', async title => {
  await mountListing(title, scoreListing('lead'));
  clickDownload('Ведущая линия');
  expect(saveFile).toHaveBeenCalledExactlyOnceWith('Без названия - Ведущая линия.mid', { url: `${partsUrl}/lead` });
});

it('preserves a user-chosen MIDI- title apart from illegal filename characters', async () => {
  await mountListing('MIDI-Ночь: /\\ *?" <>|\u0007 {part} $&', scoreListing('lead'));
  clickDownload('Ведущая линия');
  expect(saveFile).toHaveBeenCalledExactlyOnceWith('MIDI-Ночь_ __ ___ ____ {part} $& - Ведущая линия.mid', { url: `${partsUrl}/lead` });
});

it('keeps the raw score diagnostic behind the closed Details toggle', async () => {
  const reason = 'Unexpected ABC token on line 4';
  await mountListing('Песня', { score: { error: reason }, own: null });

  const note = host.querySelector('[role="alert"]');
  expect(note?.querySelector('p')?.textContent).toBe('Партитуру песни не удалось прочитать.');
  expect(host.textContent).not.toContain(reason);
  const details = note?.querySelector<HTMLButtonElement>('button[aria-expanded="false"]');
  expect(details?.textContent).toBe('Подробнее');

  act(() => details!.click());
  expect(details?.getAttribute('aria-expanded')).toBe('true');
  expect(note?.textContent).toContain(reason);
});
