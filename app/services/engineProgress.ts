import { apiUrl } from './apiBase';
import type { YueProgress } from '../types';
import { serviceErrorStrings } from '../i18n/ruFixServiceErrors';
import type { Language } from '../i18n/translations';

/**
 * The running job's progress, pushed by the studio service as the engine log
 * moves: one stream while songs are being made, instead of a request every
 * moment. Returns the unsubscribe.
 */
export function followEngineProgress(onProgress: (progress: YueProgress | null) => void): () => void {
  const events = new EventSource(apiUrl('/v1/engine/progress'));
  events.onmessage = (message) => onProgress(JSON.parse(message.data) as YueProgress | null);
  return () => events.close();
}

/** Where a stage's counter stood when it was first seen, to tell how long the rest of it takes. */
export interface StageClock { stage: string; done: number; at: number }

/** The stage's counter and, once it has moved, the time its remaining steps take at the pace so far. */
export function stageDetail(detail: string, stage: string, clock: { current: StageClock | null }, now = Date.now(), language: Language = 'en'): string {
  const counter = /^(\d+)(?:\/(\d+))?$/.exec(detail);
  if (!counter) return '';
  const [, doneText, totalText] = counter;
  const done = Number(doneText);
  if (!Number.isSafeInteger(done)) return '';
  if (clock.current?.stage !== stage || done < clock.current.done) clock.current = { stage, done, at: now };
  const total = Number(totalText);
  if (!Number.isSafeInteger(total)) return String(done);
  const steps = serviceErrorStrings[language].generationStageDetail_steps.replace('{done}', String(done)).replace('{total}', String(total));
  const moved = done - clock.current.done;
  if (moved <= 0 || done >= total) return steps;
  const left = Math.round(((now - clock.current.at) / moved) * (total - done) / 1000);
  return `${steps} · ~${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}
