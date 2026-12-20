import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFORMER_STEMS } from './separationStems';
import { cancelDjSeparation, djEngineReady, installDjSeparationEngine, readDjNativeStems, readDjSeparationStatus, startDjSeparation, type DjSeparationStatus } from './djSeparation';

afterEach(() => vi.unstubAllGlobals());

describe('DJ native stem separation', () => {
  it.each(['deformer_s', 'deformer_m'] as const)('requires explicit readiness for %s even when selected', engine => {
    const status: DjSeparationStatus = {
      engine, ready: true, settings: { runtime: 'auto', stems: [...DEFORMER_STEMS] }, run: null,
    };
    expect(djEngineReady(status, engine)).toBe(false);
    const engines = { htdemucs: { ready: true }, roformer: { ready: true } };
    for (const ready of [false, true]) {
      status.engines = { ...engines, [engine]: { ready } };
      expect(djEngineReady(status, engine)).toBe(ready);
      expect(djEngineReady(status, engine === 'deformer_s' ? 'deformer_m' : 'deformer_s')).toBe(false);
    }
  });

  it('requires literal SW readiness regardless of selection, settings or other engines', () => {
    const status: DjSeparationStatus = {
      engine: 'bs_roformer_sw', ready: true, run: null,
      settings: { engine: 'bs_roformer_sw', runtime: 'auto', stems: [] },
    };
    expect(djEngineReady(status, 'bs_roformer_sw')).toBe(false);
    status.engines = { htdemucs: { ready: true }, roformer: { ready: true } };
    expect(djEngineReady(status, 'bs_roformer_sw')).toBe(false);
    for (const ready of [false, null, 'true', 1]) {
      Object.assign(status.engines, { bs_roformer_sw: { ready } });
      expect(djEngineReady(status, 'bs_roformer_sw')).toBe(false);
    }
    status.engine = 'htdemucs';
    status.ready = false;
    status.engines.bs_roformer_sw = { ready: true };
    expect(djEngineReady(status, 'bs_roformer_sw')).toBe(true);
  });

  it.each(['deformer_s', 'deformer_m', 'bs_roformer_sw'] as const)('installs and starts %s without writing settings', async engine => {
    const fetcher = vi.fn(async (_url: string, _options?: RequestInit) => Response.json({ started: true }));
    vi.stubGlobal('fetch', fetcher);
    await installDjSeparationEngine(engine);
    await startDjSeparation('song/a', engine);
    expect(fetcher.mock.calls.map(([url, options]) => ({
      url, method: options?.method, body: JSON.parse(String(options?.body)),
    }))).toEqual([
      { url: '/v1/separation/runtime/install', method: 'POST', body: { asset_id: engine } },
      { url: '/v1/library/songs/song%2Fa/stems', method: 'POST', body: { engine } },
    ]);
  });

  it('reports engine-specific readiness without confusing the selected engine with the other', () => {
    const status = {
      ready: false, engine: 'roformer', settings: { runtime: 'auto', stems: ['vocals', 'instrumental'] },
      run: null, engines: { htdemucs: { ready: true }, roformer: { ready: false } },
    } as DjSeparationStatus;
    expect(djEngineReady(status, 'htdemucs')).toBe(true);
    expect(djEngineReady(status, 'roformer')).toBe(false);
    expect(djEngineReady(null, 'roformer')).toBe(false);
  });

  it('one-click installs the chosen native engine using the existing backend route', async () => {
    const requests: Array<{ url: string; options?: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
      requests.push({ url, options });
      return new Response(JSON.stringify({ started: true }), { status: 200 });
    }));
    await installDjSeparationEngine('roformer');
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe('/v1/separation/runtime/install');
    expect(requests[0].options?.method).toBe('POST');
    expect(JSON.parse(requests[0].options?.body as string)).toEqual({ asset_id: 'roformer' });
  });

  it('uses the latest completed run instead of leftover audio from older separations', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      stems: ['vocals', 'drums', 'bass', 'instrumental'],
      run: { song_id: 'song-a', done: true, stems: ['vocals', 'instrumental'] },
    }), { status: 200 })));
    expect(await readDjNativeStems('song-a')).toEqual(['vocals', 'instrumental']);
  });

  it('avoids mixing stems left by different engines after restart', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      stems: ['vocals', 'drums', 'bass', 'instrumental'], run: null,
    })));
    expect(await readDjNativeStems('song-a')).toEqual([]);
  });

  it('accepts the six SW stems in run order but rejects a mix with instrumental', async () => {
    const stems = ['bass', 'drums', 'other', 'vocals', 'guitar', 'piano'];
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      stems: ['instrumental', ...stems].reverse(),
      run: { song_id: 'song-a', done: true, stems },
    })));
    expect(await readDjNativeStems('song-a', stems)).toEqual(stems);
    expect(await readDjNativeStems('song-a', [...stems, 'instrumental'])).toEqual([]);
  });

  it('selects a completed DeFormer run in reported order despite leftover files', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      stems: ['instrumental', 'other', 'guitar', ...DEFORMER_STEMS].reverse(),
      run: { song_id: 'song-a', done: true, stems: [...DEFORMER_STEMS, 'keys'] },
    })));
    expect(await readDjNativeStems('song-a')).toEqual(DEFORMER_STEMS);
  });

  it.each([
    ['vocals', 'instrumental'],
    ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'],
    ['sfx', 'drums', 'sitar'],
    [...DEFORMER_STEMS],
  ].map(stems => ({ stems })))('keeps a compatible disk set without a run: $stems', async ({ stems }) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ stems: [...stems, '../keys', stems[0], 'unknown'] })));
    expect(await readDjNativeStems('song-a')).toEqual(stems);
  });

  it.each([
    { done: false }, { done: 'true' }, { error: 'failed' }, { code: 'cancelled' },
    { song_id: 'song-b' }, { stems: ['vocals', 'keys'] }, { stems: ['guitar', 'strings'] },
    { stems: null }, { stems: 'strings' }, { stems: [] }, { stems: ['strings', '../vocals'] },
  ])('does not use an invalid global run to resolve mixed files: %j', async overrides => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      stems: ['vocals', 'strings', 'guitar'],
      run: { song_id: 'song-a', done: true, stems: ['strings'], ...overrides },
    })));
    expect(await readDjNativeStems('song-a')).toEqual([]);
  });

  it.each(['queued', 'separating'])('reads a run that reports the %s stage', async stage => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      ready: true, engine: 'htdemucs', settings: { runtime: 'auto', stems: [] },
      run: { song_id: 'song-a', started_ms: 1, stage, done: false, error: null, code: null, stems: [] },
    })));
    expect((await readDjSeparationStatus()).run?.stage).toBe(stage);
  });

  it('refuses a running separation that names no stage', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      ready: true, engine: 'htdemucs', settings: { runtime: 'auto', stems: [] },
      run: { song_id: 'song-a', started_ms: 1, done: false, error: null, stems: [] },
    })));
    await expect(readDjSeparationStatus()).rejects.toThrow('valid stage');
  });

  it('cancels a separation with DELETE on the stems route', async () => {
    const fetcher = vi.fn(async (_url: string, _options?: RequestInit) => Response.json({ cancelled: true }));
    vi.stubGlobal('fetch', fetcher);
    await cancelDjSeparation('song/a');
    expect(fetcher.mock.calls[0][0]).toBe('/v1/library/songs/song%2Fa/stems');
    expect(fetcher.mock.calls[0][1]?.method).toBe('DELETE');
  });

  it('names the server code when there is nothing to cancel', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'this song is not being separated', code: 'no_separation_running' }, { status: 409 })));
    await expect(cancelDjSeparation('song-a')).rejects.toThrow('[no_separation_running] this song is not being separated');
  });

  it('chooses the engine for one separation without changing the saved settings', async () => {
    const fetcher = vi.fn(async (_url: string, _options?: RequestInit) => Response.json({ started: true }));
    vi.stubGlobal('fetch', fetcher);
    await startDjSeparation('song-a', 'roformer');
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, options] = fetcher.mock.calls[0];
    expect(url).toBe('/v1/library/songs/song-a/stems');
    expect(options?.method).toBe('POST');
    expect(JSON.parse(String(options?.body))).toEqual({ engine: 'roformer' });
  });
});
