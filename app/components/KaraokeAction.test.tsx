import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '../context/I18nContext';
import { toolResultStrings } from '../i18n/toolResult';
import type { Song } from '../types';
import { KaraokeAction } from './KaraokeAction';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const song = { id: 's1', title: 'Harbour', style: '', lyrics: 'La la la', tags: [], duration: '1:00', audioUrl: '/a.flac', createdAt: new Date(0) } as unknown as Song;
const ready = { enabled: true, ready: true, provider: 'parakeet', set: { bytes: 600 * 1024 * 1024, ready: true } };
const noRecogniserHint = 'No recogniser is chosen. Pick one in Settings, under Models.';

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
let status: Record<string, unknown>;
let calls: { url: string; method: string; body: unknown }[];
let answers: Record<string, () => Response | Promise<Response>>;

beforeEach(() => {
  localStorage.setItem('language', 'en');
  status = ready;
  calls = [];
  answers = {};
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url === '/v1/karaoke/status' && method === 'GET') return Response.json(status);
    const answer = answers[`${method} ${url}`];
    return answer ? answer() : new Response('{}', { status: 404 });
  }));
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  client.clear();
  localStorage.removeItem('language');
  vi.unstubAllGlobals();
});

async function show(target: Song = song, props: Partial<React.ComponentProps<typeof KaraokeAction>> = {}) {
  await act(async () => root.render(
    <QueryClientProvider client={client}><I18nProvider><KaraokeAction song={target} {...props} /></I18nProvider></QueryClientProvider>,
  ));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

const buttons = () => [...host.querySelectorAll('button')].map(button => button.textContent);
const press = async (label: string) => {
  const button = [...host.querySelectorAll('button')].find(entry => entry.textContent?.includes(label));
  if (!button) throw new Error(`no button "${label}" among ${JSON.stringify(buttons())}`);
  await act(async () => { button.click(); await new Promise(resolve => setTimeout(resolve, 0)); });
};
const sent = (url: string, method = 'POST') => calls.filter(call => call.url === url && call.method === method);

describe('the karaoke action by the state of the recogniser', () => {
  it('offers to turn karaoke on when it is off', async () => {
    status = { ...ready, enabled: false };
    answers['PUT /v1/karaoke/status'] = () => Response.json({});
    await show();
    expect(buttons()).toEqual(['Turn on karaoke']);
    await press('Turn on karaoke');
    expect(sent('/v1/karaoke/status', 'PUT')[0].body).toEqual({ enabled: true });
  });

  it.each([
    ['no recogniser', { provider: 'none', ready: false }],
    ['OpenRouter without a key', { provider: 'open_router', ready: false }],
  ])('opens the karaoke settings when there is %s', async (_name, change) => {
    status = { ...ready, ...change };
    const opened = vi.fn();
    const done = vi.fn();
    const changed = vi.fn();
    window.addEventListener('yue:open-settings', opened);
    try {
      await show(song, { onDone: done, onSongChange: changed });
      if (change.provider === 'none') expect(host.textContent).toContain(noRecogniserHint);
      else expect(host.textContent).not.toContain(noRecogniserHint);
      expect(buttons()).toEqual(['Open settings']);
      await press('Open settings');
      expect(opened).toHaveBeenCalledTimes(1);
      expect((opened.mock.calls[0][0] as CustomEvent).detail).toBe('models:karaoke');
      expect(calls.filter(call => call.method !== 'GET')).toEqual([]);
      expect(done).not.toHaveBeenCalled();
      expect(changed).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('yue:open-settings', opened);
    }
  });

  it('downloads a local recogniser that is not on disk, the size on the button', async () => {
    status = { ...ready, provider: 'whisper', ready: false, set: { bytes: 600 * 1024 * 1024, ready: false } };
    answers['POST /v1/karaoke/install'] = () => Response.json({});
    await show();
    expect(buttons()).toEqual(['Download the recogniser · 600 MB']);
    await press('Download the recogniser');
    expect(sent('/v1/karaoke/install')[0].body).toEqual({ asset_id: 'whisper' });
  });

  it('shows the progress of the download with Cancel, and cancels it', async () => {
    status = { ...ready, ready: false, active_download: { downloaded_bytes: 50, total_bytes: 100, done: false, error: null } };
    answers['POST /v1/karaoke/cancel'] = () => Response.json({});
    await show();
    expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('50');
    expect(buttons()).toEqual(['Cancel']);
    await press('Cancel');
    expect(sent('/v1/karaoke/cancel')).toHaveLength(1);
  });

  it('shows a failed download as an error with Retry that downloads again', async () => {
    status = { ...ready, ready: false, active_download: { downloaded_bytes: 0, total_bytes: 100, done: false, error: 'disk full' } };
    answers['POST /v1/karaoke/install'] = () => Response.json({});
    await show();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    await press('Retry');
    expect(sent('/v1/karaoke/install')[0].body).toEqual({ asset_id: 'parakeet' });
  });

  it('offers the download again after a cancelled one, with no error', async () => {
    status = { ...ready, ready: false, active_download: { downloaded_bytes: 10, total_bytes: 100, done: false, error: 'cancelled' } };
    await show();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(buttons()).toEqual(['Download the recogniser · 600 MB']);
  });
});

describe('the karaoke action for the song', () => {
  const flash = { family: 'ace_music', recipe: { family: 'ace_music' }, parameters: { language: ' ZH ' } };

  it.each([
    { settings: flash, label: 'Chinese', code: 'zh' },
    { settings: { ...flash, parameters: { language: ' Ja ' } }, label: 'Japanese', code: 'ja' },
    { settings: { ...flash, vocal_language: 'ko' }, label: 'Korean', code: 'ko' },
  ])('uses $label from the saved settings for recognition', async ({ settings, label, code }) => {
    answers['POST /v1/lyrics/recognise'] = () => Response.json({ text: '', source: 'mix' });
    await show({ ...song, lyrics: '', ditModel: 'audio.cpp', generationParams: settings });
    expect(host.querySelector<HTMLInputElement>('[role="combobox"]')?.value).toBe(label);
    await press('Recognise the words');
    expect(sent('/v1/lyrics/recognise').map(call => call.body)).toEqual([{ song_id: 's1', language: code }]);
  });

  it.each([
    { ...flash, parameters: { language: 'auto' } },
    { ...flash, parameters: { language: 'zh-CN' } },
    { ...flash, parameters: { language: ['ja'] } },
    { ...flash, parameters: null },
    { ...flash, recipe: { family: 'other' } },
    { ...flash, recipe: 'ace_music' },
    { ...flash, vocal_language: 'xx' },
    { ...flash, vocal_language: null },
    { language: 'ja', parameters: flash.parameters },
  ])('keeps automatic detection for settings %j', async settings => {
    answers['POST /v1/lyrics/recognise'] = () => Response.json({ text: '', source: 'mix' });
    await show({ ...song, lyrics: '', generationParams: settings });
    expect(host.querySelector<HTMLInputElement>('[role="combobox"]')?.value).toBe('Detect automatically');
    await press('Recognise the words');
    expect(sent('/v1/lyrics/recognise').map(call => call.body)).toEqual([{ song_id: 's1' }]);
  });

  const legacy = { vocal_language: ' ZH ' };
  it.each([
    { choice: null, code: 'zh', settings: legacy },
    { choice: 'Japanese', code: 'ja', settings: legacy },
    { choice: 'Detect automatically', code: '', settings: legacy },
    { choice: 'Detect automatically', code: '', settings: flash },
  ])('recognises with the saved vocal language or the explicit choice: $choice ($code, $settings)', async ({ choice, code, settings }) => {
    const track = { ...song, lyrics: '  ', generationParams: settings };
    let finish!: (response: Response) => void;
    answers['POST /v1/lyrics/recognise'] = () => new Promise(resolve => { finish = resolve; });
    answers['PUT /v1/library/songs/s1/lyrics'] = () => Response.json({});
    await show(track);
    const field = host.querySelector<HTMLInputElement>('[role="combobox"][aria-label="Language"]')!;
    expect(field.value).toBe('Chinese');
    if (choice) {
      await act(async () => field.click());
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent === choice);
      await act(async () => option!.click());
      expect(field.value).toBe(choice);
      await show({ ...track, id: 's2', generationParams: { vocal_language: 'ko' } });
      expect(host.querySelector<HTMLInputElement>('[role="combobox"]')?.value).toBe('Korean');
      await show(track);
      expect(host.querySelector<HTMLInputElement>('[role="combobox"]')?.value).toBe(choice);
    }
    expect(sent('/v1/lyrics/recognise')).toHaveLength(0);
    await act(async () => host.querySelector<HTMLInputElement>('[role="combobox"]')!.focus());
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    await act(async () => host.querySelector('button')!.focus());
    await press('Recognise the words');
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(host.querySelector<HTMLInputElement>('[role="combobox"]')?.disabled).toBe(true);
    expect(sent('/v1/lyrics/recognise').map(call => call.body)).toEqual([
      code ? { song_id: 's1', language: code } : { song_id: 's1' },
    ]);
    await act(async () => finish(Response.json({ text: '海', source: 'vocals' })));
    expect(sent('/v1/library/songs/s1/lyrics', 'PUT')[0].body).toEqual({ lyrics: '海', expected_lyrics: '  ' });
    expect(host.querySelector('[role="combobox"]')).toBeNull();
  });

  it.each(['zh-CN', 'xx', 42, null, { code: 'ja' }])('uses automatic detection for invalid vocal_language %j', async hint => {
    answers['POST /v1/lyrics/recognise'] = () => Response.json({ text: '', source: 'mix' });
    await show({ ...song, lyrics: '', generationParams: { vocal_language: hint } });
    expect(host.querySelector<HTMLInputElement>('[role="combobox"]')?.value).toBe('Detect automatically');
    await press('Recognise the words');
    expect(sent('/v1/lyrics/recognise')[0].body).toEqual({ song_id: 's1' });
    expect(host.querySelector('[role="combobox"]')).toBeNull();
  });

  it('leaves existing lyrics alone even with a vocal language hint', async () => {
    answers['POST /v1/library/songs/s1/karaoke'] = () => Response.json({ lrc: '[00:01.00]La' });
    await show({ ...song, generationParams: { vocal_language: 'zh' } });
    expect(host.querySelector('[role="combobox"]')).toBeNull();
    await press('Make karaoke');
    expect(sent('/v1/lyrics/recognise')).toHaveLength(0);
    expect(sent('/v1/library/songs/s1/lyrics', 'PUT')).toHaveLength(0);
  });

  it('shows nothing for a song with no audio', async () => {
    await show({ ...song, audioUrl: undefined });
    expect(host.textContent).toBe('');
  });

  it('recognises the words of a song that has none, stores them and then offers the karaoke', async () => {
    const stored = { id: 's1', title: 'Harbour', engine_id: 'yue2', lyrics: '' };
    answers['POST /v1/lyrics/recognise'] = () => Response.json({ text: 'Hello harbour', source: 'vocals' });
    answers['PUT /v1/library/songs/s1/lyrics'] = () => Response.json({ ...stored, lyrics: 'Hello harbour' });
    const changed = vi.fn();
    await show({ ...song, lyrics: '' }, { onSongChange: changed });
    expect(buttons()).toEqual(['Recognise the words']);
    await press('Recognise the words');
    expect(sent('/v1/lyrics/recognise')[0].body).toEqual({ song_id: 's1' });
    expect(sent('/v1/library/songs/s1', 'GET')).toHaveLength(0);
    expect(sent('/v1/library/songs/s1/lyrics', 'PUT')[0].body).toEqual({ lyrics: 'Hello harbour', expected_lyrics: '' });
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ id: 's1', lyrics: 'Hello harbour' }));
    expect(buttons()).toEqual(['Make karaoke']);
  });

  it('says the words were heard from the full mix when the song has no vocal stem', async () => {
    answers['POST /v1/lyrics/recognise'] = () => Response.json({ text: 'Hello harbour', source: 'mix' });
    answers['PUT /v1/library/songs/s1/lyrics'] = () => Response.json({ id: 's1', lyrics: 'Hello harbour' });
    await show({ ...song, lyrics: '' });
    await press('Recognise the words');
    expect(host.textContent).toContain(toolResultStrings.en.heardFromMix);
    expect(buttons()).toEqual(['Make karaoke']);
  });

  it('says no words were heard, without a retry', async () => {
    answers['POST /v1/lyrics/recognise'] = () => Response.json({ error: 'karaoke.no-words', code: 'karaoke.no-words' }, { status: 422 });
    await show({ ...song, lyrics: '  ' });
    await press('Recognise the words');
    expect(host.textContent).toBe('No words heard.');
    expect(sent('/v1/library/songs/s1', 'PUT')).toHaveLength(0);
  });

  it('says no words were heard when the recogniser returns an empty text', async () => {
    answers['POST /v1/lyrics/recognise'] = () => Response.json({ text: '  ', source: 'vocals' });
    await show({ ...song, lyrics: '' });
    await press('Recognise the words');
    expect(host.textContent).toBe('No words heard.');
  });

  it('needs no karaoke for a song of section marks alone', async () => {
    await show({ ...song, lyrics: '[Intro]\n[Outro]' });
    expect(host.textContent).toBe('No words - no karaoke needed.');
    expect(buttons()).toEqual([]);
  });

  it('makes the karaoke and hands over the timings', async () => {
    answers['POST /v1/library/songs/s1/karaoke'] = () => Response.json({ lrc: '[00:01.00]La' });
    const done = vi.fn();
    await show(song, { onDone: done });
    expect(buttons()).toEqual(['Make karaoke']);
    expect(host.querySelector('button')?.className).toContain('rounded-lg border');
    await press('Make karaoke');
    expect(done).toHaveBeenCalledWith('[00:01.00]La');
  });
});

