import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../context/I18nContext';
import type { Song, YueJob, YueRequest } from '../types';
import { useGenerations, followsLocalProgress, keepingDeleted, pendingNotes, rowsFor, rowTaken, stillWaiting } from './generations';
import { librarySongsNow, queryClient, updateLibraryPlaylists, updateLibrarySongs } from './studioQueries';

it('recovers a paid track without a second generation or duplicate library row', async () => {
  const root = createRoot(document.createElement('div'));
  const id = 'openrouter-aaa';
  const song = { id: 'aaa', title: 'Saved', caption: '', lyrics: '', created_at: '2026-01-01T00:00:00Z', metadata: { job_id: id }, engine_id: 'openrouter' };
  const notify = vi.fn();
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/v1/music/jobs/' + id + '/recover' && init?.method === 'POST') {
      return Response.json({ id, status: 'completed', song: { id: song.id, audio_url: '', song } });
    }
    return Response.json([]);
  });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', request);
  let studio!: ReturnType<typeof useGenerations>;
  function Editor() {
    studio = useGenerations({ enabled: false, notify, onFinished: () => {} });
    return null;
  }
  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient },
      createElement(I18nProvider, { children: createElement(Editor) }))));
    await act(async () => studio.paidAction('ended_' + id, 'recover'));
    await act(async () => studio.paidAction('ended_' + id, 'recover'));
    expect(request.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url]) => url))
      .toEqual(['/v1/music/jobs/openrouter-aaa/recover', '/v1/music/jobs/openrouter-aaa/recover']);
    expect(librarySongsNow()?.map(entry => entry.id)).toEqual(['aaa']);
  } finally {
    act(() => root.unmount());
    queryClient.clear();
    vi.unstubAllGlobals();
  }
});

