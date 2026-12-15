import { afterEach, describe, expect, it, vi } from 'vitest';
import { bedLine, instrumentalScore } from './scoreApi';

afterEach(() => vi.unstubAllGlobals());

describe('instrumentalScore', () => {
  it('passes a complete returned score through unchanged and keeps the native refusal visible', async () => {
    const score = 'V: Vocal\nz16|\nV: Ins\nC16|';
    const complete = { ok: true, abc: score, moved: 1, trimmed: 0, dropped: 0 };
    const incomplete = { ok: false, error: 'group 53, Ins: music line must end with a plain barline' };
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json(complete))
      .mockResolvedValueOnce(Response.json(incomplete, { status: 400 })));
    await expect(instrumentalScore(score)).resolves.toEqual(complete);
    await expect(instrumentalScore(score.slice(0, -1))).resolves.toEqual(incomplete);
  });

  it.each([undefined, '', '  \n'])('refuses an empty success score (%s)', async abc => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ok: true, abc })));
    await expect(instrumentalScore('saved draft')).resolves.toMatchObject({ ok: false, error: expect.any(String) });
  });

  it('does not return a successful response when cancelled while decoding its JSON', async () => {
    const controller = new AbortController();
    const source = { style: 'rock', lyrics: 'words', cot: 'full' };
    let finish!: (payload: unknown) => void;
    const json = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    const fetcher = vi.fn().mockResolvedValue({ ok: true, json });
    vi.stubGlobal('fetch', fetcher);
    const result = instrumentalScore('score', source, controller.signal);
    await Promise.resolve();
    expect(json).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith('/v1/score/instrumental', expect.objectContaining({
      signal: controller.signal, body: JSON.stringify({ abc: 'score', source }),
    }));
    const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    finish({ ok: true, abc: 'moved', moved: 1, trimmed: 0, dropped: 0 });
    await rejected;
  });
});

describe('bedLine', () => {
  it('names each section the bed has, with the chords it plays there', () => {
    expect(bedLine([{ label: 'verse', chords: ['C', 'F', 'G', 'F'] }, { label: 'chorus', chords: ['C', 'G', 'Am', 'Em'] }]))
      .toBe('verse: C F G F · chorus: C G Am Em');
    expect(bedLine([])).toBe('');
  });
});
