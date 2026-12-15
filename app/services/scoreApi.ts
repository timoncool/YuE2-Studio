import { apiUrl } from './apiBase';

type Failure = { ok: false; error: string };

/** What a score route answers: a problem with the score is `ok: false` and the reason, to show as it is. */
type Answer<T> = ({ ok: true } & T) | Failure;

export function failed<T>(answer: Answer<T>): answer is Failure {
  return !answer.ok;
}

export type ScoreProblemCode = 'header_missing' | 'no_voice_bars' | 'stray_colons';
export type ScoreProblem = { code: ScoreProblemCode; fields?: string[]; count?: number; fixable: boolean };

export async function checkScore(abc: string, signal: AbortSignal): Promise<{ problem: ScoreProblem | null }> {
  const result = await postScoreRepair<{ problem: ScoreProblem | null }>('/v1/score/check', { abc }, signal);
  const problem = result?.problem;
  if (problem !== null && (typeof problem?.fixable !== 'boolean'
    || !['header_missing', 'no_voice_bars', 'stray_colons'].includes(problem.code))) {
    throw new Error('Invalid score check response');
  }
  return result;
}

export async function fixScore(abc: string, code: ScoreProblemCode): Promise<{ abc: string; added?: string[]; removed?: number }> {
  const result = await postScoreRepair<{ abc: string; added?: string[]; removed?: number }>('/v1/score/fix', { abc, code });
  if (typeof result?.abc !== 'string' || (code === 'stray_colons' && typeof result.removed !== 'number')) {
    throw new Error('Invalid score fix response');
  }
  return result;
}

async function postScoreRepair<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(apiUrl(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  const payload = await response.json().catch(() => { throw new Error(`HTTP ${response.status}`); });
  if (!response.ok) throw new Error(payload?.code ?? payload?.error ?? `HTTP ${response.status}`);
  return payload as T;
}

export function backingTempo(songId: string): Promise<Answer<{ bpm: number; method: 'beat-this' }>> {
  return post('/v1/score/backing-tempo', { song_id: songId });
}

export type BackingSpan = { start_seconds: number; end_seconds: number; label: string };
export type BackingHarmonyAnalysis = { key: string | null; chords: BackingSpan[]; sections: BackingSpan[] };

export function backingHarmony(songId: string): Promise<Answer<{ analysis: BackingHarmonyAnalysis }>> {
  return post('/v1/score/backing-harmony', { song_id: songId });
}

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<Answer<T>> {
  signal?.throwIfAborted();
  const response = await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    ...(signal && { signal }),
  });
  signal?.throwIfAborted();
  const payload = (await response.json().catch(() => null)) as Answer<T> | null;
  signal?.throwIfAborted();
  if (payload && typeof payload === 'object' && 'ok' in payload) return payload;
  return { ok: false, error: `HTTP ${response.status}` };
}

/** The score as a MIDI file: voice, instrument and chords on tracks of their own, with the tempo, meters, keys and sections. */
export async function scoreMidi(abc: string): Promise<Answer<{ bytes: Uint8Array }>> {
  const answer = await post<{ data: string }>('/v1/score/midi', { abc });
  if (failed(answer)) return answer;
  const raw = atob(answer.data);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return { ok: true, bytes };
}

export interface InstrumentalSource { style: string; lyrics: string; cot: string }

/** The score made instrumental: every Vocal note moved to Ins, Vocal left with its rests and chords. */
export async function instrumentalScore(abc: string, source?: InstrumentalSource, signal?: AbortSignal): Promise<Answer<{ abc: string; moved: number; trimmed: number; dropped: number }>> {
  const answer = await post<{ abc: string; moved: number; trimmed: number; dropped: number }>('/v1/score/instrumental', { abc, source }, signal);
  signal?.throwIfAborted();
  if (failed(answer)) return answer;
  if (typeof answer.abc !== 'string' || !answer.abc.trim()) {
    return { ok: false, error: 'The instrumental response did not include a score' };
  }
  return answer;
}

export async function markScore(abc: string, style: string, lyrics: string, cot: string, keep: boolean): Promise<Answer<{ abc: string }>> {
  return post('/v1/score/mark', { abc, style, lyrics, cot, keep });
}

export type SectionBlock = {
  index: number;
  tag: string | null;
  new_tag: string | null;
  section: number | null;
  first_line_seconds: number | null;
  status: 'kept' | 'renamed' | 'merged' | 'unsure' | 'dropped';
};

export type SectionProposal = {
  lyrics: string;
  blocks: SectionBlock[];
  filled: { section: number; tag: string; copied_from: number | null }[];
  unchanged: boolean;
};

/** The cover's lyrics retagged with the score sections they are sung in, heard in the source recording. Nothing is applied. */
export async function matchSections(input: { abc: string; lyrics: string; songId?: string | null; file?: File | null }): Promise<Answer<{ proposal: SectionProposal }>> {
  const form = new FormData();
  form.append('abc', input.abc);
  form.append('lyrics', input.lyrics);
  if (input.file) form.append('audio', input.file, input.file.name);
  else if (input.songId) form.append('song_id', input.songId);
  const response = await fetch('/v1/score/sections', { method: 'POST', body: form });
  const payload = (await response.json().catch(() => null)) as (SectionProposal & { error?: string }) | null;
  if (!response.ok || !payload) return { ok: false, error: payload?.error ?? `HTTP ${response.status}` };
  return { ok: true, proposal: payload };
}

/** A section of a chord bed, once a name, with the chords the bed plays there. */
export interface BedSection { label: string; chords: string[] }

/** What a chord bed plays, section by section, as one line. */
export function bedLine(sections: BedSection[]): string {
  return sections.map((section) => `${section.label}: ${section.chords.join(' ')}`).join(' · ');
}

/** A score of chords over rests for the lyrics' sections in a tempo, key and meter, written at once instead of planned. */
export async function chordBed(input: { bpm: number; key: string; meter: string; lyrics: string; seed?: number }): Promise<Answer<{ abc: string; bars: number; progressions: string[][]; sections: BedSection[]; seed: number }>> {
  return post('/v1/score/chord-bed', input);
}

/** The vocal line moved by whole octaves (0 only measures it), with its middle against the range the model's own scores keep. */
export async function vocalOctave(abc: string, octaves: number): Promise<Answer<{ abc: string; middle: number | null; in_range: boolean; range: [number, number] }>> {
  return post('/v1/score/vocal-octave', { abc, octaves });
}
