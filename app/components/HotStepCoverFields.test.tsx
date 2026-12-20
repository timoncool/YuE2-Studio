import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { HotStepCoverFields, type HotStepCoverDraft } from './HotStepCoverFields';
import { MuLaCoverFields } from './MuLaCoverFields';

const mocks = vi.hoisted(() => ({ transcribe: vi.fn(), useI18n: vi.fn(() => ({ language: 'en' })) }));
vi.mock('../services/transcription', () => ({ transcribe: mocks.transcribe }));
vi.mock('../context/I18nContext', () => ({ useI18n: mocks.useI18n }));
vi.mock('../services/studioQueries', () => ({ useLibrarySongs: () => ({ data: [
  { id: 'old', title: 'Old track', audioUrl: '/old.wav' },
  { id: 'source', title: 'Source track', audioUrl: '/source.wav' },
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
