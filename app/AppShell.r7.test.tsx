import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App, { useSongReactions } from './App';
import { AuthProvider } from './context/AuthContext';
import { ResponsiveProvider } from './context/ResponsiveContext';
import { toolDevicesFixture } from './components/toolDevicesFixture';
import { en } from './i18n/en';
import { enginePageStrings } from './i18n/enginePage';
import { toolsPageStrings } from './i18n/toolsPage';
import { translations } from './i18n/translations';
import { mapNativeLibrarySong } from './services/nativeLibrary';
import { librarySongsNow, queryClient } from './services/studioQueries';
import type { NativeLibrarySong, YueRequest } from './types';
import { recipeText } from './i18n/musicRecipes';

vi.mock('./components/NewsPage', () => ({ NewsPage: () => null }));
let showFlashCreate = false;
const flashRequest: YueRequest = {
  style: 'funk', lyrics: 'Sunrise', parameters: { stream: true },
  music_source: { kind: 'native', engine: 'hotstep', model: 'ace-flash' },
};
vi.mock('./components/CreatePanel', () => ({
  CreatePanel: ({ onGenerateFlashStream }: { onGenerateFlashStream: (request: YueRequest) => void }) =>
    showFlashCreate ? <button onClick={() => onGenerateFlashStream(flashRequest)}>Create Flash</button> : null,
}));
vi.mock('./components/AudioWaveform', () => ({ AudioWaveform: () => null }));

const track: NativeLibrarySong = {
  id: 'r7-result', title: 'Tool result track', caption: '', lyrics: '', audio_path: 'result.wav',
  engine_id: 'imported-audio', created_at: '2026-01-01',
};
const toolsPage = toolsPageStrings.en;
const midiEditorTitle = translations.en.midiEdTitle;
const updatePart = {
  id: 'decoder', part: 'engine', ids: ['decoder'], name: 'Decoder', from: null, to: '1',
  bytes: 1, download: 1, reason_code: '', reason: '',
};

