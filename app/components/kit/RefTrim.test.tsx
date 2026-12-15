import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { soundSourceStrings } from '../../i18n/soundSource';
import { RefTrim } from './RefTrim';

vi.mock('../../context/I18nContext', () => ({ useI18n: () => ({ language: 'en' }) }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it('releases a playing trim when the source changes, preserves mute and ignores the old play result', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const onApply = vi.fn();
  const text = soundSourceStrings.en;
  const request = vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4])));
  const players: TestAudio[] = [];
  let rejectOld = (_error: Error) => {};
  class TestAudio {
    currentTime = 0;
    volume = 1;
    onended: (() => void) | null = null;
    ontimeupdate: (() => void) | null = null;
    pause = vi.fn();
    play = vi.fn(() => this.url === '/old' ? new Promise<void>((_, reject) => { rejectOld = reject; }) : Promise.resolve());
    constructor(readonly url: string) { players.push(this); }
  }
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('Audio', TestAudio);
  vi.stubGlobal('AudioContext', class {
    async decodeAudioData() { return { duration: 8, getChannelData: () => new Float32Array(160).fill(0.5) }; }
    async close() {}
  });
  const key = 'studio.previewVolume';
  const saved = localStorage.getItem(key);
  localStorage.removeItem(key);
  const render = (url: string) => act(async () => root.render(<RefTrim url={url} busy={false} onApply={onApply} />));
  const listen = () => host.querySelector<HTMLButtonElement>(`button[aria-label="${text.trimListen}"]`)!;
  const volume = () => [...host.querySelectorAll<HTMLInputElement>('input')].at(-1)!;

  try {
    await render('/old');
    act(() => listen().click());
    expect(players[0].volume).toBe(0.5);
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setValue.call(volume(), '0');
      volume().dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(players[0].volume).toBe(0);
    expect(players[0].play).toHaveBeenCalledOnce();

    await render('/new');
    expect(players[0].pause).toHaveBeenCalledOnce();
    expect(players[0].onended).toBeNull();
    expect(players[0].ontimeupdate).toBeNull();
    await act(async () => { rejectOld(new Error('The old playback was stopped')); });
    act(() => listen().click());
    expect(players[1].url).toBe('/new');
    expect(players[1].volume).toBe(0);
    expect(players[1].play).toHaveBeenCalledOnce();
    expect(request.mock.calls).toEqual([['/old'], ['/new']]);
    const apply = [...host.querySelectorAll('button')].find(button => button.textContent === text.trimApply)!;
    act(() => apply.click());
    expect(onApply).toHaveBeenCalledExactlyOnceWith(0, 8);
  } finally {
    act(() => root.unmount());
    if (saved === null) localStorage.removeItem(key);
    else localStorage.setItem(key, saved);
    vi.unstubAllGlobals();
  }
});
