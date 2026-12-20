import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFORMER_STEMS } from './separationStems';
import { saveStemMaster } from './stemMaster';
import { libraryChanged } from './studioQueries';

vi.mock('./studioQueries', () => ({ libraryChanged: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const mix = { levels: { vocals: 1 }, pans: { vocals: 0 } };

describe('saveStemMaster', () => {
  it.each([
    ['vocals', 'instrumental'],
    ['instrumental'],
    ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'],
    ['guitar', 'other'],
    [...DEFORMER_STEMS],
    ['strings', 'sitar', 'keys'],
  ].map(stems => ({ stems })))('saves the exact revision and mix for $stems', async ({ stems }) => {
    const fetcher = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ id: 'new' }, { status: 201 }));
    vi.stubGlobal('fetch', fetcher);
    const levels = Object.freeze(Object.fromEntries(stems.map((name, index) => [name, index === 0 ? 2 : 0])));
    const pans = Object.freeze(Object.fromEntries([...stems].reverse().map((name, index) => [name, index === 0 ? -1 : 1])));
    const revision = ' ревизия / 42?+ ';
    await saveStemMaster('Я /声', revision, { levels, pans });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, options] = fetcher.mock.calls[0];
    expect(url).toBe('/v1/library/songs/%D0%AF%20%2F%E5%A3%B0/stems/master');
    expect(options.method).toBe('POST');
    expect(options.redirect).toBe('error');
    expect(options.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(options.body))).toEqual({ revision, levels, pans });
    expect(libraryChanged).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['', 'rev'], ['  ', 'rev'], ['.', 'rev'], ['..', 'rev'], ['song', ''], ['song', '  '],
  ])('rejects source %j and revision %j before posting', async (songId, revision) => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await expect(saveStemMaster(songId, revision, mix)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(libraryChanged).not.toHaveBeenCalled();
  });

  it.each([
    { levels: {}, pans: {} },
    { levels: { vocals: 1 }, pans: { drums: 0 } },
    { levels: { vocals: 1 }, pans: { vocals: 0, drums: 0 } },
    { levels: { vocals: 1, drums: 0 }, pans: { vocals: 0 } },
    { levels: { vocals: 1, unknown: 1 }, pans: { vocals: 0, unknown: 0 } },
    { levels: { instrumental: 1, drums: 1 }, pans: { instrumental: 0, drums: 0 } },
    { levels: { vocals: 0, drums: 0 }, pans: { vocals: 0, drums: 0 } },
    ...[-0.01, 2.01, NaN, Infinity, -Infinity, '1', null, true].map(vocals => ({ levels: { vocals }, pans: mix.pans })),
    ...[-1.01, 1.01, NaN, Infinity, -Infinity, '0', null, false].map(vocals => ({ levels: mix.levels, pans: { vocals } })),
  ])('rejects invalid channels before posting: %j', async invalid => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await expect(saveStemMaster('song', 'rev', invalid as Parameters<typeof saveStemMaster>[2])).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(libraryChanged).not.toHaveBeenCalled();
  });

  it.each([
    { status: 409, body: { error: 'revision changed' }, detail: 'revision changed' },
    { status: 404, body: 'source missing', detail: 'source missing' },
    { status: 500, body: '', detail: 'Empty response' },
    { status: 200, body: { id: 'new' }, detail: 'HTTP 200' },
    { status: 204, body: null, detail: 'HTTP 204' },
    { status: 201, body: 'not JSON', detail: 'HTTP 201' },
    ...[{}, null, { id: 'song' }, { id: '' }, { id: ' ' }, { id: 42 }].map(body => ({
      status: 201, body, detail: 'new song ID',
    })),
  ])('does not retry or refresh on $status: $body', async ({ status, body, detail }) => {
    const fetcher = vi.fn(async () => typeof body === 'string' || status === 204
      ? new Response(typeof body === 'string' ? body : null, { status })
      : Response.json(body, { status }));
    vi.stubGlobal('fetch', fetcher);
    const save = saveStemMaster('song', 'rev', mix);
    await expect(save).rejects.toThrow(`HTTP ${status}`);
    await expect(save).rejects.toThrow(detail);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(libraryChanged).not.toHaveBeenCalled();
  });

  it('propagates network failure without retry or refresh', async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetcher);
    await expect(saveStemMaster('song', 'rev', mix)).rejects.toThrow('offline');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(libraryChanged).not.toHaveBeenCalled();
  });
});
