import { afterEach, describe, expect, it, vi } from 'vitest';
import { libraryTrackFile } from './libraryFile';
import { transcribeWithNativeOpenRouter } from './nativeOpenRouter';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('libraryTrackFile', () => {
  it('sends imported MP4 bytes to transcription as MP4, not WAV', async () => {
    const bytes = Uint8Array.of(0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(bytes, { headers: { 'Content-Type': 'video/mp4' } }))
      .mockResolvedValueOnce(Response.json({ body: { text: 'heard' } }));
    vi.stubGlobal('fetch', fetchMock);

    const file = await libraryTrackFile('imported', 'Track');
    expect(file.name).toBe('Track.mp4');
    expect(file.type).toBe('video/mp4');
    await expect(transcribeWithNativeOpenRouter('test-model', file)).resolves.toBe('heard');
    expect(fetchMock.mock.calls[1][0]).toBe('/v1/openrouter/transcriptions');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({
      audio_base64: btoa(String.fromCharCode(...bytes)),
      audio_format: 'mp4',
    });
  });

  it('rejects a response that does not identify the stored format', async () => {
    const mediaType = 'application/octet-stream';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response('audio bytes', { headers: { 'Content-Type': mediaType } }),
    ));

    await expect(libraryTrackFile('unknown', 'Track')).rejects.toMatchObject({ cause: mediaType });
  });
});