it.each([
  { name: 'a single track handed over early', language: 'ru', count: 1, earlyCounts: [1], notices: ['Трек готов'] },
  { name: 'a single requested track handed over at completion', language: 'ru', count: 1, asked: 1, earlyCounts: [], notices: ['Трек готов'] },
  { name: 'two tracks handed over across polls', language: 'ru', count: 2, earlyCounts: [1], notices: ['Трек готов', '2 трека готовы'] },
  { name: 'three tracks handed over across polls', language: 'ru', count: 3, earlyCounts: [1, 2], notices: ['Трек готов', '3 трека готовы'] },
  { name: 'five tracks handed over across polls', language: 'ru', count: 5, earlyCounts: [1, 2, 3], notices: ['Трек готов', '5 треков готовы'] },
  { name: 'twenty-one tracks handed over at completion', language: 'ru', count: 21, earlyCounts: [], notices: ['21 трек готов'] },
  { name: 'three tracks in English', language: 'en', count: 3, earlyCounts: [1], notices: ['Track ready', '3 tracks ready'] },
  { name: 'three tracks in Portuguese', language: 'pt', count: 3, earlyCounts: [1], notices: ['Faixa pronta', '3 faixas prontas'] },
  { name: 'three tracks in Chinese', language: 'zh', count: 3, earlyCounts: [1], notices: ['曲目已完成', '3 首曲目已完成'] },
  { name: 'three tracks in Japanese', language: 'ja', count: 3, earlyCounts: [1], notices: ['トラック完成', '3 トラック完成'] },
  { name: 'three tracks in Korean', language: 'ko', count: 3, earlyCounts: [1], notices: ['트랙 완료', '3개 트랙 완료'] },
  { name: 'four of four tracks', language: 'en', count: 4, earlyCounts: [], notices: ['4 tracks ready'] },
  { name: 'two of four tracks after memory clamping', language: 'en', count: 2, asked: 4, duplicate: true, earlyCounts: [], notices: ['2 tracks ready (2/4)'], noticeType: 'info' },
  { name: 'two of four without restoring the deleted early take', language: 'en', count: 2, asked: 4, removeEarly: true, earlyCounts: [1], notices: ['Track ready', '2 tracks ready (2/4)'], noticeType: 'info' },
  { name: 'none of four tracks', language: 'en', count: 0, planned: 4, earlyCounts: [], notices: ['Generation failed. Please try again.'], noticeType: 'error' },
  { name: 'one terminal track alongside a failed batch', language: 'en', count: 1, planned: 4, failed: true, earlyCounts: [], notices: ['Generation failed. Please try again.'], noticeType: 'error' },
  { name: 'three tracks of the local engine', language: 'en', count: 3, earlyCounts: [1], notices: ['Track ready', '3 tracks ready'], engine: 'yue2-cpp' },
  { name: 'a single track of the local engine handed over early', language: 'en', count: 1, earlyCounts: [1], notices: ['Track ready'], engine: 'yue2-cpp' },
] satisfies { name: string; language: string; count: number; earlyCounts: number[]; notices: string[]; engine?: string;
  asked?: number; planned?: number; duplicate?: boolean; removeEarly?: boolean; failed?: boolean; noticeType?: 'info' | 'error' }[])('announces readiness for $name', async ({ language, count, earlyCounts, notices, ...rest }) => {
  const engine = 'engine' in rest ? rest.engine : 'openrouter';
  const failed = 'failed' in rest && rest.failed;
  const removeEarly = 'removeEarly' in rest && rest.removeEarly;
  vi.stubGlobal('EventSource', class { onmessage = null; close() {} });
  const root = createRoot(document.createElement('div'));
  const notify = vi.fn();
  const onFinished = vi.fn();
  const onCompleted = vi.fn();
  const job: YueJob = {
    id: 'ready-job', engine_id: engine, submitted_at: 1, status: 'running', phase: 'running',
    message: '', style: '', lyrics: '', duration_seconds: 12,
    generation_settings: { lm_batch_size: 'planned' in rest ? rest.planned : count },
    tracks_asked: 'asked' in rest ? rest.asked : undefined,
    playlist_id: removeEarly ? 'batch-playlist' : undefined,
  };
  const tracks = Array.from({ length: count }, (_, index) => {
    const id = `track-${index + 1}`;
    return {
      id, audio_url: '', song: {
        id, title: id, caption: '', lyrics: '', created_at: '2026-01-01T00:00:00Z', metadata: { job_id: job.id }, engine_id: 'yue2',
      },
    };
  });
  let listed = [job];
  const noteWrites: string[] = [];
  vi.stubGlobal('fetch', async (path: string) => {
    if (path.endsWith('/note')) {
      noteWrites.push(path);
      return Response.json({ ...tracks[1].song, note: 'keep' });
    }
    if (path === '/v1/music/jobs') return Response.json(listed);
    if (path === `/v1/music/jobs/${job.id}`) return Response.json({
      ...job, status: failed ? 'failed' : 'completed',
      songs: 'duplicate' in rest && rest.duplicate ? [...tracks, tracks[0]] : tracks,
    });
    return Response.json([]);
  });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const previousLanguage = localStorage.getItem('language');
  localStorage.setItem('language', language);

  function Editor() {
    useGenerations({ enabled: true, notify, onFinished, onCompleted });
    return null;
  }

  const refetchJobs = () => act(async () => {
    await queryClient.refetchQueries({ queryKey: ['music', 'jobs'], exact: true });
    await new Promise(resolve => setTimeout(resolve, 0));
  });

  try {
    const playlistsKey = ['library', 'playlists'];
    if (removeEarly) queryClient.setQueryData(playlistsKey, [{ id: 'batch-playlist', songIds: [] }]);
    await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient },
      createElement(I18nProvider, { children: createElement(Editor) }))));
    await refetchJobs();
    expect(notify).not.toHaveBeenCalled();

    for (const earlyCount of earlyCounts) {
      const made = tracks.slice(0, earlyCount);
      listed = [{ ...job, songs: made }];
      await refetchJobs();
      expect(librarySongsNow()?.map(song => song.id)).toEqual(made.map(track => track.id).reverse());
      expect(notify.mock.calls).toEqual([[notices[0], 'success']]);
      expect(onFinished).not.toHaveBeenCalled();
    }

    if (removeEarly) await act(async () => {
      for (const id of rowsFor(`restored_${job.id}`, 4)) pendingNotes.set(id, 'keep');
      updateLibrarySongs(songs => songs.filter(song => song.id !== tracks[0].id));
      updateLibraryPlaylists(lists => lists.map(list => ({ ...list, songIds: [] })));
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    const kept = removeEarly ? tracks.slice(1) : tracks;
    listed = [];
    await refetchJobs();
    await refetchJobs();
    expect(onFinished).toHaveBeenCalledTimes(count > 0 && !failed ? 1 : 0);
    expect(new Set((librarySongsNow() ?? []).map(song => song.id))).toEqual(new Set(kept.map(track => track.id)));
    expect(librarySongsNow() ?? []).toHaveLength(kept.length);
    expect(notify.mock.calls).toEqual(notices.map((message, index) => [
      message, index === notices.length - 1 && 'noticeType' in rest ? rest.noticeType : 'success',
    ]));
    if (removeEarly) {
      expect(noteWrites).toEqual([`/v1/library/songs/${tracks[1].id}/note`]);
      expect(queryClient.getQueryData(playlistsKey)).toEqual([{ id: 'batch-playlist', songIds: [tracks[1].id] }]);
      expect(onFinished.mock.calls[0][1].map((song: Song) => song.id)).toEqual([tracks[1].id]);
      expect(onCompleted.mock.calls[0][1].map((song: Song) => song.id)).toEqual([tracks[1].id]);
    }
  } finally {
    act(() => root.unmount());
    if (removeEarly) for (const id of rowsFor(`restored_${job.id}`, 4)) pendingNotes.delete(id);
    queryClient.clear();
    if (previousLanguage === null) localStorage.removeItem('language');
    else localStorage.setItem('language', previousLanguage);
    vi.unstubAllGlobals();
  }
});