let root: Root;
let host: HTMLDivElement;
let originalUrl: string;
let originalState: unknown;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.setItem('language', 'en');
  originalUrl = window.location.href;
  originalState = window.history.state;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(() => {
  showFlashCreate = false;
  act(() => root.unmount());
  host.remove();
  queryClient.clear();
  window.history.replaceState(originalState, '', originalUrl);
  localStorage.removeItem('language');
  localStorage.removeItem('yue2.tools.tool');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const renderStudio = () => act(async () => {
  root.render(<AuthProvider><ResponsiveProvider><App /></ResponsiveProvider></AuthProvider>);
});

function studioRequests(reply: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined) {
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    const response = reply(url, init);
    if (response) return response;
    if (url === '/setup/status') return Response.json({ ready: true, engine_ready: true });
    if (url === '/setup/update') return Response.json({ plan: { show: false, updated: [], added: [], retired: [] }, job: null });
    if (url === '/v1/library/songs' || url === '/v1/library/playlists' || url === '/v1/music/jobs' || url === '/v1/music/jobs/ended') return Response.json([]);
    if (url === '/v1/mic') return Response.json({ recording: false, devices: [] });
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/openrouter/catalog') return Response.json({ models: [] });
    if (url.startsWith('/v1/hub/state?')) return Response.json({ items: [], telemetry: { acknowledged: true } });
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal('fetch', request);
  return request;
}

async function click(selector: string, label?: string) {
  const button = [...host.querySelectorAll<HTMLButtonElement>(selector)]
    .find(entry => label === undefined || entry.textContent?.trim() === label);
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

const showResult = () => act(async () => {
  window.dispatchEvent(new CustomEvent('yue:show-song', { detail: { songId: track.id } }));
});

describe('r7 app shell', () => {
  async function flashStudio(path: '/create' | '/library') {
    showFlashCreate = true;
    window.history.replaceState({}, '', path);
    const elements: HTMLAudioElement[] = [];
    vi.stubGlobal('Audio', class {
      constructor() {
        const audio = document.createElement('audio');
        // Keep media readiness under test control: the DOM shim emits canplay on src assignment.
        let source = '';
        vi.spyOn(audio, 'src', 'set').mockImplementation(value => { source = new URL(value, document.baseURI).href; });
        vi.spyOn(audio, 'src', 'get').mockImplementation(() => source);
        const removeAttribute = audio.removeAttribute.bind(audio);
        vi.spyOn(audio, 'removeAttribute').mockImplementation(name => {
          if (name === 'src') source = '';
          else removeAttribute(name);
        });
        let paused = true;
        vi.spyOn(audio, 'paused', 'get').mockImplementation(() => paused);
        vi.spyOn(audio, 'load').mockImplementation(() => {});
        vi.spyOn(audio, 'play').mockImplementation(async () => {
          paused = false;
          audio.dispatchEvent(new Event('play'));
        });
        vi.spyOn(audio, 'pause').mockImplementation(() => {
          paused = true;
          audio.dispatchEvent(new Event('pause'));
        });
        elements.push(audio);
        return audio;
      }
    });
    const job = { ...flashRequest, id: 'flash-new', submitted_at: Date.now(), engine_id: 'hotstep',
      status: 'running', generation_settings: { recipe: { family: 'ace_music' }, parameters: flashRequest.parameters } };
    const other = { ...job, id: 'restored' };
    const request = studioRequests((url, init) => {
      if (url === '/v1/library/songs') return Response.json([track]);
      if (url === '/v1/music/jobs') return init?.method === 'POST'
        ? Response.json({ ...job, status: 'queued' }) : Response.json([other]);
    });
    await renderStudio();
    await act(async () => vi.waitFor(() => expect(librarySongsNow()?.[0]?.id).toBe(track.id)));
    const submit = async () => {
      await click('button', 'Create Flash');
      const posts = request.mock.calls.filter(([url, init]) => url === '/v1/music/jobs' && init?.method === 'POST');
      expect(posts).toHaveLength(1);
      expect(JSON.parse(String(posts[0][1]?.body))).toEqual({ ...flashRequest, client_ref: expect.any(String) });
      expect(elements).toHaveLength(1);
    };
    const running = () => act(async () => {
      queryClient.setQueryData(['music', 'jobs'], [other, job]);
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    return { elements, submit, running };
  }

  it('plays only the matching Flash preview and keeps Space and close off the library player', async () => {
    const { elements, submit, running } = await flashStudio('/create');
    await submit();
    await running();
    expect(elements).toHaveLength(2);
    const [main, preview] = elements;
    expect(new URL(preview.src).pathname).toBe('/v1/music/jobs/flash-new/preview');
    expect(preview.play).not.toHaveBeenCalled();
    const ready = () => act(async () => { preview.dispatchEvent(new Event('canplay')); });
    await ready();
    const bar = () => host.querySelector(`div[title="${recipeText.en.listen}"]`)!.parentElement!.parentElement!;
    const control = (label: string) => bar().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    await act(async () => control(en.pause).click());
    await ready();
    expect(preview.paused).toBe(true);
    const space = (target: Element, prevented = false) => act(async () => {
      const event = new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true });
      if (prevented) event.preventDefault();
      target.dispatchEvent(event);
    });
    await space(control(en.play));
    await space(document.body, true);
    expect(preview.play).toHaveBeenCalledOnce();
    await space(document.body);
    expect(preview.play).toHaveBeenCalledTimes(2);
    expect(preview.paused).toBe(false);
    await act(async () => control(en.close).click());
    expect(preview.src).toBe('');
    await ready();
    expect(preview.play).toHaveBeenCalledTimes(2);
    expect(main.play).not.toHaveBeenCalled();
  });

  it('does not arm Flash during library playback even if the track ends before running', async () => {
    const previousRepeat = localStorage.getItem('player.repeat');
    try {
      localStorage.setItem('player.repeat', 'stop');
      const { elements, submit, running } = await flashStudio('/library');
      const start = `button[aria-label="${en.play}: ${track.title}"]`;
      await act(async () => vi.waitFor(() => expect(host.querySelector(start)).not.toBeNull()));
      await click(start);
      await click(`aside nav button[title="${en.create}"]`);
      const [main] = elements;
      expect(main.play).toHaveBeenCalledOnce();
      await submit();
      expect(main.paused).toBe(false);
      await act(async () => {
        main.pause();
        main.dispatchEvent(new Event('ended'));
      });
      expect(main.paused).toBe(true);
      expect(main.play).toHaveBeenCalledOnce();
      await running();
      expect(elements).toHaveLength(1);
      expect(main.play).toHaveBeenCalledOnce();
      expect(new URL(main.src).pathname).toBe(`/v1/library/media/${track.id}`);
    } finally {
      if (previousRepeat === null) localStorage.removeItem('player.repeat');
      else localStorage.setItem('player.repeat', previousRepeat);
    }
  });

  it('shows the community library label in the studio navigation', async () => {
    window.history.replaceState({}, '', '/library');
    const library = 'My recording collection';
    studioRequests((url, init) => {
      if (url === '/v1/locales/en' && (!init?.method || init.method === 'GET')) {
        return Response.json({ language: 'en', strings: { library } });
      }
    });
    await renderStudio();
    expect(host.querySelector('aside nav')?.textContent).toContain(library);
  });

  it('shows the offline screen without a second alert from background vocal replacement jobs', async () => {
    window.history.replaceState({}, '', '/create');
    const request = studioRequests(url => {
      if (url === '/setup/status' || url === '/v1/rvc/quick') throw new TypeError('Failed to fetch');
      return undefined;
    });
    await renderStudio();
    await vi.waitFor(() => expect(host.textContent).toContain(en.studioOfflineTitle));
    expect(request).toHaveBeenCalledWith('/v1/rvc/quick', expect.anything());
    expect(host.textContent).not.toContain('Could not read the jobs');
  });

  it('likes and rates the displayed selection before playback and prioritizes the playing track over details', async () => {
    window.history.replaceState({}, '', '/library');
    const liked = { ...track, metadata: { liked: true, liked_at: '10' } };
    const playing = { ...liked, id: 'playing', title: 'Playing track', metadata: { ...liked.metadata, rating: 2 } };
    const audio = new Audio();
    const load = vi.spyOn(audio, 'load').mockImplementation(() => undefined);
    const play = vi.spyOn(audio, 'play').mockResolvedValue(undefined);
    vi.spyOn(audio, 'pause').mockImplementation(() => undefined);
    vi.stubGlobal('Audio', class { constructor() { return audio; } });
    const request = studioRequests(url => {
      if (url === '/v1/library/songs') return Response.json([track, playing]);
      if (url === `/v1/library/songs/${track.id}/liked`) return Response.json(liked);
      if (url === `/v1/library/songs/${track.id}/rating`) return Response.json({ ...liked, metadata: { ...liked.metadata, rating: 4 } });
      if (url === `/v1/library/songs/${playing.id}/rating`) return Response.json({ ...playing, metadata: { ...playing.metadata, rating: 5 } });
    });
    await renderStudio();
    // The hidden Create view can render the same songs before the active Library view.
    const library = `main[aria-label="${en.library}"] > div:last-child`;
    const details = `${library} [data-mcp-context^="song ${track.id}:"] button[aria-label="${en.songDetails}"]`;
    const expand = `button[aria-label="${en.expandPlayer}"]`;
    await act(async () => vi.waitFor(() => expect(host.querySelector(details)).not.toBeNull()));
    expect(host.querySelector(expand)).toBeNull();
    await click(details);
    expect(host.querySelector(details)?.getAttribute('aria-pressed')).toBe('true');

    const player = host.querySelector(expand)!.parentElement!.parentElement!;
    const heart = () => player.querySelector<HTMLButtonElement>(`button[aria-label^="${en.like}"]`)!;
    const rate = async (level: number) => {
      await act(async () => heart().click());
      const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
        .find(button => button.textContent === en.ratingLevel.replace('{n}', String(level)));
      expect(item).toBeDefined();
      await act(async () => item!.click());
    };

    expect(player.querySelector('h4')?.textContent).toBe(track.title);
    await act(async () => heart().click());
    await act(async () => vi.waitFor(() => expect(heart().getAttribute('aria-haspopup')).toBe('menu')));
    await rate(4);
    await act(async () => vi.waitFor(() => expect(heart().textContent).toBe('4')));
    expect(load).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();

    await click(details);
    expect(host.querySelector(details)?.getAttribute('aria-pressed')).toBe('false');
    await click(`${library} button[aria-label="${en.play}: ${playing.title}"]`);
    await click(details);
    expect(host.querySelector(details)?.getAttribute('aria-pressed')).toBe('true');
    expect(player.querySelector('h4')?.textContent).toBe(playing.title);
    expect(heart().textContent).toBe('2');
    await rate(5);
    expect(play).toHaveBeenCalledOnce();
    expect(request.mock.calls.filter(([url]) => /\/(liked|rating)$/.test(url))
      .map(([url, init]) => [init?.method, url, JSON.parse(String(init?.body))])).toEqual([
      ['PUT', `/v1/library/songs/${track.id}/liked`, { liked: true }],
      ['PUT', `/v1/library/songs/${track.id}/rating`, { rating: 4 }],
      ['PUT', `/v1/library/songs/${playing.id}/rating`, { rating: 5 }],
    ]);
  });

  it('retries the failed Like with the same payload after a new rating likes the track', async () => {
    const rated = { ...track, metadata: { liked: true, rating: 4, liked_at: '10' } };
    const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(Response.json(rated))
      .mockResolvedValueOnce(Response.json(rated));
    vi.stubGlobal('fetch', request);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const notify = vi.fn<Parameters<typeof useSongReactions>[1]>();
    queryClient.setQueryData(['library', 'songs'], [mapNativeLibrarySong(track)]);

    function ReactionControls() {
      const { toggleLike, setSongRating } = useSongReactions(key => en[key], notify);
      return <>
        <button onClick={() => toggleLike(track.id)}>Like</button>
        <button onClick={() => setSongRating(track.id, 4)}>Rate</button>
      </>;
    }

    await act(async () => root.render(<ReactionControls />));
    await click('button', 'Like');
    expect(notify).toHaveBeenCalledWith(en.ratingSaveFailed, 'error', expect.objectContaining({ label: en.ratingRetry }));
    await click('button', 'Rate');
    expect(librarySongsNow()?.[0]).toMatchObject({ liked: true, rating: 4 });
    const retry = notify.mock.lastCall?.[2];
    expect(retry).toBeDefined();
    await act(async () => retry!.onClick());
    expect(request.mock.calls.map(([url, init]) => [url, JSON.parse(String(init.body))])).toEqual([
      [`/v1/library/songs/${track.id}/liked`, { liked: true }],
      [`/v1/library/songs/${track.id}/rating`, { rating: 4 }],
      [`/v1/library/songs/${track.id}/liked`, { liked: true }],
    ]);
    expect(librarySongsNow()?.[0]).toMatchObject({ liked: true, rating: 4 });
  });

  it.each([['/library', en.library], ['/tools', en.toolsHeading]])('shows the Engines update from %s and returns to it', async (path, title) => {
    window.history.replaceState({}, '', path);
    const request = studioRequests(url => {
      if (url === '/setup/update') return Response.json({
        plan: { show: false, version: '5.0.1', updated: [], added: [updatePart], retired: [], download: 1, freed: 0 }, job: null,
      });
      if (url === '/setup/update/seen') return new Response(null, { status: 204 });
    });
    await renderStudio();
    expect(host.querySelector(`main[aria-label="${title}"]`)).not.toBeNull();
    const engines = `aside nav button[title="${enginePageStrings.en[0]}"][aria-label^="${enginePageStrings.en[0]} · "]`;
    await vi.waitFor(() => expect(host.querySelector(engines)).not.toBeNull());
    await click(engines);

    const update = `main[aria-label="${en.updateTitle}"]`;
    expect(host.querySelector(`${update} h1`)?.textContent).toBe(en.updateTitle);
    expect(host.querySelector(update)?.textContent).toContain(updatePart.name);
    expect(window.location.pathname).toBe(path);
    await click(`${update} button`, en.updateLater);
    expect(request).toHaveBeenCalledWith('/setup/update/seen', expect.objectContaining({ method: 'POST' }));
    expect(host.querySelector(update)).toBeNull();
    expect(host.querySelector(`main[aria-label="${title}"]`)).not.toBeNull();
  });

  it('reports a trashed result without opening details and offers to restore it', async () => {
    window.history.replaceState({}, '', '/tools');
    let inBin = true;
    const request = studioRequests((url, init) => {
      if (url === '/v1/library/songs') return Response.json(inBin ? [] : [track]);
      if (url === `/v1/library/songs/${track.id}`) return Response.json(inBin ? { ...track, metadata: { deleted_at: '123' } } : track);
      if (url === `/v1/library/trash/${track.id}/restore` && init?.method === 'POST') {
        inBin = false;
        return Response.json({ restored: true });
      }
    });
    await renderStudio();
    await showResult();

    expect(window.location.pathname).toBe('/tools');
    expect(host.querySelector(`main[aria-label="${en.toolsHeading}"]`)).not.toBeNull();
    expect([...host.querySelectorAll('[role="alert"]')].some(alert => alert.textContent?.includes(en.songDeleted))).toBe(true);
    expect(host.textContent).not.toContain(track.title);
    await click('[role="alert"] button', en.trashRestore);
    expect(request).toHaveBeenCalledWith(`/v1/library/trash/${track.id}/restore`, expect.objectContaining({ method: 'POST' }));
    expect(host.textContent).toContain(en.trashRestored.replace('{title}', track.title));
    await act(async () => vi.waitFor(() => expect(librarySongsNow()?.some(song => song.id === track.id)).toBe(true)));
  });

  it('opens a tool result on a reloadable Library route and Back restores Tools', async () => {
    window.history.replaceState({}, '', '/tools/midi-editor');
    studioRequests(url => {
      if (url === '/v1/library/songs') return Response.json([track]);
      if (url === `/v1/library/songs/${track.id}`) return Response.json(track);
    });
    await renderStudio();
    await act(async () => vi.waitFor(() => expect(librarySongsNow()?.[0]?.id).toBe(track.id)));
    const previousLength = window.history.length;
    await showResult();

    expect(window.location.pathname).toBe('/library');
    expect(window.history.length).toBe(previousLength + 1);
    expect(host.querySelector(`main[aria-label="${en.library}"] [data-mcp-context^="song ${track.id}:"]`)).not.toBeNull();

    await act(async () => root.unmount());
    root = createRoot(host);
    await renderStudio();
    expect(host.querySelector(`main[aria-label="${en.library}"]`)).not.toBeNull();
    await act(async () => {
      const popped = new Promise<void>(resolve => window.addEventListener('popstate', () => resolve(), { once: true }));
      window.history.back();
      await popped;
    });
    expect(window.location.pathname).toBe('/tools/midi-editor');
    expect(host.querySelector(`main[aria-label="${midiEditorTitle}"]`)).not.toBeNull();
  });

  it('uses the remembered Tools choice rather than a previous context-menu tool', async () => {
    window.history.replaceState({}, '', '/tools');
    studioRequests(url => url === '/v1/library/songs' ? Response.json([track]) : undefined);
    await renderStudio();
    const toolsNav = `nav[aria-label="${toolsPage.title}"]`;
    const midiEditor = [...host.querySelectorAll<HTMLButtonElement>(`${toolsNav} button`)].find(button => button.textContent?.startsWith(midiEditorTitle));
    expect(midiEditor).toBeDefined();
    await act(async () => midiEditor!.click());
    expect(window.location.pathname).toBe('/tools/midi-editor');

    const contextTool = () => act(async () => {
      window.dispatchEvent(new CustomEvent('yue:open-stems', { detail: { songId: track.id, tool: 'stems' } }));
    });
    const sidebarTools = `aside nav button[title="${en.studioTools}"]`;
    await contextTool();
    expect(host.querySelector(`main[aria-label="${en.stemsTitle}"]`)).not.toBeNull();
    await click(sidebarTools);
    expect(host.querySelector(`main[aria-label="${midiEditorTitle}"]`)).not.toBeNull();

    await contextTool();
    await click(`aside nav button[title="${en.library}"]`);
    await click(sidebarTools);
    expect(window.location.pathname).toBe('/tools');
    expect(window.history.state).toEqual({});
    expect(host.querySelector(`main[aria-label="${midiEditorTitle}"]`)).not.toBeNull();
  });

  async function playOriginal(head: (signal: AbortSignal) => Promise<Response>, nextAudio = true) {
    window.history.replaceState({}, '', '/library');
    const fresh = { ...track, audio_path: 'fresh.flac', updated_at: '123' };
    const next = { ...track, id: 'next', title: 'Next track', audio_path: nextAudio ? track.audio_path : null };
    const audio = new Audio();
    const load = vi.spyOn(audio, 'load').mockImplementation(() => { audio.currentTime = 0; });
    const play = vi.spyOn(audio, 'play').mockResolvedValue(undefined);
    vi.spyOn(audio, 'pause').mockImplementation(() => undefined);
    vi.stubGlobal('Audio', class { constructor() { return audio; } });
    vi.stubGlobal('MediaError', { MEDIA_ERR_ABORTED: 1, MEDIA_ERR_NETWORK: 2, MEDIA_ERR_SRC_NOT_SUPPORTED: 4 });
    const error = vi.spyOn(audio, 'error', 'get').mockReturnValue({ code: 2 } as MediaError);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const request = studioRequests((url, init) => {
      if (url === '/v1/library/songs') return Response.json([fresh, next]);
      if (init?.method === 'HEAD') return head(init.signal!);
    });
    await renderStudio();
    const start = `button[aria-label="${en.play}: ${track.title}"]`;
    await act(async () => vi.waitFor(() => expect(host.querySelector(start)).not.toBeNull()));
    await click(start);
    const fail = () => act(async () => { audio.dispatchEvent(new Event('error')); });
    const heads = () => request.mock.calls.filter(([, init]) => init?.method === 'HEAD');
    return { audio, play, load, error, fail, heads, next, start };
  }

  it('reloads an available original once and resumes the seek at the selected speed', async () => {
    const { audio, play, load, fail, heads, start } = await playOriginal(async () => new Response(null));
    const source = audio.src;
    audio.currentTime = 42;
    audio.playbackRate = 1.25;
    await fail();
    expect(heads()).toEqual([[source, expect.objectContaining({ cache: 'no-store', method: 'HEAD' })]]);
    const retry = new URL(audio.src);
    expect(retry.searchParams.get('audioVersion')).toBe('original');
    expect(retry.searchParams.get('v')).toBeTruthy();
    expect(retry.searchParams.get('v')).not.toBe(new URL(source).searchParams.get('v'));
    retry.searchParams.set('v', '123');
    expect(retry.href).toBe(source);
    expect(load).toHaveBeenCalledTimes(2);
    expect(play).toHaveBeenCalledTimes(2);
    expect(audio.playbackRate).toBe(1.25);
    expect(audio.defaultPlaybackRate).toBe(1.25);
    expect(audio.currentTime).toBe(0);
    vi.spyOn(audio, 'seekable', 'get').mockReturnValue({ length: 1 } as TimeRanges);
    await act(async () => { audio.dispatchEvent(new Event('canplay')); });
    expect(audio.currentTime).toBe(42);
    await fail();
    expect(heads()).toHaveLength(1);
    expect(load).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain(en.unableToPlay);
    expect(host.textContent).not.toContain(en.songNotAvailable);
    expect(host.querySelector(start)).not.toBeNull();
  });

  it('recovers without AbortSignal.any or AbortSignal.timeout', async () => {
    const { fail, load, play } = await playOriginal(async () => new Response(null));
    vi.stubGlobal('AbortSignal', new Proxy(AbortSignal, {
      get: (target, key) => key === 'any' || key === 'timeout' ? undefined : Reflect.get(target, key),
    }));
    await fail();
    expect(load).toHaveBeenCalledTimes(2);
    expect(play).toHaveBeenCalledTimes(2);
  });

  it('aborts a stalled HEAD after five seconds without declaring the song missing', async () => {
    const { fail, heads, load } = await playOriginal(signal => new Promise<Response>((_, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await fail();
      const signal = heads()[0][1]?.signal;
      await act(async () => { await vi.advanceTimersByTimeAsync(4999); });
      expect(signal?.aborted).toBe(false);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(signal?.aborted).toBe(true);
      expect(load).toHaveBeenCalledOnce();
      expect(host.textContent).toContain(en.unableToPlay);
      expect(host.textContent).not.toContain(en.songNotAvailable);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([404, 503])('reports an original as missing only for a confirmed 404 (HEAD %i)', async status => {
    const { error, fail, load, heads } = await playOriginal(async () => new Response(null, { status }));
    error.mockReturnValue({ code: 4 } as MediaError);
    await fail();
    await fail();
    expect(heads()).toHaveLength(1);
    expect(load).toHaveBeenCalledOnce();
    expect(host.textContent).toContain(status === 404 ? en.songNotAvailable : en.unableToPlay);
    expect(host.textContent).not.toContain(status === 404 ? en.unableToPlay : en.songNotAvailable);
  });

  it.each(['pause', 'switch', 'switch without audio'])('respects %s while checking the original', async action => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    const { audio, play, load, fail, heads, next } = await playOriginal(() => pending, action !== 'switch without audio');
    await fail();
    await fail();
    expect(heads()).toHaveLength(1);
    if (action === 'pause') await click(`button[aria-label="${en.pause}: ${track.title}"]`);
    else await click(`button[aria-label="${en.play}: ${next.title}"]`);
    await act(async () => finish(new Response(null)));
    expect(play).toHaveBeenCalledTimes(action === 'switch' ? 2 : 1);
    if (action !== 'pause') expect(heads()[0][1]?.signal?.aborted).toBe(true);
    if (action === 'switch without audio') expect(load).toHaveBeenCalledOnce();
    if (action === 'switch') {
      expect(new URL(audio.src).pathname).toBe(`/v1/library/media/${next.id}`);
    }
  });

  it.each([true, false])('drops the recovery seek when leaving and returning before canplay (next audio: %s)', async nextAudio => {
    const { audio, fail, load, next, start } = await playOriginal(async () => new Response(null), nextAudio);
    audio.currentTime = 42;
    await fail();
    expect(load).toHaveBeenCalledTimes(2);

    await click(`button[aria-label="${en.play}: ${next.title}"]`);
    await click(start);
    expect(load).toHaveBeenCalledTimes(nextAudio ? 4 : 3);
    vi.spyOn(audio, 'seekable', 'get').mockReturnValue({ length: 1 } as TimeRanges);
    await act(async () => { audio.dispatchEvent(new Event('canplay')); });
    expect(audio.currentTime).toBe(0);
  });

  it('does not probe a matching media path on another origin', async () => {
    const { audio, fail, heads, load } = await playOriginal(async () => new Response(null));
    const source = new URL(audio.src);
    source.hostname = 'external.invalid';
    audio.src = source.href;
    await fail();
    expect(heads()).toHaveLength(0);
    expect(load).toHaveBeenCalledOnce();
  });

  it.each(['original', 'another-take'])('re-reads a queued song after its version disappears and tries %s once', async version => {
    window.history.replaceState({}, '', '/library');
    const first = { ...track, id: 'r7-first', title: 'First in queue', created_at: '2026-02-01' };
    const queued = { ...track, metadata: { active_version: 'deleted-take', audio_versions: [{ id: 'deleted-take' }] } };
    const refreshed = { ...track, metadata: { active_version: version, audio_versions: version === 'original' ? [] : [{ id: version }] } };
    const mediaPath = `/v1/library/media/${track.id}`;
    const songPath = `/v1/library/songs/${track.id}`;
    const staleSource = new URL(`${mediaPath}?audioVersion=deleted-take`, document.baseURI).href;
    const newSource = new URL(`${mediaPath}?audioVersion=${version}`, document.baseURI).href;
    const audio = new Audio();
    const load = vi.spyOn(audio, 'load').mockImplementation(() => undefined);
    const play = vi.spyOn(audio, 'play').mockResolvedValue(undefined);
    vi.stubGlobal('Audio', class { constructor() { return audio; } });
    vi.stubGlobal('MediaError', { MEDIA_ERR_ABORTED: 1, MEDIA_ERR_NETWORK: 2, MEDIA_ERR_SRC_NOT_SUPPORTED: 4 });
    vi.spyOn(audio, 'error', 'get').mockReturnValue({ code: 4, message: 'Media request failed' } as MediaError);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const request = studioRequests((url, init) => {
      if (url === '/v1/library/songs') return Response.json([first, queued]);
      if (url === songPath) return Response.json(refreshed);
      if (url === staleSource && init?.method === 'HEAD') return new Response(null, { status: 404 });
    });

    await renderStudio();
    const playFirst = `button[aria-label="${en.play}: ${first.title}"]`;
    await act(async () => vi.waitFor(() => expect(host.querySelector(playFirst)).not.toBeNull()));
    await click(playFirst);
    expect(load).toHaveBeenCalledOnce();

    await act(async () => { audio.dispatchEvent(new Event('ended')); });
    expect(audio.src).toBe(staleSource);
    expect(load).toHaveBeenCalledTimes(2);
    await act(async () => { audio.dispatchEvent(new Event('error')); });

    expect(request).toHaveBeenCalledWith(staleSource, expect.objectContaining({ method: 'HEAD' }));
    expect(request).toHaveBeenCalledWith(songPath, expect.objectContaining({ cache: 'no-store' }));
    expect(audio.src).toBe(newSource);
    expect(load).toHaveBeenCalledTimes(3);
    expect(play).toHaveBeenCalledTimes(3);
    expect(host.querySelector(`button[aria-label="${en.pause}: ${track.title}"]`)).not.toBeNull();
    expect(librarySongsNow()?.find(song => song.id === track.id)?.activeVersion).toBe(version);

    if (version !== 'original') {
      await act(async () => { audio.dispatchEvent(new Event('error')); });
      expect(request.mock.calls.filter(([url]) => url === songPath)).toHaveLength(1);
      expect(request.mock.calls.filter(([, init]) => init?.method === 'HEAD')).toHaveLength(1);
      expect(load).toHaveBeenCalledTimes(3);
      expect(host.textContent).toContain(en.songNotAvailable);
      expect(host.querySelector(`button[aria-label="${en.play}: ${track.title}"]`)).not.toBeNull();
    }
  });
});
