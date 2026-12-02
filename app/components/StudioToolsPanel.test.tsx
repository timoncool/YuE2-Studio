import React, { act } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import App from '../App';
import { AuthProvider } from '../context/AuthContext';
import { I18nProvider } from '../context/I18nContext';
import { ResponsiveProvider } from '../context/ResponsiveContext';
import { toolsPageStrings } from '../i18n/toolsPage';
import { en } from '../i18n/en';
import { queryClient } from '../services/studioQueries';
import type { NativeLibrarySong } from '../types';
import { StudioToolsPanel } from './StudioToolsPanel';

vi.mock('./NewsPage', () => ({ NewsPage: () => null }));
vi.mock('./CreatePanel', () => ({ CreatePanel: () => null }));

it('restores each Recognise entry’s last picked track and transcript with Back and Forward', async () => {
  const tracks = ['First recording', 'Second recording'].map((title, index): NativeLibrarySong => ({
    id: `recognise-history-${index}`,
    title,
    audio_path: `recording-${index}.wav`,
    caption: '',
    lyrics: '',
    engine_id: 'imported-audio',
    created_at: '2026-01-01',
    updated_at: '2026-01-01',
  }));
  const [first, second] = tracks;
  const recognise = vi.fn((id: string) => Response.json({ text: `Transcript for ${id}` }));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') return Response.json(tracks);
    if (url === '/v1/library/playlists') return Response.json([]);
    if (url === '/v1/music/jobs' || url === '/v1/music/jobs/ended') return Response.json([]);
    if (url === '/setup/status') return Response.json({ ready: true, engine_ready: true });
    if (url === '/setup/update') return Response.json({ plan: { show: false, added: [], updated: [] } });
    if (url.startsWith('/v1/hub/state?')) return Response.json({ items: [], telemetry: { acknowledged: true } });
    if (url === '/v1/mic') return Response.json({ recording: false, devices: [] });
    if (url === '/v1/karaoke/status') return Response.json({ provider: 'whisper' });
    if (url === '/v1/separation/status') return Response.json({ ready: true, model: { installed: true } });
    if (url === '/v1/tools/devices') return Response.json({ tools: {} });
    if (url === '/v1/lyrics/recognise') return recognise(JSON.parse(String(init?.body)).song_id);
    return Response.json({});
  });

  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const originalUrl = window.location.href;
  const originalState = window.history.state;
  const trackInput = () => host.querySelector<HTMLInputElement>(`[role="combobox"][aria-label="${toolsPageStrings.en.track}"]`);
  const recogniseButton = () => [...host.querySelectorAll<HTMLButtonElement>('main button')]
    .find(button => button.textContent?.trim() === toolsPageStrings.en.recognise);
  const pick = async (track: typeof first) => {
    const entryCount = window.history.length;
    await act(async () => trackInput()!.click());
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find(item => item.textContent?.startsWith(track.title));
    expect(option).toBeDefined();
    await act(async () => option!.click());
    expect(window.history.length).toBe(entryCount);
    const button = recogniseButton();
    expect(button?.disabled).toBe(false);
    await act(async () => button!.click());
    expect(host.querySelector('textarea')?.value).toBe(`Transcript for ${track.id}`);
  };
  const traverse = (direction: 'back' | 'forward') => act(async () => {
    const popped = new Promise<void>(resolve => window.addEventListener('popstate', () => resolve(), { once: true }));
    window.history[direction]();
    await popped;
  });
  const expectTrack = (track: typeof first) => {
    expect(trackInput()?.value).toBe(track.title);
    expect(host.querySelector('textarea')?.value).toBe(`Transcript for ${track.id}`);
  };

  try {
    localStorage.setItem('language', 'en');
    localStorage.setItem('studio.soundSource.tools-track', 'library');
    window.history.pushState({ toolsSongId: first.id, recogniseSongId: first.id }, '', '/tools/recognise');
    await act(async () => root.render(<AuthProvider><ResponsiveProvider><App /></ResponsiveProvider></AuthProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    await pick(second);

    await act(async () => host.querySelector<HTMLButtonElement>('button[title="Search"]')!.click());
    expect(window.location.pathname).toBe('/search');
    await traverse('back');
    expectTrack(second);

    await act(async () => window.dispatchEvent(new CustomEvent('yue:open-stems', {
      detail: { songId: second.id, tool: 'recognise' },
    })));
    await pick(first);
    await traverse('back');
    expectTrack(second);
    await traverse('forward');
    expectTrack(first);
    expect(recognise.mock.calls).toEqual([[second.id], [first.id]]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    queryClient.clear();
    window.history.replaceState(originalState, '', originalUrl);
    localStorage.removeItem('language');
    localStorage.removeItem('studio.soundSource.tools-track');
    vi.unstubAllGlobals();
  }
});

it('enables Restore when a library refresh brings back the selected track', async () => {
  const track: NativeLibrarySong = {
    id: 'restored-from-bin', title: 'Returned from Bin', audio_path: 'restored.wav',
    caption: '', lyrics: '', engine_id: 'imported-audio', created_at: '2026-01-01', updated_at: '2026-01-01',
  };
  let finishFirstLookup!: () => void;
  const firstLookup = new Promise<void>(resolve => { finishFirstLookup = resolve; });
  let returned = false;
  let listReads = 0;
  const start = vi.fn((_request: RequestInit | undefined) => Response.json({}));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') {
      listReads++;
      const tracks = returned ? [track] : [];
      await firstLookup;
      return Response.json(tracks);
    }
    if (url === '/v1/restore') return Response.json({
      model: { id: 'apollo', label: 'Apollo', bytes: 1, note: '', installed: true },
      runtime_installed: true, ready: true, missing_bytes: 0, error: null, download: null, run: null,
    });
    if (url === '/v1/restore/start') return start(init);
    if (url === '/v1/separation/status') return Response.json({ ready: true, model: { installed: true } });
    return Response.json({});
  });

  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const restoreButton = () => [...host.querySelectorAll<HTMLButtonElement>('main button')]
    .find(button => button.textContent?.trim() === en.restoreStart);
  const trackInput = () => host.querySelector<HTMLInputElement>(`[role="combobox"][aria-label="${toolsPageStrings.en.track}"]`);
  const until = (assertion: () => void) => vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    assertion();
  }, { timeout: 2500 });

  try {
    localStorage.setItem('language', 'en');
    localStorage.setItem('studio.soundSource.tools-track', 'library');
    await act(async () => root.render(<QueryClientProvider client={queryClient}><I18nProvider>
      <StudioToolsPanel initialSongId={track.id} initialTool="restore" />
    </I18nProvider></QueryClientProvider>));
    expect(host.textContent).toContain(en.loadingSong);
    expect(restoreButton()?.disabled).toBe(true);

    await act(async () => finishFirstLookup());
    await until(() => {
      expect(listReads).toBeGreaterThanOrEqual(3);
      expect(host.textContent).toContain(en.songNotFound);
      expect(restoreButton()?.disabled).toBe(true);
    });
    const readsBeforeRefresh = listReads;
    returned = true;
    await act(async () => window.dispatchEvent(new Event('yue:library-changed')));
    await until(() => {
      expect(trackInput()?.value).toBe(track.title);
      expect(host.textContent).not.toContain(en.songNotFound);
      expect(restoreButton()?.disabled).toBe(false);
    });
    expect(listReads - readsBeforeRefresh).toBe(1);
    await act(async () => restoreButton()!.click());
    expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: 'POST', body: JSON.stringify({ song_id: track.id }),
    }));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    queryClient.clear();
    localStorage.removeItem('language');
    localStorage.removeItem('studio.soundSource.tools-track');
    vi.unstubAllGlobals();
  }
});
