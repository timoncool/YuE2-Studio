import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { apiUrl } from '../../services/apiBase';
import * as person from '../../services/person';
import { SoundSource } from './SoundSource';

vi.mock('../../context/I18nContext', () => ({ useI18n: () => ({ language: 'en' }) }));
vi.mock('../LibrarySongPicker', () => ({
  LibrarySongPicker: () => null,
  useFinishedSongs: () => ({ songs: [], loaded: true, error: null }),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it.each(['status poll', 'refused start'])('uses the remaining microphone after a %s', async refresh => {
  vi.useFakeTimers();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const start = vi.fn();
  const remaining = { id: 'first-input', name: 'Built-in microphone' };
  const unplugged = { id: 'second-input', name: 'USB microphone' };
  let devices = [remaining, unplugged];
  let recording = refresh === 'status poll';
  const trusted = vi.spyOn(person, 'byPerson').mockReturnValue(true);
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, options) => {
    if (url === apiUrl('/v1/mic')) {
      return Response.json({ devices, recording, seconds: null, level: 0, full: false });
    }
    if (url === apiUrl('/v1/mic/start')) {
      const request = JSON.parse(String(options?.body));
      start(request);
      if (request.device === unplugged.id) return Response.json({ code: 'device_gone' }, { status: 409 });
      recording = true;
      return Response.json({ recording });
    }
    throw new Error(`Unexpected request: ${url}`);
  }));

  const record = () => {
    const button = [...host.querySelectorAll('button')].find(button => button.textContent === 'Record')!;
    act(() => button.click());
    return act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  };

  try {
    await act(async () => root.render(<SoundSource place="r7-mic" label="Reference"
      sources={['mic']} value={null} onChange={vi.fn()} />));
    act(() => host.querySelector<HTMLButtonElement>('[role=combobox]')!.click());
    const option = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(option => option.textContent === unplugged.name)!;
    act(() => option.click());

    devices = [remaining];
    recording = false;
    if (refresh === 'status poll') {
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    } else {
      await record();
      expect(start).toHaveBeenCalledExactlyOnceWith({ device: unplugged.id });
      start.mockClear();
    }

    const selector = host.querySelector('[role=combobox]');
    const notice = [...host.querySelectorAll('[role=status]')].map(status => status.textContent).join(' ');
    await record();
    expect(start).toHaveBeenCalledExactlyOnceWith({ device: remaining.id });
    expect(selector).toBeNull();
    expect(notice).toContain(`Now using “${remaining.name}”.`);
  } finally {
    act(() => root.unmount());
    host.remove();
    trusted.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
