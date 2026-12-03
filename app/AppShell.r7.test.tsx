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
import type { NativeLibrarySong } from './types';

vi.mock('./components/NewsPage', () => ({ NewsPage: () => null }));
vi.mock('./components/CreatePanel', () => ({ CreatePanel: () => null }));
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

function studioRequests(reply: (url: string, init?: RequestInit) => Response | undefined) {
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
    const engines = `aside nav button[title="${enginePageStrings.en[0]}"][aria-label]`;
    await act(async () => vi.waitFor(() => expect(host.querySelector(engines)).not.toBeNull()));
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
