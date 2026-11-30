import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { NativeModelSetPicker } from './NativeModelSetPicker';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));
vi.mock('../services/studioQueries', () => ({ useStudioConnection: () => ({ offline: false, failedPolls: 0 }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it.each([false, true])('only shows a note for an HTTP install failure (network error: %s)', async (network) => {
  const fetchInstall = vi.fn(async () => {
    if (network) throw new TypeError('Failed to fetch');
    return Response.json({ error: 'Not enough disk space' }, { status: 409 });
  });
  vi.stubGlobal('fetch', fetchInstall);
  const host = document.createElement('div');
  const root = createRoot(host);
  const selected = { id: 'light', label: 'Light', total_bytes: 1, ready: false, missing: ['backbone'] };
  try {
    await act(async () => root.render(<NativeModelSetPicker engine="acestep-cpp" name="ACE-Step" engineInstalled
      profiles={[selected]} selected={selected} onSelect={vi.fn()} onChanged={vi.fn()} />));
    await act(async () => host.querySelector('button')!.click());
    expect(fetchInstall).toHaveBeenCalledTimes(1);
    const note = host.querySelector('[role="alert"]');
    if (network) {
      expect(note).toBeNull();
    } else {
      expect(note?.textContent).toContain('Could not download the set');
      expect(note?.textContent).not.toContain('Diagnostics');
      expect(note?.textContent).not.toContain('Not enough disk space');
      await act(async () => [...note!.querySelectorAll('button')].find(button => button.textContent === 'Details')!.click());
      expect(note?.textContent).toContain('Not enough disk space');
    }
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