describe('the refusals of the server, read by their code', () => {
  const refuse = async (body: object, status = 409) => {
    answers['POST /v1/library/songs/s1/karaoke'] = () => Response.json(body, { status });
    await show(song);
    await press('Make karaoke');
  };

  it.each([
    ['song_not_found', 'The song is not in the library.'],
    ['song_no_audio', 'The song has no audio to listen to.'],
    ['lrc_save_failed', 'The karaoke could not be saved.'],
    ['karaoke.off', 'Karaoke is switched off.'],
  ])('puts %s in words', async (code, text) => {
    await refuse({ code, error: 'raw english of the server' });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(text);
    expect(host.textContent).not.toContain('raw english of the server');
  });

  it.each([
    ['Make karaoke', song, '/v1/library/songs/s1/karaoke'],
    ['Recognise the words', { ...song, lyrics: '' }, '/v1/lyrics/recognise'],
  ] as const)('offers the model settings when %s is refused because no recogniser is selected', async (label, track, path) => {
    answers[`POST ${path}`] = () => Response.json({ code: 'karaoke.no-recogniser', error: 'raw server text' }, { status: 409 });
    const done = vi.fn();
    const changed = vi.fn();
    const opened = vi.fn();
    window.addEventListener('yue:open-settings', opened);
    try {
      await show(track, { onDone: done, onSongChange: changed });
      await press(label);
      expect(host.textContent?.split(noRecogniserHint)).toHaveLength(2);
      expect(host.textContent).not.toContain('raw server text');
      expect(buttons()).toEqual([label, 'Open settings']);
      await press('Open settings');
      expect(opened).toHaveBeenCalledTimes(1);
      expect((opened.mock.calls[0][0] as CustomEvent).detail).toBe('models:karaoke');
      expect(calls.filter(call => call.method !== 'GET').map(call => call.url)).toEqual([path]);
      expect(done).not.toHaveBeenCalled();
      expect(changed).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('yue:open-settings', opened);
    }
  });

  it('does not show an earlier song’s recogniser refusal after switching songs or providers', async () => {
    let finish!: (response: Response) => void;
    answers['POST /v1/library/songs/s1/karaoke'] = () => new Promise(resolve => { finish = resolve; });
    await show();
    await press('Make karaoke');
    await show({ ...song, id: 's2', title: 'Another track' });
    await act(async () => finish(Response.json({ code: 'karaoke.no-recogniser' }, { status: 409 })));
    expect(host.textContent).not.toContain(noRecogniserHint);
    expect(buttons()).toEqual(['Make karaoke']);

    status = { ...ready, provider: 'whisper' };
    await act(async () => { await client.invalidateQueries({ queryKey: ['karaoke-status'] }); });
    const done = vi.fn();
    await show(song, { onDone: done });
    expect(host.textContent).not.toContain(noRecogniserHint);
    expect(buttons()).toEqual(['Make karaoke']);
    answers['POST /v1/library/songs/s1/karaoke'] = () => Response.json({ lrc: '[00:01.00]La' });
    await press('Make karaoke');
    expect(done).toHaveBeenCalledWith('[00:01.00]La');
    expect(sent('/v1/karaoke/install')).toHaveLength(0);
  });

  it('puts a trashed song in words with its title', async () => {
    await refuse({ code: 'song_trashed', error: '"Harbour" is in the library\'s bin; restore it in Library - Bin to work with it' });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('"Harbour" is in the bin');
  });

  it('says training is running, in a notice, and keeps the action', async () => {
    await refuse({ code: 'card_busy_training', error: 'a LoRA is training on the card; make karaoke once it finishes' });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Training is running - karaoke after it.');
    expect(buttons()).toEqual(['Make karaoke']);
  });

  it('shows an unknown code as a general failure with the raw text in the details', async () => {
    await refuse({ code: 'something_new', error: 'raw english of the server' }, 500);
    const alert = host.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain('Could not make the karaoke');
    await press('Details');
    expect(alert.textContent).toContain('something_new');
  });
});
