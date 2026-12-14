// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { MidiEditorLink, keepTrackMidi, trackMidiSnapshot } from './midiEditor';
import { scoreMidi } from './scoreApi';

vi.mock('./externalLinks', () => ({ isDesktop: () => true }));

// Independent format-1 SMF: two tracks, 480 PPQ. The tempo's low byte is
// also FF. A test for only the number of FF bytes would miss an altered tempo.
const file = Uint8Array.of(
  0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 2, 1, 0xe0,
  0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 20,
  0, 0xff, 3, 5, 84, 101, 109, 112, 111,
  0, 0xff, 0x51, 3, 7, 0xa1, 0xff,
  0, 0xff, 0x2f, 0,
  0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 21,
  0, 0xff, 3, 4, 76, 101, 97, 100,
  0, 0x90, 60, 80, 0x83, 0x60, 0x80, 60, 0,
  0, 0xff, 0x2f, 0,
);

afterEach(() => vi.unstubAllGlobals());

it('passes Signal Save As to the desktop file service as the exact binary SMF (#667)', async () => {
  const path = 'D:/Music/Мелодия.mid';
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ id: 'midi-1', path }))
    .mockResolvedValueOnce(Response.json({ path, written: file.length }));
  vi.stubGlobal('fetch', fetcher);
  const frame = document.createElement('iframe');
  // No iframe navigation in happy-dom. Use a non-null sender, distinct from the parent.
  const editor = Object.create(window) as Window;
  const source = vi.spyOn(frame, 'contentWindow', 'get').mockReturnValue(editor);
  const stop = new MidiEditorLink(frame, vi.fn()).listen();
  try {
    const data = { signal: true, type: 'save', name: 'Мелодия.mid', data: file.slice().buffer };
    window.dispatchEvent(new MessageEvent('message', { source: window, origin: window.location.origin, data }));
    window.dispatchEvent(new MessageEvent('message', { source: editor, origin: 'https://example.org', data }));
    expect(fetcher).not.toHaveBeenCalled();
    window.dispatchEvent(new MessageEvent('message', {
      source: editor, origin: window.location.origin, data,
    }));
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    const [url, options] = fetcher.mock.calls[1];
    expect(url).toMatch(/\/v1\/files\/save\/midi-1$/);
    expect(options.headers['Content-Type']).toBe('application/octet-stream');
    expect(new Uint8Array(await options.body.arrayBuffer())).toEqual(file);
  } finally {
    stop();
    source.mockRestore();
  }
});

it('ignores a message without a sender when the editor is detached', () => {
  const frame = document.createElement('iframe');
  const onEvent = vi.fn();
  const stop = new MidiEditorLink(frame, onEvent).listen();
  try {
    expect(frame.contentWindow).toBeNull();
    window.dispatchEvent(new MessageEvent('message', {
      source: null, origin: window.location.origin, data: { signal: true, type: 'ready' },
    }));
    expect(onEvent).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

it('keeps status bytes and tempo through score base64, library PUT and the binary snapshot (#667)', async () => {
  const data = btoa(String.fromCharCode(...file));
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ ok: true, data }))
    .mockResolvedValueOnce(Response.json({ ok: true }, { headers: { ETag: '"saved"' } }))
    .mockResolvedValueOnce(new Response(file.slice().buffer, { headers: { ETag: '"saved"', 'Content-Type': 'audio/midi' } }));
  vi.stubGlobal('fetch', fetcher);
  const answer = await scoreMidi('X:1\nQ:1/4=120\nK:C\nC|');
  if (!answer.ok) throw new Error('score MIDI missing');
  expect(answer.bytes).toEqual(file);
  await keepTrackMidi('one', answer.bytes.slice().buffer, { ifNoneMatch: true });
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ data });
  const snapshot = await trackMidiSnapshot('one');
  expect(snapshot.revision).toBe('"saved"');
  expect(new Uint8Array(snapshot.data)).toEqual(file);
});