it.each(['failed', 'cancelled'] as const)('announces an early track again when a job that ended as %s comes back', async ended => {
  vi.stubGlobal('EventSource', class { onmessage = null; close() {} });
  const root = createRoot(document.createElement('div'));
  const notify = vi.fn();
  const job: YueJob = {
    id: 'ended-job', engine_id: 'openrouter', submitted_at: 1, status: 'running', phase: 'running',
    message: '', style: '', lyrics: '', duration_seconds: 12, generation_settings: {},
  };
  const track = (id: string) => ({
    id, audio_url: '', song: { id, title: id, caption: '', lyrics: '', created_at: '2026-01-01T00:00:00Z', metadata: { job_id: job.id }, engine_id: 'yue2' },
  });
  let listed: YueJob[] = [{ ...job, songs: [track('first')] }];
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/v1/music/jobs') return Response.json(listed);
    if (path === `/v1/music/jobs/${job.id}`) return Response.json({
      ...job, status: ended, songs: [track('first'), track('last-result'), track('last-result')],
    });
    return Response.json([]);
  });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const previousLanguage = localStorage.getItem('language');
  localStorage.setItem('language', 'en');
  function Editor() {
    useGenerations({ enabled: true, notify, onFinished: () => {} });
    return null;
  }
  const refetchJobs = () => act(async () => {
    await queryClient.refetchQueries({ queryKey: ['music', 'jobs'], exact: true });
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient },
      createElement(I18nProvider, { children: createElement(Editor) }))));
    await refetchJobs();
    expect(notify.mock.calls).toEqual([['Track ready', 'success']]);

    listed = [];
    await refetchJobs();
    await refetchJobs();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(librarySongsNow()?.map(song => song.id)).toEqual(['last-result', 'first']);

    listed = [{ ...job, songs: [track('second')] }];
    await refetchJobs();
    expect(notify.mock.calls.filter(call => call[0] === 'Track ready')).toHaveLength(2);
    expect(librarySongsNow()?.map(song => song.id)).toEqual(['second', 'last-result', 'first']);
  } finally {
    act(() => root.unmount());
    queryClient.clear();
    if (previousLanguage === null) localStorage.removeItem('language');
    else localStorage.setItem('language', previousLanguage);
    vi.unstubAllGlobals();
  }
});

it.each([
  { accepted: true, engine: 'openrouter', source: { kind: 'openrouter', model: 'test/music' } },
  { accepted: false, engine: 'openrouter', source: { kind: 'openrouter', model: 'test/music' } },
  { accepted: true, engine: 'audio.cpp', source: { kind: 'audio_cpp', model: 'minimax_music3' } },
] satisfies { accepted: boolean; engine: string; source: YueRequest['music_source'] }[])(
  'labels a $engine card before acknowledgement and cancels when the job ID arrives', async ({ accepted, engine, source }) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.createElement('div'));
  const notify = vi.fn();
  let release!: (response: Response) => void;
  const submitted = new Promise<Response>(resolve => { release = resolve; });
  const job = { id: 'fixture-job', engine_id: engine, submitted_at: 1, status: 'running', generation_settings: {} };
  const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/v1/music/jobs' && init?.method === 'POST') return submitted;
    if (path === '/v1/music/jobs/fixture-job' && init?.method === 'POST') {
      return accepted ? Response.json({ ...job, status: 'cancelled' }) : new Response(null, { status: 503 });
    }
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetcher);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let studio!: ReturnType<typeof useGenerations>;
  function Editor() {
    studio = useGenerations({ enabled: false, notify, onFinished: () => {} });
    return null;
  }
  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client },
      createElement(I18nProvider, { children: createElement(Editor) }))));
    let generation!: Promise<void>;
    act(() => { generation = studio.generate({ style: 'piano', lyrics: 'verse', music_source: source }); });
    expect(studio.songs[0]).toMatchObject({ ditModel: engine, isGenerating: true, stage: 'stageGeneratingTrack' });
    await act(async () => studio.cancelAll());
    expect(studio.isGenerating).toBe(true);
    await act(async () => { release(Response.json(job)); await generation; });
    expect(fetcher).toHaveBeenCalledWith('/v1/music/jobs/fixture-job', { method: 'POST' });
    expect(studio.isGenerating).toBe(!accepted);
    if (!accepted) expect(notify).toHaveBeenCalledWith(expect.stringContaining('503'), 'error');
  } finally {
    act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});

