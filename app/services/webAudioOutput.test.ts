import { afterEach, describe, expect, it, vi } from 'vitest';
import { isWebKitGtk, webAudioOutputHeardFor } from './webAudioOutput';

// what the engines say about themselves
const WEBKITGTK = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const WEBKITGTK_VERSIONED = 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/2.52 Safari/605.1.15';
const WEBVIEW2 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0';
const WKWEBVIEW = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const CHROME_LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36';
const FIREFOX_LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';

describe('telling WebKitGTK from the other engines', () => {
  it('knows the Linux window', () => {
    expect(isWebKitGtk(WEBKITGTK)).toBe(true);
    expect(isWebKitGtk(WEBKITGTK_VERSIONED)).toBe(true);
  });

  it('keeps Linux DOM emulators on the regular media element path', () => {
    const happyDom = 'Mozilla/5.0 (X11; Linux x64) AppleWebKit/537.36 (KHTML, like Gecko) HappyDOM/21.0.4';
    const jsdom = 'Mozilla/5.0 (linux) AppleWebKit/537.36 (KHTML, like Gecko) jsdom/26.1.0';
    for (const agent of [happyDom, jsdom]) {
      expect(isWebKitGtk(agent)).toBe(false);
      expect(webAudioOutputHeardFor('auto', agent)).toBe(true);
    }
  });

  it('leaves WebView2, WKWebView, Chromium, Android and Firefox alone', () => {
    for (const agent of [WEBVIEW2, WKWEBVIEW, CHROME_LINUX, ANDROID, FIREFOX_LINUX]) expect(isWebKitGtk(agent)).toBe(false);
  });
});

describe('what a choice means', () => {
  it('auto plays through Web Audio everywhere but WebKitGTK', () => {
    expect(webAudioOutputHeardFor('auto', WEBKITGTK)).toBe(false);
    expect(webAudioOutputHeardFor('auto', WEBVIEW2)).toBe(true);
    expect(webAudioOutputHeardFor('auto', WKWEBVIEW)).toBe(true);
  });

  it('on and off are kept whatever the engine', () => {
    expect(webAudioOutputHeardFor('on', WEBKITGTK)).toBe(true);
    expect(webAudioOutputHeardFor('off', WEBVIEW2)).toBe(false);
  });
});

describe('the choice over reloads', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    vi.resetModules();
  });

  const load = async (agent: string) => {
    vi.resetModules();
    vi.stubGlobal('navigator', { ...navigator, userAgent: agent });
    return import('./webAudioOutput');
  };

  it('is decided when the window opens, and a change waits for the next one', async () => {
    const output = await load(WEBKITGTK);
    expect(output.webAudioOutputHeard()).toBe(false);
    expect(output.webAudioOutputPending()).toBe(false);
    const told = vi.fn();
    output.onWebAudioOutput(told);
    output.setWebAudioOutputChoice('on');
    expect(told).toHaveBeenCalledTimes(1);
    // this window keeps playing as it started
    expect(output.webAudioOutputHeard()).toBe(false);
    expect(output.webAudioOutputPending()).toBe(true);
    expect(output.webAudioOutputReport()).toEqual({ choice: 'on', heard: false, webkitgtk: true, reload_pending: true });
    // the next window plays through Web Audio
    const reloaded = await load(WEBKITGTK);
    expect(reloaded.webAudioOutputHeard()).toBe(true);
    expect(reloaded.webAudioOutputPending()).toBe(false);
  });

  it('going back to auto forgets the choice', async () => {
    localStorage.setItem('studio:web-audio-output', 'on');
    const output = await load(WEBKITGTK);
    expect(output.webAudioOutputHeard()).toBe(true);
    output.setWebAudioOutputChoice('auto');
    expect(localStorage.getItem('studio:web-audio-output')).toBeNull();
    expect(output.webAudioOutputPending()).toBe(true);
  });

  it('ignores a value it does not know', async () => {
    localStorage.setItem('studio:web-audio-output', 'loud');
    const output = await load(WEBKITGTK);
    expect(output.webAudioOutputChoice()).toBe('auto');
    expect(() => output.setWebAudioOutputChoice('loud' as never)).toThrow();
  });

  it('remembers the last equivalent choice, even across multiple pending changes', async () => {
    const output = await load(WEBVIEW2);
    output.setWebAudioOutputChoice('on');
    output.setWebAudioOutputChoice('off');
    expect(output.webAudioOutputCancelChoice()).toBe('on');
    output.setWebAudioOutputChoice('auto');
    output.setWebAudioOutputChoice('off');
    expect(output.webAudioOutputCancelChoice()).toBe('auto');
    expect(output.webAudioOutputHeard()).toBe(true);
  });

  it('does not announce a write that storage silently discarded', async () => {
    const output = await load(WEBKITGTK);
    const listener = vi.fn();
    output.onWebAudioOutput(listener);
    vi.stubGlobal('localStorage', { setItem: vi.fn(), getItem: () => null });
    expect(() => output.setWebAudioOutputChoice('on')).toThrow(/not saved/);
    expect(listener).not.toHaveBeenCalled();
    expect(output.webAudioOutputPending()).toBe(false);
  });
});
