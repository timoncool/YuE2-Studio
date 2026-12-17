import React, { act, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { queryClient, useLibraryPlaylists } from '../services/studioQueries';
import { PlaylistDetail } from './PlaylistDetail';
import { TrainingPanel } from './TrainingPanel';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key, language: 'en', songCount: String }),
}));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('./AudioWaveform', () => ({ AudioWaveform: () => null }));

it('cancels without queueing, optionally refines the style, then opens and plays the chosen checkpoint', async () => {
  const playlistId = 'checkpoint-listen-v2-run-id';
  const takes = ['Base', 'Step 1', 'Step 2'].map((title, step) => ({
    id: `take-${step}`, title, lyrics: 'Same lyrics', caption: 'Same style',
    audio_path: `take-${step}.flac`, updated_at: '1', created_at: '1',
  }));
  const run = {
    id: 'run-id', engine: 'yue2-cpp', dataset_id: 'set', dataset_name: 'Training songs',
    name: 'Checkpoint audition', trigger: '', status: 'done', stages: [],
    recipe: { steps: 2 }, steps: [], checkpoints: [1, 2], installed: [],
  };
  const state = {
    pack: [], pack_ready: true, card_trains: true, listen: { ready: true }, runs: [run],
    recipe_defaults: {}, recipe_fields: [], datasets: [{ id: 'set', name: 'Training songs', items: [] }],
  };
  const playlist = { id: playlistId, name: run.name, song_ids: takes.map(take => take.id), created_at: '1' };
  let finishPlaylists: ((response: Response) => void) | undefined;
  const refresh = vi.fn(() => new Promise<Response>(resolve => { finishPlaylists = resolve; }));
  const compare = vi.fn();
  const assistant = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/training') return Response.json(state);
    if (url === '/v1/assistant/status') return Response.json({ available: true });
    if (url === '/v1/assistant/write/stream') {
      expect(init?.method).toBe('POST');
      assistant(JSON.parse(init?.body as string));
      return new Response('data: {"draft":{"style":"English, synth-pop, bright drums, 112 BPM"}}\n\n');
    }
    if (url === '/v1/training/runs/run-id/checkpoints/listen') {
      expect(init?.method).toBe('POST');
      compare(JSON.parse(init?.body as string));
      return Response.json({ playlist_id: playlistId });
    }
    if (url === '/v1/library/playlists') return refresh();
    if (url === '/v1/library/songs') return Response.json(takes);
    return Response.json({});
  });
  const audioStarted = vi.fn();
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    if (!this.muted) audioStarted(this.getAttribute('src'));
    return Promise.resolve();
  });
  function Window() {
    useLibraryPlaylists();
    const [id, setId] = useState('');
    useEffect(() => {
      const openPlaylist = () => setId(window.location.pathname.slice('/playlist/'.length));
      window.addEventListener('popstate', openPlaylist);
      return () => window.removeEventListener('popstate', openPlaylist);
    }, []);
    return id ? <PlaylistDetail playlistId={id} currentSong={null} isPlaying={false}
      onBack={vi.fn()} onPlaySong={vi.fn()} onCreateHere={vi.fn()} onReuseHere={vi.fn()}
      onSelect={vi.fn()} onOpenLibraryTake={vi.fn()} notify={vi.fn()} onError={vi.fn()} /> : <TrainingPanel />;
  }
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const path = window.location.pathname;
  const press = async (text: string) => {
    const button = [...host.querySelectorAll('button')].find(item => item.textContent?.includes(text));
    expect(button?.disabled).toBe(false);
    await act(async () => button!.click());
  };
  const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  const typeStyle = async (value: string) => {
    const field = host.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    return field;
  };
  const submitButton = () => host.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!;
  queryClient.setQueryData(['library', 'playlists'], []);
  try {
    await act(async () => root.render(<QueryClientProvider client={queryClient}><Window /></QueryClientProvider>));
    await press('Training songs');
    await press('3 · trainingStepResult');
    await press('Compare all checkpoints');
    await typeStyle('synth-pop, upbeat, English');
    expect(assistant).not.toHaveBeenCalled();
    expect(compare).not.toHaveBeenCalled();
    await press('cancel');
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(compare).not.toHaveBeenCalled();

    await press('Compare all checkpoints');
    expect(submitButton().disabled).toBe(true);
    const example = host.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!;
    expect(example.placeholder).toBe('English, upbeat synth-pop, bright female vocals, shimmering synths, punchy drums, catchy chorus, 112 BPM');
    expect(example.value).toBe('');
    const field = await typeStyle('synth-pop, upbeat, English');
    expect(submitButton().disabled).toBe(false);
    expect(assistant).not.toHaveBeenCalled();
    const wand = host.querySelector<HTMLButtonElement>('[aria-label="writeStyle"]')!;
    expect(wand.disabled).toBe(false);
    await act(async () => wand.click());
    await flush();
    expect(assistant).toHaveBeenCalledExactlyOnceWith({
      target: 'style', style: 'synth-pop, upbeat, English', duration_seconds: 35, locale: 'en',
    });
    expect(field.value).toBe('English, synth-pop, bright drums, 112 BPM');
    await typeStyle('  English, modern pop, 110 BPM  ');
    expect(compare).not.toHaveBeenCalled();
    expect(submitButton().disabled).toBe(false);
    await act(async () => submitButton().click());
    expect(compare).toHaveBeenCalledExactlyOnceWith({ style: 'English, modern pop, 110 BPM' });
    expect(refresh).toHaveBeenCalledOnce();
    expect(window.location.pathname).toBe(path);
    await act(async () => finishPlaylists!(Response.json([playlist])));
    await flush();
    expect(window.location.pathname).toBe(`/playlist/${playlistId}`);
    const step = host.querySelector<HTMLInputElement>('input[role="combobox"][aria-label="B"]')!;
    expect(step.value).toBe('2. Step 1');
    await act(async () => step.click());
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent?.startsWith('3. Step 2'))!.click());
    const controls = host.querySelector('[role="tablist"]')?.parentElement;
    const playButton = controls?.querySelector<HTMLButtonElement>('button[aria-label^="Play"]');
    expect(playButton).toBeDefined();
    await act(async () => playButton!.click());
    expect(audioStarted).toHaveBeenCalledWith('/v1/library/media/take-2?v=1');
    expect(audioStarted).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    queryClient.clear();
    window.history.replaceState({}, '', path);
    play.mockRestore();
    vi.unstubAllGlobals();
  }
});
