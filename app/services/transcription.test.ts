// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { composePlans, composeScore, transcribe, transferInstrumental, unfinishedScoreTail } from './transcription';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const prompt = { style: 'rock', lyrics: 'new words', cot: 'full' as const };
const score = 'V:Vocal\r\nG32|\r\nV:\tIns\r\nZ|\r\n';
const consumers = [
  { name: 'transcription', route: '/v1/transcriptions', start: (signal?: AbortSignal) => transcribe({ songId: 'take' }, false, signal) },
  { name: 'single composition', route: '/v1/scores', start: (signal?: AbortSignal) => composeScore(prompt, signal) },
  { name: 'batch composition', route: '/v1/scores', start: (signal?: AbortSignal) => composePlans({ ...prompt, count: 2 }, signal) },
] as const;

it.each([null, {}, { status: 'unknown' }, { id: 'wrong', status: 'done', abc: score }])('does not poll forever or import a foreign result on invalid status %j', async body => {
  vi.useFakeTimers();
  const request = vi.fn().mockResolvedValueOnce(Response.json({ id: 'job' })).mockResolvedValueOnce(Response.json(body));
  vi.stubGlobal('fetch', request);
  const failure = expect(composeScore(prompt)).rejects.toThrow(/job status/);
  await vi.advanceTimersByTimeAsync(3000);
  await failure;
  expect(request).toHaveBeenCalledTimes(2);
});

it.each(consumers)('$name stops polling at a terminal empty result and preserves the engine reason', async ({ route, start }) => {
  vi.useFakeTimers();
  for (const abc of [undefined, '', ' \r\n ']) {
    const request = vi.fn(async (url: string) => Response.json(url === route
      ? { id: 'job', status: 'running' }
      : { status: 'done', abc, error: 'Vocal, bar 18: no score returned' }));
    vi.stubGlobal('fetch', request);
    const refused = vi.fn();
    const completed = vi.fn();
    const pending = start().then(completed, refused);
    await vi.advanceTimersByTimeAsync(3000);
    expect(completed).not.toHaveBeenCalled();
    expect(refused).toHaveBeenCalledExactlyOnceWith(new Error('Vocal, bar 18: no score returned'));
    expect(request.mock.calls.map(([url]) => url)).toEqual([route, `${route}/job`]);
    await pending;
  }
});

it.each(consumers)('$name preserves a failed status and cancels only once when a poll is interrupted', async ({ route, start }) => {
  vi.useFakeTimers();
  const failed = vi.fn(async (url: string) => Response.json(url === route ? { id: 'job' } : {
    status: 'failed', error: 'Ins, bar 15: short note',
  }));
  vi.stubGlobal('fetch', failed);
  const rejection = expect(start()).rejects.toThrow('Ins, bar 15: short note');
  await vi.advanceTimersByTimeAsync(1000);
  await rejection;
  expect(failed).toHaveBeenCalledTimes(2);

  const controller = new AbortController();
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    if (url === route) return Response.json({ id: 'job' });
    if (init?.method === 'POST') return Response.json({});
    controller.abort();
    return Response.json({ status: 'done', abc: score, plans: [{ abc: score }] });
  }));
  const interrupted = expect(start(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  await vi.advanceTimersByTimeAsync(3000);
  await interrupted;
  expect(calls).toEqual([`POST ${route}`, `GET ${route}/job`, `POST ${route}/job`]);
});

it.each(consumers.slice(0, 2))('$name delivers valid ABC unchanged after a running status', async ({ route, start }) => {
  vi.useFakeTimers();
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ id: 'job', status: 'running' }))
    .mockResolvedValueOnce(Response.json({ status: 'running' }))
    .mockResolvedValueOnce(Response.json({ status: 'done', abc: score }));
  vi.stubGlobal('fetch', request);
  const completed = expect(start()).resolves.toBe(score);
  await vi.advanceTimersByTimeAsync(2000);
  await completed;
  expect(request).toHaveBeenCalledTimes(3);
});

