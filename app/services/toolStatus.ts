import { failureOf, type Failure } from '../components/kit/ErrorNote';
import type { FailureKey } from '../i18n/failures';
import { SELF_READ } from './studioQueries';
import { libraryFailure } from './toolsSong';

/** An answer of the service that was not a success: its status, and what it said. */
export class HttpFailure extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

/** The body of a successful answer; any other answer is an `HttpFailure` carrying the service's own words. */
export async function readOk<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const text = await response.text();
    let said = text;
    let code: string | undefined;
    try {
      const body = JSON.parse(text);
      if (typeof body?.error === 'string') said = body.error;
      if (typeof body?.code === 'string') code = body.code;
    } catch {
      // not JSON: the text itself is what it said
    }
    throw new HttpFailure(libraryFailure(response.status, said), response.status, code);
  }
  return response.json() as Promise<T>;
}

export async function readStatus<T>(path: string, init?: RequestInit): Promise<T> {
  return readOk<T>(await fetch(path, { headers: SELF_READ, ...init }));
}

/** What went wrong with `key` as the window shows it: the HTTP code when the service answered, the raw reason otherwise. */
export function statusFailure(key: FailureKey, error: unknown): Failure {
  if (error instanceof HttpFailure && error.status === 409 && error.code === 'card_busy_training') {
    return failureOf(key, error.message, { code: error.code });
  }
  return error instanceof HttpFailure
    ? failureOf(key, error.message, { code: 'httpStatus', status: error.status })
    : failureOf(key, error);
}

/** Keeps the shown failure when the next one is the same, so a poll that keeps failing does not redraw every second. */
export function sameFailure(previous: Failure | null, next: Failure | null): Failure | null {
  return previous && next && previous.key === next.key && previous.detail === next.detail ? previous : next;
}