describe('Flash preview ownership', () => {
  const request: YueRequest = { style: 'piano', lyrics: '', parameters: { stream: true } };
  const job: YueJob = {
    id: 'flash', engine_id: 'recipe-v1', submitted_at: 1, status: 'running', phase: 'running',
    message: '', style: '', lyrics: '', duration_seconds: 12,
    generation_settings: { recipe: {}, parameters: request.parameters },
  };
  const completed: YueJob = {
    ...job, status: 'completed', song: { id: 'made', audio_url: '', song: {
      id: 'made', title: 'Made', caption: '', lyrics: '', engine_id: 'recipe-v1',
      created_at: '2026-01-01T00:00:00Z', metadata: { job_id: job.id },
    } },
  };
  const controller = () => ({
    arm: vi.fn((): number | null => 17), start: vi.fn(), finish: vi.fn(), stop: vi.fn(),
    updateVolume: vi.fn(), dispose: vi.fn(),
  });
  let root: ReturnType<typeof createRoot> | undefined;
  let studio: ReturnType<typeof useGenerations>;
  function Editor() {
    studio = useGenerations({ enabled: false, notify: vi.fn(), onFinished: vi.fn() });
    return null;
  }
  async function mount() {
    const post = vi.fn(async (): Promise<Response> => Response.json(job));
    const read = vi.fn(async (): Promise<Response> => Response.json(completed));
    const stop = vi.fn(async (): Promise<Response> => Response.json({ ...job, status: 'cancelled' }));
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (path === '/v1/music/jobs' && init?.method === 'POST') return post();
      if (path === '/v1/music/jobs/flash' || path === '/v1/music/jobs/late') {
        return init?.method === 'POST' ? stop() : read();
      }
      return Response.json([]);
    });
    root = createRoot(document.createElement('div'));
    await act(async () => root!.render(createElement(QueryClientProvider, { client: queryClient },
      createElement(I18nProvider, { children: createElement(Editor) }))));
    return { post, read, stop, preview: controller() };
  }
  function unmount() {
    act(() => root?.unmount());
    root = undefined;
  }
  afterEach(() => {
    unmount();
    queryClient.clear();
    vi.unstubAllGlobals();
  });
  const poll = (jobs: YueJob[]) => act(async () => {
    queryClient.setQueryData(['music', 'jobs'], jobs);
    await new Promise(resolve => setTimeout(resolve, 10));
  });

  it('starts only the submitted job on its first running poll and leaves successful audio playing', async () => {
    const { post, preview } = await mount();
    const queued: YueJob = { ...job, status: 'queued' };
    const restored = { ...job, id: 'restored' };
    post.mockResolvedValueOnce(Response.json(queued));
    await act(async () => studio.generate(request, preview));
    await poll([restored, queued]);
    expect(preview.start).not.toHaveBeenCalled();
    await poll([restored, job]);
    await poll([{ ...job, phase: 'encoding' }, restored]);
    expect(preview.start).toHaveBeenCalledExactlyOnceWith(17, job.id);
    await poll([restored]);
    unmount();
    expect(preview.finish).toHaveBeenCalledExactlyOnceWith(job.id, false, 17);
    expect(preview.stop).not.toHaveBeenCalled();
  });

  it('matches a late queued acknowledgement to the exact running job already polled', async () => {
    const { post, preview } = await mount();
    let release!: (response: Response) => void;
    post.mockImplementationOnce(() => new Promise<Response>(resolve => { release = resolve; }));
    let submission!: Promise<void>;
    act(() => { submission = studio.generate(request, preview); });
    const listed = { ...job, client_ref: studio.songs[0].id };
    const other = { ...job, id: 'other' };
    await poll([other, listed]);
    expect(preview.start).not.toHaveBeenCalled();
    await act(async () => {
      release(Response.json({ ...listed, status: 'queued' }));
      await submission;
    });
    expect(preview.start).toHaveBeenCalledExactlyOnceWith(17, job.id);
    await poll([other]);
    expect(preview.finish).toHaveBeenCalledExactlyOnceWith(job.id, false, 17);
  });

  it('settles a late queued acknowledgement when its song and empty list arrived first', async () => {
    const { post, read, preview } = await mount();
    let release!: (response: Response) => void;
    post.mockImplementationOnce(() => new Promise<Response>(resolve => { release = resolve; }));
    let submission!: Promise<void>;
    act(() => { submission = studio.generate(request, preview); });
    await poll([]);
    await act(async () => {
      updateLibrarySongs(() => [song('made', { madeByJob: job.id })]);
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    expect(studio.songs.some(entry => entry.madeByJob === job.id)).toBe(true);
    expect(read).not.toHaveBeenCalled();
    await act(async () => {
      release(Response.json({ ...job, status: 'queued' }));
      await submission;
    });
    expect(read).toHaveBeenCalledOnce();
    expect(preview.start).not.toHaveBeenCalled();
    expect(preview.finish).toHaveBeenCalledExactlyOnceWith(job.id, false, 17);
  });

  it('starts immediately on POST and finishes once on cancel despite stale running polls', async () => {
    const { preview } = await mount();
    await act(async () => {
      await studio.generate(request, preview);
      expect(preview.start).toHaveBeenCalledExactlyOnceWith(17, job.id);
    });
    await act(async () => studio.cancel(job.id));
    await poll([job]);
    expect(preview.start).toHaveBeenCalledOnce();
    expect(preview.finish).toHaveBeenCalledExactlyOnceWith(job.id, true, 17);
  });

  it.each(['cancel', 'cancelAll'])('honours local stop but keeps the song if completion beats %s', async action => {
    const { stop, preview } = await mount();
    await act(async () => studio.generate(request, preview));
    stop.mockResolvedValueOnce(Response.json(completed));
    await act(async () => action === 'cancel' ? studio.cancel(job.id) : studio.cancelAll());
    await poll([]);
    expect(studio.songs.filter(entry => entry.id === 'made')).toHaveLength(1);
    expect(preview.finish).toHaveBeenCalledExactlyOnceWith(job.id, true, 17);
    expect(preview.start).toHaveBeenCalledOnce();
  });

  it('does not restart stopped audio or discard a song after a rejected cancellation', async () => {
    const { stop, preview } = await mount();
    await act(async () => studio.generate(request, preview));
    stop.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await act(async () => studio.cancel(job.id));
    await poll([job]);
    await poll([]);
    expect(studio.songs.filter(entry => entry.id === 'made')).toHaveLength(1);
    expect(preview.finish).toHaveBeenCalledExactlyOnceWith(job.id, true, 17);
    expect(preview.start).toHaveBeenCalledOnce();
  });

  it('does not start a queued preview during cancellation', async () => {
    const { post, stop, preview } = await mount();
    post.mockResolvedValueOnce(Response.json({ ...job, status: 'queued' }));
    await act(async () => studio.generate(request, preview));
    let release!: (response: Response) => void;
    stop.mockImplementationOnce(() => new Promise<Response>(resolve => { release = resolve; }));
    const pending = studio.cancel(job.id);
    await poll([job]);
    expect(preview.start).not.toHaveBeenCalled();
    await act(async () => {
      release(Response.json({ ...job, status: 'cancelled' }));
      await pending;
    });
    expect(preview.finish).toHaveBeenCalledExactlyOnceWith(job.id, true, 17);
  });

  it('uses the individual job read for running and releases on read error', async () => {
    const { post, read, preview } = await mount();
    post.mockResolvedValueOnce(Response.json({ ...job, status: 'queued' }));
    read.mockResolvedValueOnce(Response.json(job)).mockRejectedValueOnce(new Error('read failed'));
    await act(async () => studio.generate(request, preview));
    await poll([]);
    expect(preview.start).toHaveBeenCalledExactlyOnceWith(17, job.id);
    await poll([{ ...job, id: 'other' }]);
    expect(preview.finish).toHaveBeenCalledExactlyOnceWith(job.id, true, 17);
  });

  it('releases queued previews on consecutive list errors even with cached data', async () => {
    const { post, preview } = await mount();
    const queued: YueJob = { ...job, status: 'queued' };
    await poll([]);
    for (const token of [17, 18]) {
      const submitted = { ...queued, id: `queued-${token}` };
      preview.arm.mockReturnValueOnce(token);
      post.mockResolvedValueOnce(Response.json(submitted));
      await act(async () => studio.generate(request, preview));
      await act(async () => {
        await expect(queryClient.fetchQuery({
          queryKey: ['music', 'jobs'], retry: false, staleTime: 0,
          queryFn: async () => { throw new Error('list failed'); },
        })).rejects.toThrow('list failed');
        await new Promise(resolve => setTimeout(resolve, 10));
      });
      expect(preview.finish).toHaveBeenLastCalledWith(submitted.id, true, token);
    }
    await poll([17, 18].map(token => ({ ...job, id: `queued-${token}` })));
    expect(preview.finish).toHaveBeenCalledTimes(2);
    expect(preview.start).not.toHaveBeenCalled();
  });

  it.each(['POST', 'list', 'settle'])('treats an empty completion from %s as a failure', async source => {
    const { post, read, preview } = await mount();
    const empty: YueJob = { ...job, status: 'completed', songs: [] };
    if (source === 'POST') post.mockResolvedValueOnce(Response.json(empty));
    if (source === 'settle') {
      post.mockResolvedValueOnce(Response.json({ ...job, status: 'queued' }));
      read.mockResolvedValueOnce(Response.json(empty));
    }
    await act(async () => studio.generate(request, preview));
    if (source === 'list') await poll([empty]);
    if (source === 'settle') await poll([]);
    if (source === 'list') expect(preview.start).toHaveBeenCalledExactlyOnceWith(17, job.id);
    else expect(preview.start).not.toHaveBeenCalled();
    expect(preview.finish).toHaveBeenCalledExactlyOnceWith(job.id, true, 17);
  });

  it.each(['failed', 'cancelled', 'completed'] as const)('finishes a fast %s POST before start', async status => {
    const { post, preview } = await mount();
    post.mockResolvedValueOnce(Response.json({ ...completed, status }));
    await act(async () => studio.generate(request, preview));
    expect(preview.finish).toHaveBeenCalledExactlyOnceWith(job.id, status !== 'completed', 17);
    expect(preview.start).not.toHaveBeenCalled();
    expect(preview.stop).not.toHaveBeenCalled();
  });

  it.each(['reject', 'empty', 'network'])('releases an unbound token on %s', async failure => {
    const { post, preview } = await mount();
    if (failure === 'network') post.mockRejectedValueOnce(new Error('offline'));
    else post.mockResolvedValueOnce(failure === 'empty' ? new Response(null) : Response.json({}, { status: 400 }));
    await act(async () => studio.generate(request, preview));
    expect(preview.stop).toHaveBeenCalledExactlyOnceWith(17);
    expect(preview.finish).not.toHaveBeenCalled();
  });

  it.each(['cancelAll', 'unmount'])('drops pending and bound previews on %s before a late acknowledgement', async action => {
    const { post, preview } = await mount();
    await act(async () => studio.generate(request, preview));
    const pending = controller();
    let release!: (response: Response) => void;
    post.mockImplementationOnce(() => new Promise<Response>(resolve => { release = resolve; }));
    let submission!: Promise<void>;
    act(() => { submission = studio.generate(request, pending); });
    if (action === 'cancelAll') await act(async () => studio.cancelAll());
    else unmount();
    expect(preview.finish).toHaveBeenCalledExactlyOnceWith(job.id, true, 17);
    expect(pending.stop).toHaveBeenCalledExactlyOnceWith(17);
    await act(async () => {
      release(Response.json({ ...job, id: 'late' }));
      await submission;
    });
    expect(pending.start).not.toHaveBeenCalled();
    expect(pending.stop).toHaveBeenCalledOnce();
  });

  it('keeps reverse acknowledgements, busy submissions and late rejection isolated by token', async () => {
    const { post, preview } = await mount();
    preview.arm.mockReturnValueOnce(11).mockReturnValueOnce(null);
    let reject!: (response: Response) => void;
    post.mockImplementationOnce(() => new Promise<Response>(resolve => { reject = resolve; }))
      .mockResolvedValueOnce(Response.json({ ...job, id: 'busy' }));
    let first!: Promise<void>;
    act(() => { first = studio.generate(request, preview); });
    expect(preview.arm.mock.invocationCallOrder[0]).toBeLessThan(post.mock.invocationCallOrder[0]);
    await act(async () => studio.generate(request, preview));
    await act(async () => studio.generate(request, preview));
    await act(async () => { reject(new Response(null, { status: 400 })); await first; });
    post.mockResolvedValueOnce(Response.json({ ...job, id: 'repeat' }))
      .mockResolvedValueOnce(Response.json({ ...job, id: 'offline' }));
    await act(async () => studio.generate(request));
    await act(async () => studio.generate({ ...request, parameters: { stream: false } }, preview));
    await poll(['busy', 'repeat', 'offline', job.id].map(id => ({ ...job, id })));
    expect(preview.arm).toHaveBeenCalledTimes(3);
    expect(preview.stop).toHaveBeenCalledExactlyOnceWith(11);
    expect(preview.start).toHaveBeenCalledExactlyOnceWith(17, job.id);
    expect(preview.finish).not.toHaveBeenCalled();
  });
});

