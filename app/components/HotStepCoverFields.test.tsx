import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { HotStepCoverFields, type HotStepCoverDraft } from './HotStepCoverFields';
import { MuLaCoverFields } from './MuLaCoverFields';
import { soundSourceStrings } from '../i18n/soundSource';

const mocks = vi.hoisted(() => ({ transcribe: vi.fn(), useI18n: vi.fn(() => ({ language: 'en' })) }));
vi.mock('../services/transcription', () => ({ transcribe: mocks.transcribe }));
vi.mock('../context/I18nContext', () => ({ useI18n: mocks.useI18n }));
vi.mock('../services/studioQueries', () => ({ useLibrarySongs: () => ({ data: [
  { id: 'old', title: 'Old track', audioUrl: '/old.wav' },
  { id: 'source', title: 'Source track', audioUrl: '/source.wav', generationParams: { abc: 'CDEF' } },
] }) }));

it('labels both cover selectors and their actions in Slovenian', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    mocks.useI18n.mockReturnValueOnce({ language: 'sl' });
    act(() => root.render(<HotStepCoverFields draft={{ original: '', abc: '' }} onChange={vi.fn()}
      ready={false} refresh={vi.fn()} controlClassName="" />));
    expect(host.querySelector('[role="combobox"]')?.getAttribute('aria-label')).toBe('Izvirna pesem');
    expect(host.textContent).toContain('Prepiši melodijo in akorde po posluhu');
    expect(host.textContent).toContain('Notni zapis priredbe (ABC)');
    expect(host.textContent).toContain('Namesti HOT-Step in uteži za priredbe');
    expect(host.textContent).not.toContain('Nekomercialni pogoji');
    expect(host.querySelector('a[href$="/MODEL_LICENSE"]')).toBeNull();
    mocks.useI18n.mockReturnValueOnce({ language: 'sl' });
    act(() => root.render(<MuLaCoverFields value="" onChange={vi.fn()} onInstall={vi.fn()}
      missingSoxr controlClassName="" />));
    expect(host.querySelector('[role="combobox"]')?.getAttribute('aria-label')).toBe('Izvirna pesem');
    expect(host.textContent).toContain('Namesti prevzorčevalnik');
    expect(host.textContent).not.toContain('Nekomercialni pogoji');
    expect(host.querySelector('a[href$="/MODEL_LICENSE"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    mocks.useI18n.mockReset();
    vi.unstubAllGlobals();
  }
});

it.each(['mulacover', 'hotstep-cover'])('%s shows imported audio before the library refreshes', async place => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const upload = vi.fn();
  vi.stubGlobal('fetch', upload);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  let current: HotStepCoverDraft;
  let replace: (draft: HotStepCoverDraft) => void;
  function Form() {
    const [draft, setDraft] = useState({ original: 'source', abc: 'CDEF' });
    current = draft;
    replace = setDraft;
    return place === 'mulacover'
      ? <MuLaCoverFields value={draft.original} onChange={(original, abc) => setDraft({ original, abc })}
          missingSoxr={false} onInstall={vi.fn()} controlClassName="" />
      : <HotStepCoverFields draft={draft} onChange={setDraft} ready refresh={vi.fn()} controlClassName="" />;
  }
  const switchTo = (source: string) => act(() => host.querySelector<HTMLButtonElement>(`[role="radio"][data-value="${source}"]`)!.click());
  const send = async (name: string, response: Response) => {
    upload.mockResolvedValueOnce(response);
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['audio'], name)] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(upload).toHaveBeenLastCalledWith(expect.stringContaining('/v1/library/import'), expect.objectContaining({ method: 'POST' }));
  };
  const imported = async (name: string, id: string, title: string) => {
    await send(name, Response.json({ id, title, metadata: { duration_seconds: 83 } }, { status: 201 }));
    expect(current).toEqual({ original: id, abc: '' });
    expect(host.textContent).toContain(title);
    expect(host.textContent).not.toContain(id);
    expect(host.textContent).toContain(`1:23 · ${soundSourceStrings.en.fromFile}`);
    expect(host.querySelector('[aria-label="' + soundSourceStrings.en.listen(title) + '"]')).not.toBeNull();
  };
  try {
    act(() => root.render(<Form />));
    switchTo('file');
    await imported('first.MP3', 'id-first', 'First import');
    act(() => replace({ original: '', abc: '' }));
    expect(host.textContent).not.toContain('First import');
    act(() => replace({ original: 'id-first', abc: '' }));
    expect(host.textContent).not.toContain('First import');

    await imported('second.wav', 'id-second', 'Second import');
    act(() => replace({ original: 'old', abc: '' }));
    expect(host.textContent).toContain('Old track');
    act(() => replace({ original: 'id-second', abc: '' }));
    expect(host.textContent).not.toContain('Second import');
    await send('third.flac', Response.json({ error: 'Import failed' }, { status: 500 }));
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(current!).toEqual({ original: 'id-second', abc: '' });
    act(() => [...host.querySelectorAll('button')].find(button => button.textContent === soundSourceStrings.en.retry)!.click());
    await imported('third.flac', 'id-third', 'Third import');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    switchTo('library');
    expect(host.textContent).toContain('Third import');
    act(() => host.querySelector<HTMLInputElement>('input[role="combobox"]')!.click());
    act(() => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent?.startsWith('Source track'))!.click());
    expect(current!).toEqual({ original: 'source', abc: 'CDEF' });
    switchTo('file');
    expect(host.textContent).toContain('Source track');
    expect(host.textContent).not.toContain('Third import');
  } finally {
    act(() => root.unmount());
    host.remove();
    localStorage.removeItem(`studio.soundSource.${place}`);
    vi.unstubAllGlobals();
  }
});

it('only uses the melody and chords heard from the currently selected original', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  const root = createRoot(host);
  let finishOld: (abc: string) => void = () => undefined;
  mocks.transcribe.mockImplementationOnce(() => new Promise<string>(resolve => { finishOld = resolve; }));
  mocks.transcribe.mockResolvedValueOnce('Melody and chords of the current track');

  function Form() {
    const [draft, setDraft] = useState<HotStepCoverDraft>({ original: '', abc: '' });
    return <HotStepCoverFields draft={draft} onChange={setDraft} ready refresh={() => undefined} controlClassName="" />;
  }
  document.body.append(host);
  const select = (title: string) => {
    act(() => host.querySelector<HTMLInputElement>('input[role="combobox"][aria-label="Original song"]')!.click());
    act(() => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent?.startsWith(title))!.click());
  };
  const hear = () => act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Hear melody and chords')!.click());
  try {
    await act(async () => root.render(<Form />));
    select('Old track');
    await hear();
    select('Source track');
    await hear();
    expect(mocks.transcribe).toHaveBeenLastCalledWith({ songId: 'source' }, false, expect.any(AbortSignal));
    await act(async () => finishOld('Stale score'));
    expect(host.querySelector('textarea')?.value).toBe('Melody and chords of the current track');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
