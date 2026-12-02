import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../context/I18nContext';
import { apiUrl } from '../services/apiBase';
import { saveFile } from '../services/saveFile';
import { SongMidiFiles } from './SongMidiFiles';

vi.mock(import('../services/saveFile'), async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, saveFile: vi.fn(actual.saveFile) };
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const songId = 'song /1';
const songUrl = '/v1/library/songs/song%20%2F1';
const partsUrl = `${songUrl}/midi/parts`;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.setItem('language', 'ru');
  vi.stubGlobal('__TAURI__', {});
  vi.mocked(saveFile).mockReset().mockResolvedValue('saved');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.removeItem('language');
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const mountListing = async (songTitle: string | null, listing: object, download?: Response) => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ ...listing, title: songTitle }));
  if (download) fetcher.mockResolvedValueOnce(download);
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(
    <I18nProvider><SongMidiFiles songId={songId} /></I18nProvider>,
  ));
  expect(fetcher.mock.calls).toEqual([[apiUrl(partsUrl)]]);
  return fetcher;
};

const scoreListing = (part: string) => ({
  score: {
    bpm: 92, meter: '4/4', key: 'Dm',
    files: [{ part, notes: 6, chords: 0, file_name: 'track - Part (from score).mid' }],
  },
  own: null,
});

const clickDownload = async (label: string) => {
  const item = [...host.querySelectorAll('li')].find(row => row.textContent?.startsWith(label));
  const button = item?.querySelector('button');
  expect(button?.textContent).toBe('.mid');
  await act(async () => button!.click());
};

it.each([
  ['score', 'Вся партитура'],
  ['lead', 'Ведущая линия'],
  ['voice', 'Линия голоса'],
  ['chords', 'Аккорды'],
  ['bass', 'Неизвестная партия'],
])('localizes the %s score part without changing its download URL', async (part, label) => {
  await mountListing('Ночной поезд', scoreListing(part));
  await clickDownload(label);
  expect(saveFile).toHaveBeenCalledExactlyOnceWith(`Ночной поезд - ${label} (из партитуры).mid`, { url: `${partsUrl}/${part}` });
});

it.each([
  ['edited', 'MIDI, правленный в MIDI-редакторе'],
  ['transcribed', 'Аудио в MIDI (оценка)'],
])('uses the own MIDI label for the %s origin', async (origin, label) => {
  await mountListing('Запись', { score: null, own: { origin, file_name: 'track - MIDI.mid' } });
  expect(host.textContent).toContain('Песня сделана без партитуры, поэтому MIDI из партитуры у неё нет.');
  await clickDownload(label);
  expect(saveFile).toHaveBeenCalledExactlyOnceWith(`Запись - ${label}.mid`, { url: `${partsUrl}/own` });
});

it.each(['', '  '])('uses the localized untitled name for a blank title (%j)', async title => {
  await mountListing(title, scoreListing('lead'));
  await clickDownload('Ведущая линия');
  expect(saveFile).toHaveBeenCalledExactlyOnceWith('Без названия - Ведущая линия (из партитуры).mid', { url: `${partsUrl}/lead` });
});

it('preserves a user-chosen MIDI- title apart from illegal filename characters', async () => {
  await mountListing('MIDI-Ночь: /\\ *?" <>|\u0007 {part} $&', scoreListing('lead'));
  await clickDownload('Ведущая линия');
  expect(saveFile).toHaveBeenCalledExactlyOnceWith('MIDI-Ночь_ __ ___ ____ {part} $& - Ведущая линия (из партитуры).mid', { url: `${partsUrl}/lead` });
});

it.each([
  { crossingBoundary: '', unusedUnits: 0 },
  { crossingBoundary: '🎵', unusedUnits: 1 },
])('limits Windows filenames without cutting the origin label or a Unicode pair ($crossingBoundary)', async ({ crossingBoundary, unusedUnits }) => {
  localStorage.setItem('language', 'en');
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  const label = 'MIDI edited in the MIDI editor';
  const suffix = ` - ${label}.mid`;
  const retainedTitle = 'A'.repeat(255 - suffix.length - unusedUnits);
  const longTitle = `${retainedTitle}${crossingBoundary}`.padEnd(230, 'A');
  await mountListing(longTitle, { score: null, own: { origin: 'edited', file_name: 'track - MIDI (edited).mid' } });

  await clickDownload(label);

  expect(saveFile).toHaveBeenCalledExactlyOnceWith(`${retainedTitle}${suffix}`, { url: `${partsUrl}/own` });
});

it('fits the full localized suffix within the Linux desktop filename byte limit', async () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Linux x86_64');
  await mountListing('Я'.repeat(105), scoreListing('lead'));

  await clickDownload('Ведущая линия');

  const name = `${'Я'.repeat(98)} - Ведущая линия (из партитуры).mid`;
  expect(saveFile).toHaveBeenCalledExactlyOnceWith(name, { url: `${partsUrl}/lead` });
  expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(255);
});