it('accepts a terminal batch without a redundant root ABC and checks all variants before marking', async () => {
  vi.useFakeTimers();
  for (const valid of [true, false]) {
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: 'job', status: 'running' }))
      .mockResolvedValueOnce(Response.json({ status: 'done', plans: [{ abc: score, lm_seed: 0 }, { abc: valid ? score : ' \r\n' }] }))
      .mockImplementation(async () => Response.json({ ok: true, abc: `${score}%yue2-words 0123456789abcdef` }));
    vi.stubGlobal('fetch', request);
    const completed = vi.fn();
    const refused = vi.fn();
    const pending = consumers[2].start().then(completed, refused);
    await vi.advanceTimersByTimeAsync(1000);
    if (valid) {
      expect(completed).toHaveBeenCalledWith([
        { abc: `${score}%yue2-words 0123456789abcdef`, lm_seed: 0 },
        { abc: `${score}%yue2-words 0123456789abcdef` },
      ]);
      expect(request).toHaveBeenCalledTimes(4);
    } else {
      expect(refused).toHaveBeenCalledExactlyOnceWith(new Error('A plan returned no score'));
      expect(request).toHaveBeenCalledTimes(2);
    }
    await pending;
  }
});

it('does not offer an empty marked variant as a successful batch', async () => {
  vi.useFakeTimers();
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ id: 'job' }))
    .mockResolvedValueOnce(Response.json({ status: 'done', abc: score, plans: [{ abc: score }] }))
    .mockResolvedValueOnce(Response.json({ ok: true, abc: '  \n' }));
  vi.stubGlobal('fetch', request);
  const failed = expect(consumers[2].start()).rejects.toThrow('A marked plan returned no score');
  await vi.advanceTimersByTimeAsync(1000);
  await failed;
  expect(request).toHaveBeenCalledTimes(3);
});

it('sends a recording through transcription and transfers the complete two-voice ABC verbatim', async () => {
  vi.useFakeTimers();
  const opening = 'X:1\r\nT:\r\nM:4/4\r\nL:1/16\r\nQ:1/4=120\r\n'
    + 'V:Vocal clef=treble name="Vocal Melody" snm="Vocal"\r\n'
    + 'V:\tIns clef=treble name="Ins Melody" snm="Inst."\r\nK:C\r\n';
  const recognized = opening + 'V:Vocal\r\nz15C|Dz15|\r\nV:\tIns\r\nz15E|Fz15|\r\n';
  const instrumental = opening + 'V:Vocal\r\nZ|Z|\r\nV:\tIns\r\nz15C|Dz15|\r\n';
  const file = new File(['recording'], 'take.wav', { type: 'audio/wav' });
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ id: 'job' }))
    .mockResolvedValueOnce(Response.json({ status: 'done', abc: recognized }))
    .mockResolvedValueOnce(Response.json({ ok: true, abc: instrumental, moved: 2, trimmed: 0, dropped: 2 }));
  vi.stubGlobal('fetch', request);
  const signal = new AbortController().signal;
  const save = vi.fn();
  const completed = expect(transcribe({ file }, false, signal)
    .then(abc => transferInstrumental(abc, signal, { incompleteMessage: 'missing tail', save })))
    .resolves.toBe(instrumental.trim());
  await vi.advanceTimersByTimeAsync(1000);
  await completed;
  const form = request.mock.calls[0][1].body as FormData;
  expect((form.get('audio') as File).name).toBe('take.wav');
  expect(request).toHaveBeenNthCalledWith(3, '/v1/score/instrumental', expect.objectContaining({
    body: JSON.stringify({ abc: recognized }),
  }));
  expect(save).not.toHaveBeenCalled();
});

