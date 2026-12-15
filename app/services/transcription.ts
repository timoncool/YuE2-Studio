/**
 * Jobs whose answer is a score, through the studio service: SheetSage2 reading
 * a recording (a file the user picked or a library track), or YuE2 composing
 * one from a style and lyrics without singing it.
 */

import type { YueCot, YueHarmony, YueSampling } from '../types';
import { failed, instrumentalScore, markScore, type InstrumentalSource } from './scoreApi';

interface ScoreJob {
  id: string;
  status: 'running' | 'done' | 'failed' | 'cancelled';
  abc?: string;
  error?: string;
  plans?: ScorePlan[];
}

export interface ScorePlan { abc: string; lm_seed?: number | null }

const POLL_MS = 1000;
// Match the score origin line stripped by the server before native parsing.
const SCORE_ORIGIN = /^%yue2-words [0-9a-f]{16}(?: keep)?[ \t]*$/;

// The one-second planning pass normally truncates semantic audio. Its combined
// "truncated" flag says nothing about ABC. Check only the native score tail.
export function unfinishedScoreTail(abc: string): boolean {
  const lines = abc.split(/\r\n?|\n/)
    .filter(line => !SCORE_ORIGIN.test(line))
    .map(line => line.trim().replace(/^V:[ \t]*/, 'V: '))
    .filter(Boolean);
  const vocal = lines.lastIndexOf('V: Vocal');
  if (vocal < 0) return false;
  const ins = lines.lastIndexOf('V: Ins');
  if (ins <= vocal) return true;
  const complete = (part: string[]) => {
    const music = part.findIndex(line => !/^[MK]:/.test(line));
    if (music < 0 || part[music].startsWith('%') || !part[music].endsWith('|')) return false;
    // A complete bar in the previous group doesn't complete a trailing
    // section tag or a voice marker cut off before the next music line.
    return !part.slice(music + 1).some(line => /^(?:[VKM]:|% )/.test(line));
  };
  return !complete(lines.slice(vocal + 1, ins)) || !complete(lines.slice(ins + 1));
}

export interface InstrumentalDraft { abc: string; incomplete: boolean }

// Only new plans need recovery. The original of a supplied score is already
// in the editor and must not be replaced or checked as a generated tail.
export async function transferInstrumental(
  abc: string, signal: AbortSignal,
  options: { source: InstrumentalSource } | { incompleteMessage: string; save: (draft: InstrumentalDraft) => void },
): Promise<string> {
  signal.throwIfAborted();
  const recovery = 'save' in options ? options : undefined;
  if (recovery && unfinishedScoreTail(abc)) {
    recovery.save({ abc, incomplete: true });
    throw new Error(recovery.incompleteMessage);
  }
  try {
    const answer = await instrumentalScore(abc, 'source' in options && abc.includes('%yue2-words ') ? options.source : undefined, signal);
    signal.throwIfAborted();
    if (failed(answer)) throw new Error(answer.error);
    return answer.abc.trim();
  } catch (error) {
    signal.throwIfAborted();
    recovery?.save({ abc, incomplete: false });
    throw error;
  }
}

async function readScoreJob(response: Response): Promise<Partial<ScoreJob>> {
  const text = await response.text().catch(() => '');
  try {
    const body: unknown = JSON.parse(text);
    return body && typeof body === 'object' && !Array.isArray(body) ? body as Partial<ScoreJob> : {};
  } catch {
    // Preserve native failures carried as plain HTTP text, not generic HTML
    // error pages or malformed successful responses.
    return !response.ok && /^text\/plain(?:;|$)/i.test(response.headers.get('Content-Type') ?? '')
      ? { error: text } : {};
  }
}

function scoreError(job: Partial<ScoreJob>, fallback: string): Error {
  return new Error(typeof job.error === 'string' && job.error.trim() ? job.error : fallback);
}