it('uses one current library title for multiple desktop saves without fetching song details again', async () => {
  const listing = scoreListing('lead');
  listing.score.files[0].file_name = 'Старое название - Lead (from score).mid';
  listing.score.files.push({ part: 'chords', notes: 0, chords: 2, file_name: 'Старое название - Chords (from score).mid' });
  const fetcher = await mountListing('Новое название', listing);

  await clickDownload('Ведущая линия');
  await clickDownload('Аккорды');

  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(vi.mocked(saveFile).mock.calls).toEqual([
    ['Новое название - Ведущая линия (из партитуры).mid', { url: `${partsUrl}/lead` }],
    ['Новое название - Аккорды (из партитуры).mid', { url: `${partsUrl}/chords` }],
  ]);
});

it.each([
  { scenario: 'short title', title: 'Ночной поезд', expectedTitle: 'Ночной поезд' },
  { scenario: 'long Cyrillic title', title: 'Я'.repeat(112), expectedTitle: 'Я'.repeat(98) },
  { scenario: 'four-byte character at the limit', title: `${'Я'.repeat(98)}🎵`, expectedTitle: 'Я'.repeat(98) },
])('downloads the original MIDI bytes under a localized filename that fits ($scenario)', async ({ title, expectedTitle }) => {
  vi.stubGlobal('__TAURI__', undefined);
  vi.mocked(saveFile).mockReset();
  const bytes = new Uint8Array([0x4d, 0x54, 0x68, 0x64]);
  const response = new Response(bytes, { headers: {
    'Content-Disposition': 'attachment; filename="track - Lead (from score).mid"',
    'Content-Type': 'audio/midi',
  } });
  const fetcher = await mountListing(title, scoreListing('lead'), response);
  const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:midi');
  const revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = createObjectURL;
    static revokeObjectURL = revokeObjectURL;
  });
  const download = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    download(this.href, this.download);
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

  await clickDownload('Ведущая линия');

  expect(fetcher.mock.calls).toEqual([[apiUrl(partsUrl)], [apiUrl(`${partsUrl}/lead`)]]);
  const expectedName = `${expectedTitle} - Ведущая линия (из партитуры).mid`;
  expect(download).toHaveBeenCalledExactlyOnceWith('blob:midi', expectedName);
  expect(new TextEncoder().encode(expectedName).length).toBeLessThanOrEqual(255);
  expect(createObjectURL).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'audio/midi' }));
  const [[blob]] = createObjectURL.mock.calls;
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
  vi.advanceTimersByTime(60_000);
  expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:midi');
});

it.each([
  ['transcribed', 'Аудио в MIDI (оценка)', 'edited', 'MIDI, правленный в MIDI-редакторе'],
  ['edited', 'MIDI, правленный в MIDI-редакторе', 'transcribed', 'Аудио в MIDI (оценка)'],
  ['edited', 'MIDI, правленный в MIDI-редакторе', null, 'MIDI'],
] as const)('names browser MIDI bytes with the delivered origin when the listing said %s', async (listed, button, delivered, label) => {
  vi.stubGlobal('__TAURI__', undefined);
  const response = new Response('delivered MIDI', { headers: delivered ? { 'X-Midi-Origin': delivered } : {} });
  await mountListing('Запись', { score: null, own: { origin: listed } }, response);

  await clickDownload(button);

  expect(saveFile).toHaveBeenCalledExactlyOnceWith(`Запись - ${label}.mid`, { blob: expect.anything() });
  const [, source] = vi.mocked(saveFile).mock.calls[0];
  expect('blob' in source && await source.blob.text()).toBe('delivered MIDI');
});

it('shows a localized failure rather than downloading a failed browser response', async () => {
  vi.stubGlobal('__TAURI__', undefined);
  await mountListing('Песня', scoreListing('lead'), new Response('Not found', { status: 404 }));

  await clickDownload('Ведущая линия');

  expect(saveFile).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Не удалось сохранить файл');
  expect(host.textContent).not.toContain('HTTP 404');
});

it('keeps the raw score diagnostic behind the closed Details toggle', async () => {
  const reason = 'Unexpected ABC token on line 4';
  await mountListing(null, { score: { error: reason }, own: null });

  const note = host.querySelector('[role="alert"]');
  expect(note?.querySelector('p')?.textContent).toBe('Партитуру песни не удалось прочитать.');
  expect(host.textContent).not.toContain(reason);
  const details = note?.querySelector<HTMLButtonElement>('button[aria-expanded="false"]');
  expect(details?.textContent).toBe('Подробнее');

  act(() => details!.click());
  expect(details?.getAttribute('aria-expanded')).toBe('true');
  expect(note?.textContent).toContain(reason);
});

it.each([
  { score: null },
  { score: { bpm: 92, meter: '4/4', key: 'Dm', files: [] } },
])('does not fetch the title when there is no MIDI to save (%j)', async ({ score }) => {
  await mountListing(null, { score, own: null });

  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector('button')).toBeNull();
});