it('shows the stages of the polled audio.cpp job on the same card', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.createElement('div'));
  const job: YueJob = {
    id: 'audio-cpp-test', engine_id: 'audio.cpp', submitted_at: 1,
    status: 'running', phase: 'preparing', message: 'HeartMuLa through audio.cpp.',
    style: 'piano', lyrics: '', duration_seconds: 12, generation_settings: {},
  };
  vi.stubGlobal('fetch', async (path: string) => Response.json(path === '/v1/music/jobs' ? [job] : []));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let studio!: ReturnType<typeof useGenerations>;
  function Editor() {
    studio = useGenerations({ enabled: true, notify: vi.fn(), onFinished: () => {} });
    return null;
  }
  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client },
      createElement(I18nProvider, { children: createElement(Editor) }))));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(studio.songs[0]).toMatchObject({
      id: 'restored_audio-cpp-test', isGenerating: true, stage: 'stageStartingTrack',
    });
    expect(studio.songs[0].streaming).toBeFalsy();
    job.generation_settings = { recipe: { title: 'Night Singer' }, parameters: { stream: true } };
    for (const [phase, stage] of [['synthesizing', 'stageGeneratingTrack'], ['encoding', 'stageEncodingTrack']]) {
      job.phase = phase;
      await act(async () => {
        await client.refetchQueries({ queryKey: ['music', 'jobs'], exact: true });
        await new Promise(resolve => setTimeout(resolve, 0));
      });
      expect(studio.songs[0]).toMatchObject({ id: 'restored_audio-cpp-test', isGenerating: true, streaming: true, stage });
      expect(studio.songs[0].progress).toBeUndefined();
    }
  } finally {
    act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});