it.each([
  { group: 42, tail: 'V:Vocal\r\nG32|\r\nV:\tIns\r\nC32' },
  { group: 50, tail: 'V:Vocal\r\nG32|\r\n' },
  { group: 50, tail: 'V:Vocal\r\nG32|\r\nV:\tIns\r\n' },
  { group: 53, tail: 'V:Vocal\r\nz16|\r\nV:\tIns\r\nC16', completeTail: 'V:Vocal\r\nz16|\r\nV:\tIns\r\nC16|\r\n' },
  { group: 77, tail: 'V:Vocal\r\n' },
])('retains the exact truncated group $group but transfers a complete pair', async ({ group, tail, completeTail }) => {
  const request = vi.fn(async () => Response.json({ ok: true, abc: score }));
  vi.stubGlobal('fetch', request);
  const save = vi.fn();
  const recovery = { save, incompleteMessage: 'missing tail' };
  const opening = score.repeat(group - 1);
  const original = opening + tail;
  const signal = new AbortController().signal;
  await expect(transferInstrumental(original, signal, recovery)).rejects.toThrow('missing tail');
  expect(save).toHaveBeenCalledExactlyOnceWith({ abc: original, incomplete: true });
  expect(request).not.toHaveBeenCalled();
  const complete = opening + (completeTail ?? 'V:Vocal\r\nZ|\r\nV:\tIns\r\nZ|\r\n');
  await expect(transferInstrumental(complete, signal, recovery)).resolves.toBe(score.trim());
  expect(request).toHaveBeenCalledExactlyOnceWith('/v1/score/instrumental', expect.objectContaining({
    body: JSON.stringify({ abc: complete }),
  }));
});

it('detects missing Ins and unfinished bars, not a complete score with truncated audio', () => {
  const pair = 'V: Vocal\nG32|\nV: Ins\nK:C\nZ|';
  expect(unfinishedScoreTail(pair)).toBe(false);
  expect(unfinishedScoreTail(pair.slice(0, -1))).toBe(true);
  expect(unfinishedScoreTail(pair + '\nV: Vocal\nZ|')).toBe(true);
  expect(unfinishedScoreTail(pair + '\nV: Vocal\nZ|\nV: Ins\nK:C')).toBe(true);
  expect(unfinishedScoreTail(pair + '\n%yue2-words 0123456789abcdef')).toBe(false);
});

it.each(['% verse', '% chorus\r\nV: Vo', 'V: Voc'])('keeps a cut-off next group (%s) even when the preceding Ins line is complete', async tail => {
  const request = vi.fn();
  const save = vi.fn();
  vi.stubGlobal('fetch', request);
  const original = score + tail;
  await expect(transferInstrumental(original, new AbortController().signal, {
    save, incompleteMessage: 'unfinished group',
  })).rejects.toThrow('unfinished group');
  expect(save).toHaveBeenCalledExactlyOnceWith({ abc: original, incomplete: true });
  expect(request).not.toHaveBeenCalled();
});

it.each([
  { mode: true, status: 200, detail: 'Ins: MIDI note pitch=48 at 97.010000-97.018000 cannot be represented on the decoded subbeat grid' },
  { mode: false, status: 200, detail: 'Vocal: MIDI note pitch=67 at 299.990000-300.008000 cannot be represented on the decoded subbeat grid' },
  { mode: false, status: 502, detail: 'Vocal: MIDI note cannot be represented on the decoded subbeat grid' },
  { mode: true, status: 502, plain: true, detail: 'Ins: MIDI note pitch=48 at 97.010000-97.018000 cannot be represented on the decoded subbeat grid' },
  { mode: false, status: 502, plain: true, detail: 'Vocal: MIDI note pitch=67 at 299.990000-300.008000 cannot be represented on the decoded subbeat grid' },
  { mode: false, status: 502, detail: '[Server] Transcribe job grid failed: Vocal: MIDI note pitch=67 at 299.990000-300.008000 cannot be represented on the decoded subbeat grid' },
])('reports the native GRID diagnosis without a retry or invented coordinates: $detail', async ({ mode, status, detail, plain }) => {
  vi.useFakeTimers();
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ id: 'grid' }))
    .mockResolvedValueOnce(plain
      ? new Response(detail, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
      : Response.json({ id: 'grid', status: 'failed', error: detail }, { status }));
  vi.stubGlobal('fetch', request);
  const result = expect(transcribe({ songId: 'recording' }, mode)).rejects.toMatchObject({ message: detail });
  await vi.advanceTimersByTimeAsync(3000);
  await result;
  expect(request).toHaveBeenCalledTimes(2);
  const form = request.mock.calls[0][1].body as FormData;
  expect(form.get('melody_only')).toBe(mode ? '1' : null);
});

