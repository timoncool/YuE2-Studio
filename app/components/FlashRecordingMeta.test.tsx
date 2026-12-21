import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DatasetItem } from '../services/training';
import { FlashRecordingMeta } from './FlashRecordingMeta';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en' }) }));

const meta = { bpm: 101, language: 'ru', timesignature: '4/4', keyscale: 'C major', abc: 'X:1\nK:C\nCDEF|' };
const item: DatasetItem = {
  id: 'track', title: 'Song', artist: '', lyrics_source: '', style: 'pop', lyrics: '', instrumental: true,
  file: 'track.wav', seconds: 10, source: 'track.wav', lyrics_state: 'done', style_state: 'done', flash_meta: meta,
};
const changed = vi.fn();
const refresh = vi.fn();
const failed = vi.fn();
const request = vi.fn<typeof fetch>();
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;

const render = (song = item, disabled = false) => act(async () => {
  root.render(<FlashRecordingMeta key={song.id} datasetId="set" item={song} disabled={disabled}
    label="" control="" outline="" onChanged={changed} onRefresh={refresh} onError={failed} />);
});
const field = (name: keyof typeof meta) => host.querySelector<HTMLInputElement | HTMLTextAreaElement>('[name="' + name + '"]')!;
const enter = (name: keyof typeof meta, value: string) => act(async () => {
  const input = field(name);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const button = () => host.querySelector('button')!;
const save = () => act(async () => button().click());
const patch = () => JSON.parse(String(request.mock.lastCall![1]?.body));

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', request);
  request.mockImplementation(async () => Response.json({ id: 'set', items: [item] }));
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await render();
  expect(host.querySelector('details')!.open).toBe(false);
  await act(async () => host.querySelector('summary')!.click());
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('shows 101 BPM and explicitly replaces only the full Flash block', async () => {
  expect(host.querySelector('summary')!.textContent).toContain('101 BPM');
  expect(field('bpm').value).toBe('101');
  expect(button().type).toBe('button');
  await enter('language', 'eng');
  expect(request).not.toHaveBeenCalled();
  await save();
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith('/v1/training/datasets/set/items/track', expect.objectContaining({ method: 'PATCH' }));
  expect(patch()).toEqual({ flash_meta: { ...meta, language: 'eng' } });
  expect(meta.language).toBe('ru');
  expect(changed).toHaveBeenCalledWith({ id: 'set', items: [item] });
  expect(refresh).not.toHaveBeenCalled();
});

it.each(['A♭ minor', 'Ab MAJOR', 'f♯ minor'])('preserves the supported key %s when editing only tempo', async keyscale => {
  await render({ ...item, flash_meta: { ...meta, keyscale } });
  await enter('bpm', '102');
  await save();
  expect(patch()).toEqual({ flash_meta: { ...meta, keyscale, bpm: 102 } });
});

it('limits the meter denominator to a positive u32', async () => {
  await enter('timesignature', '4/4294967296');
  expect(button().disabled).toBe(true);
  await save();
  expect(request).not.toHaveBeenCalled();
  await enter('timesignature', '4/4294967295');
  await save();
  expect(patch().flash_meta.timesignature).toBe('4/4294967295');
});

it('keeps edits during preparation and includes refreshed BPM even when the block was absent', async () => {
  await render({ ...item, flash_meta: undefined });
  expect(field('bpm').value).toBe('');
  await enter('abc', 'X:2\nK:D\nD\tE|');
  await render(item, true);
  expect(field('abc').disabled).toBe(true);
  expect(button().disabled).toBe(true);
  await save();
  expect(request).not.toHaveBeenCalled();
  await render();
  await save();
  expect(patch()).toEqual({ flash_meta: { ...meta, abc: 'X:2\nK:D\nD\tE|' } });
});

it('clears every field, accepts an omitted response block and renders null BPM blank', async () => {
  for (const name of Object.keys(meta) as (keyof typeof meta)[]) await enter(name, '');
  request.mockResolvedValueOnce(Response.json({ id: 'set', items: [{ ...item, flash_meta: undefined }] }));
  await save();
  expect(patch()).toEqual({ flash_meta: { bpm: null, language: '', keyscale: '', timesignature: '', abc: '' } });
  expect(failed).not.toHaveBeenCalled();
  await render({ ...item, flash_meta: { ...meta, bpm: null } });
  expect(field('bpm').value).toBe('');
});

it('retains the draft on 400 and allows correction and retry', async () => {
  request.mockResolvedValueOnce(Response.json({ error: 'Unknown language' }, { status: 400 }));
  await enter('language', 'zz');
  await save();
  expect(failed).toHaveBeenCalledWith('Unknown language');
  expect(field('language').value).toBe('zz');
  await enter('language', 'en');
  await save();
  expect(patch().flash_meta.language).toBe('en');
  expect(changed).toHaveBeenCalledTimes(1);
});

it('locks during save and refreshes instead of applying a late response after switching recordings', async () => {
  let finish!: (value: Response) => void;
  request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await enter('keyscale', 'Bb minor');
  await save();
  await save();
  expect(request).toHaveBeenCalledTimes(1);
  await render({ ...item, id: 'next' });
  expect(field('keyscale').value).toBe('C major');
  await enter('language', 'en');
  expect(refresh).not.toHaveBeenCalled();
  const saved = { ...item, flash_meta: { ...meta, keyscale: 'Bb minor' } };
  await act(async () => finish(Response.json({ id: 'set', items: [saved] })));
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(changed).not.toHaveBeenCalled();
  expect(failed).not.toHaveBeenCalled();
  expect(field('language').value).toBe('en');
  await render(saved);
  await enter('bpm', '102');
  await save();
  expect(patch()).toEqual({ flash_meta: { ...saved.flash_meta, bpm: 102 } });
});

it('locks A across A → B → A until the full-block PATCH and refresh finish', async () => {
  let finish!: (response: Response) => void;
  let refreshed!: () => void;
  request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  refresh.mockReturnValueOnce(new Promise<void>(resolve => { refreshed = resolve; }));
  await enter('keyscale', 'Bb minor');
  await save();
  await render({ ...item, id: 'other' });
  expect(field('bpm').disabled).toBe(false);
  await render(item);
  expect(field('bpm').disabled).toBe(true);
  const saved = { ...item, flash_meta: { ...meta, keyscale: 'Bb minor' } };
  await act(async () => finish(Response.json({ id: 'set', items: [saved] })));
  expect(refresh).toHaveBeenCalledOnce();
  expect(changed).not.toHaveBeenCalled();
  expect(field('bpm').disabled).toBe(true);
  await save();
  expect(request).toHaveBeenCalledOnce();
  await render(saved);
  await act(async () => refreshed());
  expect(field('bpm').disabled).toBe(false);
  await enter('bpm', '102');
  await save();
  expect(request).toHaveBeenCalledTimes(2);
  expect(patch().flash_meta).toEqual({ ...saved.flash_meta, bpm: 102 });
});

it('rejects invalid formats, markers, controls and excessive UTF-8 bytes, allowing boundary values', async () => {
  const abc = 'я'.repeat(32768);
  const cases: [keyof typeof meta, string[], string][] = [
    ['bpm', ['0', '-1', '1.2', '1e2', '4294967296'], '4294967295'],
    ['language', ['r', 'english', 'r1', 'en\t'], 'en'],
    ['keyscale', ['H major', 'C', 'Ab minor<|'], 'F# minor'],
    ['timesignature', ['5/4', '3/0', '4/12345678901'], '6/1234567890'],
    ['abc', ['X:1\n<|x', '<abc>', '</abc>', 'A\x00', 'B\x7f', abc + 'x'], abc],
  ];
  for (const [name, invalid, valid] of cases) {
    for (const value of invalid) {
      await enter(name, value);
      expect(field(name).getAttribute('aria-invalid')).toBe('true');
      expect(button().disabled).toBe(true);
    }
    await enter(name, valid);
    expect(button().disabled).toBe(false);
  }
  await save();
  expect(patch().flash_meta).toEqual({ bpm: 4294967295, language: 'en', timesignature: '6/1234567890', keyscale: 'F# minor', abc });
});