async function awaitScore(route: string, submitted: Response, signal?: AbortSignal): Promise<Partial<ScoreJob>> {
  const job = await readScoreJob(submitted);
  if (!submitted.ok || typeof job.id !== 'string' || !job.id) {
    signal?.throwIfAborted();
    throw scoreError(job, `the engine refused the job (${submitted.status})`);
  }
  const url = `${route}/${encodeURIComponent(job.id)}`;
  try {
    let state = job;
    for (;;) {
      signal?.throwIfAborted();
      if (state.status === 'done') return state;
      if (state.status === 'failed') throw scoreError(state, 'the engine could not write this score');
      if (state.status === 'cancelled') throw new DOMException('cancelled', 'AbortError');
      await new Promise(resolve => window.setTimeout(resolve, POLL_MS));
      signal?.throwIfAborted();
      const response = await fetch(url, { signal });
      state = await readScoreJob(response);
      signal?.throwIfAborted();
      // An error from a different take is no more usable than its ABC.
      if (state.id !== undefined && state.id !== job.id) {
        throw new Error(`job status failed (${response.status})`);
      }
      if (!response.ok || !state.status) {
        throw scoreError(state, `job status failed (${response.status})`);
      }
      if (!['running', 'done', 'failed', 'cancelled'].includes(state.status)) {
        throw scoreError(state, 'invalid job status');
      }
    }
  } finally {
    if (signal?.aborted) await fetch(url, { method: 'POST' }).catch(() => undefined);
  }
}

function hasScoreText(abc: unknown): abc is string {
  return typeof abc === 'string' && Boolean(abc.trim());
}

function scoreText(answer: Partial<ScoreJob>): string {
  if (!hasScoreText(answer.abc)) throw scoreError(answer, 'the engine returned no score');
  return answer.abc;
}

export async function transcribe(source: { file?: File; songId?: string }, melodyOnly: boolean, signal?: AbortSignal): Promise<string> {
  const form = new FormData();
  if (source.file) form.append('audio', source.file, source.file.name);
  else if (source.songId) form.append('song_id', source.songId);
  else throw new Error('no audio to transcribe');
  if (melodyOnly) form.append('melody_only', '1');
  const submitted = await fetch('/v1/transcriptions', { method: 'POST', body: form, signal });
  return scoreText(await awaitScore('/v1/transcriptions', submitted, signal));
}

/** The planning stage alone: the score YuE2 would sing this prompt from. */
export async function composeScore(
  prompt: { style: string; lyrics: string; cot: YueCot; durationSeconds?: number; lmSeed?: number; abcSampling?: YueSampling; harmony?: YueHarmony; opening?: string },
  signal?: AbortSignal,
): Promise<string> {
  const submitted = await fetch('/v1/scores', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ style: prompt.style, lyrics: prompt.lyrics, cot: prompt.cot, duration_seconds: prompt.durationSeconds, lm_seed: prompt.lmSeed, abc_sampling: prompt.abcSampling, harmony: prompt.harmony, abc: prompt.opening }),
    signal,
  });
  return scoreText(await awaitScore('/v1/scores', submitted, signal));
}

export async function composePlans(prompt: { style: string; lyrics: string; cot: YueCot; durationSeconds?: number; lmSeed?: number; abcSampling?: YueSampling; harmony?: YueHarmony; opening?: string; count: number }, signal?: AbortSignal): Promise<ScorePlan[]> {
  // Keep the submitted words even if the form changes while the engine plans.
  const words = { style: prompt.style, lyrics: prompt.lyrics, cot: prompt.cot };
  const submitted = await fetch('/v1/scores', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ style: prompt.style, lyrics: prompt.lyrics, cot: prompt.cot, duration_seconds: prompt.durationSeconds, lm_seed: prompt.lmSeed, abc_sampling: prompt.abcSampling, harmony: prompt.harmony, abc: prompt.opening, lm_batch_size: prompt.count }), signal });
  const answer = await awaitScore('/v1/scores', submitted, signal);
  if (!Array.isArray(answer.plans) || !answer.plans.length) {
    throw new Error(answer.error || 'The composition returned no plans');
  }
  if (answer.plans.some(plan => !hasScoreText(plan?.abc))) {
    throw new Error(answer.error || 'A plan returned no score');
  }
  signal?.throwIfAborted();
  const marked = await Promise.all(answer.plans.map(async plan => {
    const result = await markScore(plan.abc, words.style, words.lyrics, words.cot, false);
    signal?.throwIfAborted();
    if (failed(result)) throw new Error(result.error);
    if (!hasScoreText(result.abc)) throw new Error('A marked plan returned no score');
    return { ...plan, abc: result.abc };
  }));
  if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
  return marked;
}