it.each([
  { body: { id: 'ab', status: 'failed', error: 'Ins: this belongs to the other job' }, status: 200, message: 'job status failed (200)' },
  { body: { id: 'ab', error: 'Ins: this belongs to the other job' }, status: 502, message: 'job status failed (502)' },
  { body: { id: 'a', error: ' \t ' }, status: 502, message: 'job status failed (502)' },
  { body: { id: 'a', status: 'failed', error: ' \t ' }, status: 200, message: 'the engine could not write this score' },
])('does not copy a foreign job diagnostic or a blank one into the active attempt ($status)', async ({ body, status, message }) => {
  vi.useFakeTimers();
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ id: 'a' }))
    .mockResolvedValueOnce(Response.json(body, { status }));
  vi.stubGlobal('fetch', request);
  const rejected = expect(transcribe({ songId: 'vocal-source' }, false))
    .rejects.toMatchObject({ message });
  await vi.advanceTimersByTimeAsync(2000);
  await rejected;
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith('/v1/transcriptions/a', expect.anything());
});

it('passes a completed CRLF group with interleaved provenance to the server unchanged', async () => {
  const abc = 'V:Vocal\r\nC16|\r\nV:\tIns\r\n%yue2-words 0123456789abcdef keep\r\nZ|\r\n';
  const save = vi.fn();
  const request = vi.fn().mockResolvedValue(Response.json({ ok: true, abc: 'instrumental score' }));
  vi.stubGlobal('fetch', request);
  await expect(transferInstrumental(abc, new AbortController().signal, { save, incompleteMessage: 'cut off' }))
    .resolves.toBe('instrumental score');
  expect(save).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledExactlyOnceWith('/v1/score/instrumental', expect.objectContaining({
    body: JSON.stringify({ abc }),
  }));
});

it.each([true, false])('keeps a Vocal failure, a separate aborted retry, and a later ABC independent (%s)', async abortFirstRetry => {
  vi.useFakeTimers();
  const vocalError = 'Vocal: MIDI note cannot be represented on the decoded subbeat grid';
  const controller = new AbortController();
  const calls: string[] = [];
  const firstRequest = abortFirstRetry ? 'aborted' : 'valid';
  const ids = ['failed', firstRequest, abortFirstRetry ? 'valid' : 'aborted'];
  let successfulPolls = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    if (url === '/v1/transcriptions') return Response.json({ id: ids.shift() });
    if (init?.method === 'POST') return Response.json({});
    if (url.endsWith('/failed')) return Response.json({ id: 'failed', status: 'failed', error: vocalError });
    if (url.endsWith('/aborted')) {
      controller.abort();
      return Response.json({ id: 'aborted', status: 'done', abc: 'must not become the draft' });
    }
    return Response.json(successfulPolls++ === 0
      ? { id: 'valid', status: 'running' }
      : { id: 'valid', status: 'done', abc: score });
  }));
  const first = expect(transcribe({ songId: 'recording' }, false)).rejects.toThrow(vocalError);
  await vi.advanceTimersByTimeAsync(1000);
  await first;

  const retry = async (abort: boolean) => {
    const pending = transcribe({ songId: 'recording' }, false, abort ? controller.signal : undefined);
    const checked = abort ? expect(pending).rejects.toMatchObject({ name: 'AbortError' }) : expect(pending).resolves.toBe(score);
    await vi.advanceTimersByTimeAsync(2000);
    await checked;
  };
  await retry(abortFirstRetry);
  await retry(!abortFirstRetry);
  expect(calls.filter(call => call === 'POST /v1/transcriptions')).toHaveLength(3);
  expect(calls.filter(call => call.startsWith('POST /v1/transcriptions/'))).toEqual(['POST /v1/transcriptions/aborted']);
});

