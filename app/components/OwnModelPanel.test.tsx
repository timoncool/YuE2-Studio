import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { OwnModelPanel } from './OwnModelPanel';
import { MUSIC_CATALOGUE_CHANGED } from '../services/nativeMusicProfiles';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key, language: 'en' }),
}));

it('refreshes fine-tunes in an open panel and ignores the previous catalogue response', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  let complete!: (response: Response) => void;
  const first = new Promise<Response>(resolve => { complete = resolve; });
  const empty = { files: [], selected: null, folder: 'own', missing: false };
  const model = { id: 'ftw', name: { en: 'Ruach FTW' }, files: [
    { quant: 'Q8_0', file: 'ftw.gguf', bytes: 4880144704, installed: false },
  ] };
  const fetcher = vi.fn().mockReturnValueOnce(first)
    .mockResolvedValueOnce(Response.json({ ...empty, community: [model] }))
    .mockResolvedValueOnce(Response.json({ error: 'unavailable' }, { status: 409 }));
  vi.stubGlobal('fetch', fetcher);
  try {
    await act(async () => root.render(<OwnModelPanel />));
    await act(async () => { window.dispatchEvent(new Event(MUSIC_CATALOGUE_CHANGED)); });
    await act(async () => { complete(Response.json(empty)); });
    await act(async () => host.querySelector<HTMLInputElement>('input[role="combobox"]')!.click());
    const choice = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent?.includes('Ruach FTW'));
    expect(choice?.textContent).toContain('Q8_0');
    await act(async () => choice!.click());
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls[2][1].method).toBe('PUT');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