it('names the stages of a native ACE-Step job in the window language, not the service text', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.createElement('div'));
  const job: YueJob = {
    id: 'ace-test', engine_id: 'acestep-cpp', submitted_at: 1,
    status: 'running', phase: 'preparing', message: '',
    style: 'folk', lyrics: '', duration_seconds: 12, generation_settings: {},
  };
  vi.stubGlobal('fetch', async (path: string) => Response.json(path === '/v1/music/jobs' ? [job] : []));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let studio!: ReturnType<typeof useGenerations>;
  function Editor() {
    studio = useGenerations({ enabled: true, notify: vi.fn(), onFinished: () => {} });
    return null;
  }
  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client },
      createElement(I18nProvider, { children: createElement(Editor) }))));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(studio.songs[0]).toMatchObject({ stage: 'stagePlanningTrack', stageDetail: undefined });
    job.phase = 'synthesizing';
    await act(async () => {
      await client.refetchQueries({ queryKey: ['music', 'jobs'], exact: true });
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(studio.songs[0]).toMatchObject({ stage: 'stageRenderingTrack', stageDetail: undefined });
  } finally {
    act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});

it('keeps cloud, audio.cpp and finished cards out of native progress updates', () => {
  const running = { jobId: 'job', isGenerating: true };
  expect(followsLocalProgress(song('native', { ...running, ditModel: 'yue2-cpp' }))).toBe(true);
  for (const engine of ['hotstep', 'acestep-cpp', 'minimaxmusic-cpp', 'signed-custom']) {
    expect(followsLocalProgress(song(engine, { ...running, ditModel: engine }))).toBe(false);
  }
  expect(followsLocalProgress(song('signed', { ...running, ditModel: 'yue2-cpp', jobId: 'signed-fixture' }))).toBe(false);
  expect(followsLocalProgress(song('unknown', running))).toBe(false);
  expect(followsLocalProgress(song('cloud', { ...running, ditModel: 'openrouter' }))).toBe(false);
  expect(followsLocalProgress(song('music3', { ...running, ditModel: 'audio.cpp' }))).toBe(false);
  expect(followsLocalProgress(song('done', { ...running, isGenerating: false }))).toBe(false);
});

