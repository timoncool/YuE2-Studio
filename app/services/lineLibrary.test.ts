// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiUrl } from './apiBase';
import { readLineAudio, saveLineCopy } from './lineLibrary';
import { libraryChanged } from './studioQueries';

vi.mock('./studioQueries', () => ({ libraryChanged: vi.fn() }));

const request = vi.fn<typeof fetch>();
const wav = new Uint8Array([82, 73, 70, 70, 0, 255]).buffer;

beforeEach(() => {
  vi.stubGlobal('fetch', request);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function decoded(channels: Float32Array[]): AudioBuffer {
  return {
    sampleRate: 48000,
    length: channels[0].length,
    numberOfChannels: channels.length,
    getChannelData: (index: number) => channels[index],
  } as AudioBuffer;
}

describe('readLineAudio', () => {
  it.each([1, 2])('decodes %i channel(s) from the encoded library path', async count => {
    const channels = [new Float32Array([1, 0]), new Float32Array([0, -1])].slice(0, count);
    const decodeAudioData = vi.fn().mockResolvedValue(decoded(channels));
    const { signal } = new AbortController();
    request.mockResolvedValueOnce(new Response(wav));
    const audio = await readLineAudio('take #1?', { decodeAudioData }, signal);
    expect(request).toHaveBeenCalledExactlyOnceWith(apiUrl('/v1/library/media/take%20%231%3F'), {
      signal, redirect: 'error',
    });
    expect(decodeAudioData).toHaveBeenCalledExactlyOnceWith(wav);
    expect(audio).toEqual({ sampleRate: 48000, channels });
  });

  it.each(['', ' ', '.', '..', 'a/b', 'a\\b', 'https://example.org', 'data:audio/wav,abc'])(
    'rejects invalid ID "%s" before fetching', async id => {
      await expect(readLineAudio(id, { decodeAudioData: vi.fn() }, new AbortController().signal))
        .rejects.toThrow('Invalid library song ID');
      expect(request).not.toHaveBeenCalled();
    },
  );

  it.each([404, 500, 204])('does not decode HTTP %i', async status => {
    request.mockResolvedValueOnce(new Response(null, { status }));
    const decodeAudioData = vi.fn();
    await expect(readLineAudio('source', { decodeAudioData }, new AbortController().signal))
      .rejects.toThrow(status === 204 ? 'Empty' : String(status));
    expect(decodeAudioData).not.toHaveBeenCalled();
  });

  it('discards audio cancelled during decoding', async () => {
    const controller = new AbortController();
    request.mockResolvedValueOnce(new Response(wav));
    const decodeAudioData = async () => {
      controller.abort();
      return decoded([new Float32Array([1])]);
    };
    await expect(readLineAudio('take', { decodeAudioData }, controller.signal))
      .rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('saveLineCopy', () => {
  it('imports only the new WAV and metadata and refreshes the library once', async () => {
    request.mockResolvedValueOnce(Response.json({ id: 'new-song' }, { status: 201 }));
    await expect(saveLineCopy(wav, ' Title ', 'line one\nline two', 'style')).resolves.toBe('new-song');
    expect(request).toHaveBeenCalledExactlyOnceWith(apiUrl('/v1/library/import'), {
      method: 'POST', body: expect.any(FormData), redirect: 'error',
    });
    const form = request.mock.calls[0][1]!.body as FormData;
    expect([...form.keys()].sort()).toEqual(['audio', 'caption', 'lyrics', 'title']);
    expect(form.get('title')).toBe('Title');
    expect(form.get('lyrics')).toBe('line one\nline two');
    expect(form.get('caption')).toBe('style');
    const file = form.get('audio') as File;
    expect(file.name).toBe('take.wav');
    expect(file.type).toBe('audio/wav');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array(wav));
    expect(libraryChanged).toHaveBeenCalledTimes(1);
  });

  it('does not upload empty input', async () => {
    await expect(saveLineCopy(new ArrayBuffer(0), 'Title')).rejects.toThrow('Empty WAV');
    await expect(saveLineCopy(wav, '   ')).rejects.toThrow('title');
    expect(request).not.toHaveBeenCalled();
    expect(libraryChanged).not.toHaveBeenCalled();
  });

  it.each([
    [400, '{"id":"wrong"}'], [503, 'failed'], [200, '{"id":"wrong"}'],
    [201, ''], [201, 'invalid'], [201, '{}'], [201, '{"id":" "}'], [201, '{"id":42}'],
  ] as const)('rejects HTTP %i with body "%s" without retry or refresh', async (status, body) => {
    request.mockResolvedValueOnce(new Response(body, { status }));
    await expect(saveLineCopy(wav, 'Title')).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
    const form = request.mock.calls[0][1]!.body as FormData;
    expect([...form.keys()].sort()).toEqual(['audio', 'title']);
    expect(libraryChanged).not.toHaveBeenCalled();
  });
});