it.each(['variable', 'steady'])('passes long source score markers through verbatim for the %s tempo control', async key => {
  vi.useFakeTimers();
  const note = 'V: Vocal\nC16|\nV: Ins\nZ|\n';
  const head = 'X:1\nT:\nM:4/4\nL:1/16\nQ:1/4=120\n'
    + 'V: Vocal clef=treble name="Vocal Melody" snm="Vocal"\n'
    + 'V: Ins clef=treble name="Ins Melody" snm="Inst."\nK:C\n';
  // Server-projected sections, not a reconstruction of the source tempo map.
  const earlierMarker = key === 'variable' ? 62 : 65;
  const abc = head + '% intro\n' + note.repeat(earlierMarker) + '% chorus\n'
    + note.repeat(5) + '% outro\n' + note.repeat(10);
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ id: key }))
    .mockResolvedValueOnce(Response.json({ id: key, status: 'done', abc }));
  vi.stubGlobal('fetch', request);
  const result = expect(transcribe({ songId: key }, false)).resolves.toBe(abc);
  await vi.advanceTimersByTimeAsync(1000);
  await result;
  const form = request.mock.calls[0][1].body as FormData;
  expect([...form.keys()]).toEqual(['song_id']);
  expect(request).toHaveBeenCalledTimes(2);
});

it.each([undefined, 4096])('keeps the source length and ABC budget %s, then honours cancellation before transfer', async maxTokens => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ id: 'long-score' }))
    .mockResolvedValueOnce(Response.json({ status: 'done', abc: score }));
  vi.stubGlobal('fetch', request);
  const pending = composeScore({
    style: 'instrumental', lyrics: '', cot: 'full',
    durationSeconds: 269.6, abcSampling: maxTokens === undefined ? undefined : { max_tokens: maxTokens },
  }, controller.signal);
  await vi.advanceTimersByTimeAsync(1000);
  const abc = await pending;
  const payload = JSON.parse(request.mock.calls[0][1].body);
  expect(payload.duration_seconds).toBe(269.6);
  expect(payload.abc_sampling).toEqual(maxTokens === undefined ? undefined : { max_tokens: maxTokens });
  controller.abort();
  const save = vi.fn();
  await expect(transferInstrumental(abc, controller.signal, { save, incompleteMessage: 'incomplete' }))
    .rejects.toMatchObject({ name: 'AbortError' });
  expect(abc).toBe(score);
  expect(save).not.toHaveBeenCalled();
  expect(request.mock.calls.map(([url]) => url)).toEqual(['/v1/scores', '/v1/scores/long-score']);
});

it('keeps the exact incomplete instrumental draft without requesting a transfer', async () => {
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  const save = vi.fn();
  const recovery = { save, incompleteMessage: 'missing tail' };
  const start = 'V:Vocal\r\nG32|\r\nV:\tIns\r\nZ|\r\nV: Vocal\r\nC32|';
  for (const abc of [start, start + '\r\nV: Ins\r\nZ']) {
    await expect(transferInstrumental(abc, new AbortController().signal, recovery)).rejects.toThrow('missing tail');
    expect(save).toHaveBeenLastCalledWith({ abc, incomplete: true });
  }
  expect(request).not.toHaveBeenCalled();
  expect(save).toHaveBeenCalledTimes(2);
});

it('recovers a rejected new score without calling it truncated or duplicating a supplied one', async () => {
  const save = vi.fn();
  const recovery = { save, incompleteMessage: 'missing tail' };
  const signal = new AbortController().signal;
  const abc = 'V:Vocal\nC32|\nV:\tIns\nZ|';
  const request = vi.fn(async () => new Response(JSON.stringify({ ok: false, error: 'bad header' })));
  vi.stubGlobal('fetch', request);
  await expect(transferInstrumental(abc, signal, recovery)).rejects.toThrow('bad header');
  expect(save).toHaveBeenCalledWith({ abc, incomplete: false });
  const source = { style: 'pop', lyrics: '[Verse]\nHello', cot: 'full' };
  const marked = abc + '\n%yue2-words 0123456789abcdef';
  await expect(transferInstrumental(marked, signal, { source })).rejects.toThrow('bad header');
  expect(request).toHaveBeenLastCalledWith('/v1/score/instrumental', expect.objectContaining({
    body: JSON.stringify({ abc: marked, source }),
  }));
  expect(save).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(2);
});

it('does not leave a failed variant after successful transfer or cancellation', async () => {
  const controller = new AbortController();
  const save = vi.fn();
  const recovery = { save, incompleteMessage: 'missing tail' };
  const abc = 'V: Vocal\nC32|\nV: Ins\nZ|';
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, abc: 'moved\n' }))));
  await expect(transferInstrumental(abc, controller.signal, recovery)).resolves.toBe('moved');
  const cancelled = transferInstrumental(abc, controller.signal, recovery);
  controller.abort();
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
  expect(save).not.toHaveBeenCalled();
});