const song = (id: string, fields: Partial<Song> = {}): Song => ({
  id,
  title: id,
  style: '',
  lyrics: '',
  coverUrl: '',
  duration: '--:--',
  createdAt: new Date(0),
  tags: [],
  ...fields,
});

describe('the rows of a job of several tracks', () => {
  it('gives a job a row a track, the first of them the card its request began as', () => {
    expect(rowsFor('temp_1', 1)).toEqual(['temp_1']);
    expect(rowsFor('temp_1', 3)).toEqual(['temp_1', 'temp_1~2', 'temp_1~3']);
  });

  it('keeps a card for each track the library does not hold yet, the lower cards leaving first', () => {
    const rows = rowsFor('temp_1', 3);
    const cards = [...rows.map(id => song(id, { jobId: 'job' })), song('temp_2'), song('other', { jobId: 'single' })];
    const rowsOfJob = new Map([['job', rows], ['single', ['other']]]);
    const waiting = (made: Song[], single: Song[] = []) => stillWaiting(cards, new Map([['job', made], ['single', single]]), rowsOfJob).map(entry => entry.id);

    expect(waiting([])).toEqual(['temp_1', 'temp_1~2', 'temp_1~3', 'temp_2', 'other']);
    expect(waiting([song('first')])).toEqual(['temp_1', 'temp_1~2', 'temp_2', 'other']);
    expect(waiting([song('second'), song('first')])).toEqual(['temp_1', 'temp_2', 'other']);
    expect(waiting([song('third'), song('second'), song('first')])).toEqual(['temp_2', 'other']);
    expect(waiting([], [song('made')])).toEqual(['temp_1', 'temp_1~2', 'temp_1~3', 'temp_2']);
  });

  it('draws each song in the row of the card it took the place of, so no row moves as songs arrive', () => {
    const rows = rowsFor('temp_1', 3);
    const [first, second, third] = [song('first'), song('second'), song('third')];

    expect(rowTaken(rows, [first], first)).toBe('temp_1~3');
    expect(rowTaken(rows, [second, first], second)).toBe('temp_1~2');
    expect(rowTaken(rows, [second, first], first)).toBe('temp_1~3');
    expect(rowTaken(rows, [third, second, first], third)).toBe('temp_1');
    expect(rowTaken(['only'], [first], first)).toBe('only');
    expect(rowTaken(['only'], [second, first], second)).toBeUndefined();
  });

  it('keeps the place of a song deleted while its job still runs, so cards and rows do not shift', () => {
    const rows = rowsFor('temp_1', 3);
    const [a, b, c] = [song('a'), song('b'), song('c')];
    const known = new Map([['job', [b, a]], ['old', [song('x')]]]);

    // the first song was deleted: the library lists the second alone, then the third arrives
    const afterDelete = keepingDeleted(new Map([['job', [b]]]), known);
    expect(afterDelete.get('job')?.map(entry => entry.id)).toEqual(['b', 'a']);
    expect(rowTaken(rows, afterDelete.get('job')!, b)).toBe('temp_1~2');
    const cards = rows.map(id => song(id, { jobId: 'job' }));
    expect(stillWaiting(cards, afterDelete, new Map([['job', rows]])).map(entry => entry.id)).toEqual(['temp_1']);

    const withThird = keepingDeleted(new Map([['job', [c, b]]]), afterDelete);
    expect(withThird.get('job')?.map(entry => entry.id)).toEqual(['c', 'b', 'a']);
    expect(rowTaken(rows, withThird.get('job')!, c)).toBe('temp_1');
    expect(stillWaiting(cards, withThird, new Map([['job', rows]]))).toEqual([]);
    // a job whose songs are all deleted is still remembered
    expect(afterDelete.get('old')?.map(entry => entry.id)).toEqual(['x']);
  });
});

