import { afterEach, describe, expect, it, vi } from 'vitest';
import { libraryTrackFile } from './libraryFile';
import { transcribeWithNativeOpenRouter } from './nativeOpenRouter';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('libraryTrackFile', () => {
  it.each([
    { mediaType: 'video/mp4', format: 'mp4', brand: 'isom' },
    { mediaType: 'audio/m4a', format: 'm4a', brand: 'M4A ' },
  ])('sends library media served as $mediaType to transcription as $format, not WAV', async ({ mediaType, format, brand }) => {
    const bytes = Uint8Array.of(0, 0, 0, 16, ...new TextEncoder().encode(`ftyp${brand}`), 0, 0, 0, 0);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(bytes, { headers: { 'Content-Type': mediaType } }))
      .mockResolvedValueOnce(Response.json({ body: { text: 'heard' } }));
    vi.stubGlobal('fetch', fetchMock);

    const file = await libraryTrackFile('imported', 'Track');
    expect(file.name).toBe(`Track.${format}`);
    expect(file.type).toBe(mediaType);
    await expect(transcribeWithNativeOpenRouter('test-model', file)).resolves.toBe('heard');
    expect(fetchMock.mock.calls[1][0]).toBe('/v1/openrouter/transcriptions');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({
      audio_base64: btoa(String.fromCharCode(...bytes)),
      audio_format: format,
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
