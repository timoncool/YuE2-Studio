import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { apiUrl } from '../services/apiBase';
import { AceDitSwitcher } from './AceDitSwitcher';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it.each([0, 100])('keeps the installed DiT after a download with a %d ms install response delay', async (responseDelay) => {
  vi.useFakeTimers();
  const defaultDit = 'acestep-v15-xl-turbo-Q4_K_M.gguf';
  const installedDit = 'acestep-v15-xl-turbo-Q6_K.gguf';
  const missingDit = 'acestep-v15-xl-turbo-Q8_0.gguf';
  let started = false;
  let finished = false;
  const fetchDit = vi.fn(async (url: string, options?: RequestInit) => {
    if (url === apiUrl('/v1/ace/dits/install') && options?.method === 'POST') {
      started = true;
      if (responseDelay) await new Promise<void>(resolve => window.setTimeout(resolve, responseDelay));
      return Response.json({});
    }
    if (url === apiUrl('/v1/ace/dits') && !options?.method) {
      return Response.json({ dits: [
        { file: defaultDit, bytes: 100, installed: true },
        { file: installedDit, bytes: 100, installed: true },
        { file: missingDit, bytes: 100, installed: finished, download: started ? {
          downloaded_bytes: finished ? 100 : 25, total_bytes: 100, done: finished,
        } : null },
      ] });
    }
    throw new Error(`Unexpected request: ${options?.method} ${url}`);
  });
  vi.stubGlobal('fetch', fetchDit);
  const host = document.createElement('div');
  const root = createRoot(host);
  const onChange = vi.fn();
  const quantButton = (quant: string) => [...host.querySelectorAll('button')]
    .find(button => button.textContent?.startsWith(quant))!;
  try {
    await act(async () => root.render(<AceDitSwitcher setDit={defaultDit} value="" onChange={onChange} />));
    await act(async () => host.querySelector('button')!.click());
    await act(async () => quantButton('Q8').click());
    expect(fetchDit).toHaveBeenCalledWith(apiUrl('/v1/ace/dits/install'), expect.objectContaining({
      method: 'POST', body: JSON.stringify({ file: missingDit }),
    }));

    await act(async () => host.querySelector('button')!.click());
    await act(async () => quantButton('Q6').click());
    expect(onChange.mock.calls).toEqual([[installedDit]]);

    await act(async () => { await vi.advanceTimersByTimeAsync(responseDelay); });
    expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('25');

    finished = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
    expect(onChange.mock.calls).toEqual([[installedDit]]);
    expect(fetchDit.mock.calls.filter(([, options]) => options?.method).map(([, options]) => options?.method)).toEqual(['POST']);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