it('updates two jobs independently and keeps an in-flight stop out of the YuE2 log', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.createElement('div'));
  const native: YueJob = {
    id: 'yue2-job', engine_id: 'yue2-cpp', submitted_at: 2, status: 'running', phase: 'running',
    message: '', style: '', lyrics: '', duration_seconds: 4, generation_settings: {},
  };
  const other: YueJob = {
    ...native, id: 'hotstep-job', engine_id: 'hotstep', submitted_at: 1, status: 'queued',
    phase: 'queued', message: 'Waiting for HOT-Step',
  };
  const song = { id: '01', title: 'Finished track', caption: '', lyrics: '',
    engine_id: 'yue2-cpp', created_at: '2026-01-01T00:00:00Z' };
  const tracks = [song, { ...song, id: '02' }].map(item => ({ id: item.id, audio_url: '', song: item }));
  let listed = [other, native];
  const onFinished = vi.fn();
  let stop: YueJob = { ...other, status: 'running', message: 'Stopping HOT-Step' };
  const sources: ProgressSource[] = [];
  class ProgressSource {
    onmessage?: (event: { data: string }) => void;
    constructor() { sources.push(this); }
    close() {}
  }
  vi.stubGlobal('EventSource', ProgressSource);
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/v1/music/jobs') return Response.json(listed);
    if (path === '/v1/music/jobs/hotstep-job' && init?.method === 'POST') {
      listed = stop.status === 'cancelled' ? [native] : [stop, native];
      return Response.json(stop);
    }
    if (path === '/v1/music/jobs/yue2-job') {
      return Response.json({ ...native, status: 'completed', songs: tracks });
    }
    return Response.json([]);
  }));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let studio!: ReturnType<typeof useGenerations>;
  function Editor() {
    studio = useGenerations({ enabled: true, notify: () => {}, onFinished });
    return null;
  }
  const row = (id: string) => studio.songs.find(entry => entry.jobId === id);
  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client },
      createElement(I18nProvider, { children: createElement(Editor) }))));
    await act(async () => { await client.refetchQueries({ queryKey: ['music', 'jobs'] }); await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(row(other.id)).toMatchObject({ stage: 'stageWaitingInQueue' });
    expect(row(other.id)?.stageDetail).toBeUndefined();
    expect(sources).toHaveLength(1);
    act(() => sources[0].onmessage?.({ data: JSON.stringify({ stage: 'semantic', fraction: .4, detail: '4/10' }) }));
    expect(row(native.id)).toMatchObject({ progress: .4, stageDetail: '4/10' });
    expect(row(other.id)).toMatchObject({ stage: 'stageWaitingInQueue' });
    expect(row(other.id)?.progress).toBeUndefined();

    listed = [{ ...other, status: 'running', message: 'HOT-Step is rendering' }, native];
    await act(async () => { await client.refetchQueries({ queryKey: ['music', 'jobs'] }); await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(row(other.id)).toMatchObject({ stage: 'stageGeneratingTrack' });
    expect(row(other.id)?.stageDetail).toBeUndefined();

    await act(async () => studio.cancel(other.id));
    expect(row(other.id)).toMatchObject({ isGenerating: true, stage: 'stageStopping' });
    stop = { ...stop, status: 'cancelled' };
    await act(async () => studio.cancel(other.id));
    expect(row(other.id)).toMatchObject({ isGenerating: false, stage: 'cancelled', stageDetail: undefined });
    act(() => sources[0].onmessage?.({ data: JSON.stringify({ stage: 'semantic', fraction: .5, detail: '5/10' }) }));
    expect(row(native.id)).toMatchObject({ isGenerating: true, progress: .5 });
    expect(row(other.id)).toMatchObject({ stage: 'cancelled', progress: undefined });
    listed = [{ ...native, songs: tracks.slice(0, 1) }];
    await act(async () => { await client.refetchQueries({ queryKey: ['music', 'jobs'] }); await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(onFinished).not.toHaveBeenCalled();

    listed = [];
    await act(async () => { await client.refetchQueries({ queryKey: ['music', 'jobs'] }); await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(onFinished).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.arrayContaining([
      expect.objectContaining({ id: '01' }), expect.objectContaining({ id: '02' }),
    ]));
    await act(async () => { await client.refetchQueries({ queryKey: ['music', 'jobs'] }); await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(onFinished).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});