it('aborts the in-flight instrumental POST itself without saving a recovery draft', async () => {
  const controller = new AbortController();
  const save = vi.fn();
  const abort = vi.fn();
  const request = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_, reject) => {
    expect(init.signal).toBe(controller.signal);
    init.signal!.addEventListener('abort', () => {
      abort();
      reject(new DOMException('request aborted', 'AbortError'));
    }, { once: true });
  }));
  vi.stubGlobal('fetch', request);
  const result = transferInstrumental(score, controller.signal, { incompleteMessage: 'missing tail', save });
  expect(request).toHaveBeenCalledExactlyOnceWith('/v1/score/instrumental', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ abc: score }), signal: controller.signal,
  }));
  const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' });
  controller.abort();
  await rejected;
  expect(abort).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(1);
  expect(save).not.toHaveBeenCalled();
});

it('sends the target length for both single and batch score planning', async () => {
  const bodies: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(init.body as string));
    return new Response('{"error":"stop"}', { status: 400 });
  }));
  const prompt = { style: 'rock', lyrics: '', cot: 'full' as const, durationSeconds: 480 };
  await expect(composeScore(prompt)).rejects.toThrow('stop');
  await expect(composePlans({ ...prompt, count: 2 })).rejects.toThrow('stop');
  expect(bodies).toEqual([
    expect.objectContaining({ duration_seconds: 480 }),
    expect.objectContaining({ duration_seconds: 480, lm_batch_size: 2 }),
  ]);
});

it('marks every plan against the submitted words despite edits while planning', async () => {
  vi.useFakeTimers();
  const bodies: Record<string, unknown>[] = [];
  const prompt = { style: 'Russian vocals', lyrics: '[Verse]\nOld words', cot: 'full' as const, count: 2 };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/v1/scores') return new Response(JSON.stringify({ id: 'job' }));
    if (url === '/v1/scores/job') return new Response(JSON.stringify({ status: 'done', abc: 'first', plans: [{ abc: 'first', lm_seed: 7 }, { abc: 'second', lm_seed: 8 }] }));
    const body = JSON.parse(init!.body as string);
    bodies.push(body);
    return new Response(JSON.stringify({ ok: true, abc: `${body.abc}\n%yue2-words 0123456789abcdef` }));
  }));
  const pending = composePlans(prompt);
  prompt.style = 'English vocals'; prompt.lyrics = 'New words';
  await vi.advanceTimersByTimeAsync(1000);
  const plans = await pending;
  expect(bodies).toEqual(['first', 'second'].map(abc => ({ abc, style: 'Russian vocals', lyrics: '[Verse]\nOld words', cot: 'full', keep: false })));
  expect(plans).toEqual([{ abc: 'first\n%yue2-words 0123456789abcdef', lm_seed: 7 }, { abc: 'second\n%yue2-words 0123456789abcdef', lm_seed: 8 }]);
});

it('stops the submitted job when cancellation interrupts its status request', async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    if (url === '/v1/transcriptions') return new Response(JSON.stringify({ id: 'old-source' }));
    if (init?.method === 'POST') return new Response('{}');
    controller.abort();
    throw new DOMException('aborted', 'AbortError');
  }));
  const stopped = expect(transcribe({ songId: 'first' }, true, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  await vi.advanceTimersByTimeAsync(1000);
  await stopped;
  expect(calls).toEqual(['POST /v1/transcriptions', 'GET /v1/transcriptions/old-source', 'POST /v1/transcriptions/old-source']);
});

it('never offers an unmarked plan when provenance marking fails', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(url === '/v1/scores' ? { id: 'job' } : url === '/v1/scores/job' ? { status: 'done', abc: 'score', plans: [{ abc: 'score' }] } : { ok: false, error: 'mark unavailable' }))));
  const pending = expect(composePlans({ style: 'pop', lyrics: 'words', cot: 'full', count: 1 })).rejects.toThrow('mark unavailable');
  await vi.advanceTimersByTimeAsync(1000);
  await pending;
});
