/**
 * The score of the Create form as one document: the ABC the engine is given
 * and, beside it, the complete MIDI the editor last handed back. The ABC stays
 * the projection the generation reads; the MIDI is never put into it, into a
 * request or into localStorage. One record in IndexedDB holds both, replaced
 * as a whole and only over the revision the writer last saw.
 */

export type ScoreDraft = { draftId: string; revision: string; abc: string; midi: ArrayBuffer | null };
export type ScoreDraftBody = { draftId: string; abc: string; midi: ArrayBuffer | null };

/** The decoded SMF the server accepts. */
export const SCORE_MIDI_LIMIT = 8 * 1024 * 1024;

/** Another writer got there first, or the score changed after the editor was opened. */
export class DraftConflict extends Error {
  readonly code = 'draft_conflict';
  constructor(message = 'The score changed after it was read.') {
    super(message);
    this.name = 'DraftConflict';
  }
}

/** The browser would not read or write the draft. */
export class DraftStoreError extends Error {
  readonly code = 'draft_store_failed';
  constructor(message: string) {
    super(message);
    this.name = 'DraftStoreError';
  }
}

export interface DraftStore {
  read(): Promise<ScoreDraft | null>;
  /** One transaction: the record becomes `next` with a new revision only while its revision is `expected` (null: there is none). */
  replace(expected: string | null, next: ScoreDraftBody): Promise<ScoreDraft>;
}

const DATABASE = 'yue2-score-draft';
const STORE = 'drafts';
const CELL = 'create';

function newDraftToken(): string {
  // Unlike randomUUID, getRandomValues is available on plain-HTTP LAN origins.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function failure(action: string, error: unknown): DraftStoreError {
  const reason = error instanceof DOMException ? `${error.name}: ${error.message}` : error instanceof Error ? error.message : String(error);
  return new DraftStoreError(`${action}: ${reason}`);
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new DraftStoreError('IndexedDB is not available in this window.'));
      return;
    }
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(failure('open the score draft', request.error));
    request.onblocked = () => reject(new DraftStoreError('open the score draft: another window holds an older version of it.'));
  });
}

function isDraft(value: unknown): value is ScoreDraft {
  const record = value as Partial<ScoreDraft> | null;
  return !!record && typeof record.draftId === 'string' && typeof record.revision === 'string' && typeof record.abc === 'string'
    && (record.midi === null || record.midi instanceof ArrayBuffer);
}

export const idbDraftStore: DraftStore = {
  async read() {
    const db = await openDatabase();
    try {
      return await new Promise<ScoreDraft | null>((resolve, reject) => {
        const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(CELL);
        request.onsuccess = () => {
          if (request.result === undefined) resolve(null);
          else if (isDraft(request.result)) resolve(request.result);
          else reject(new DraftStoreError('read the score draft: the stored record is not a score draft.'));
        };
        request.onerror = () => reject(failure('read the score draft', request.error));
      });
    } finally {
      db.close();
    }
  },

  async replace(expected, next) {
    if (next.midi && next.midi.byteLength > SCORE_MIDI_LIMIT) throw new DraftStoreError('write the score draft: the MIDI is larger than 8 MiB.');
    const db = await openDatabase();
    try {
      return await new Promise<ScoreDraft>((resolve, reject) => {
        const written: ScoreDraft = { ...next, revision: newDraftToken() };
        let conflict = false;
        const transaction = db.transaction(STORE, 'readwrite');
        const cell = transaction.objectStore(STORE);
        const current = cell.get(CELL);
        current.onsuccess = () => {
          const revision = current.result === undefined ? null : isDraft(current.result) ? current.result.revision : undefined;
          if (revision !== expected) {
            conflict = true;
            transaction.abort();
            return;
          }
          cell.put(written, CELL);
        };
        transaction.oncomplete = () => resolve(written);
        transaction.onabort = () => reject(conflict ? new DraftConflict() : failure('write the score draft', transaction.error));
        transaction.onerror = () => { /* the abort that follows carries the reason */ };
      });
    } finally {
      db.close();
    }
  },
};

let active: DraftStore | null = null;

export function draftStore(): DraftStore {
  return active ?? idbDraftStore;
}

/** Tests put a deterministic transaction behind the same interface. */
export function setDraftStoreForTests(store: DraftStore | null): void {
  active = store;
}

export type SessionStatus = 'loading' | 'ready' | 'failed' | 'conflict';

export type SessionView = {
  status: SessionStatus;
  draftId: string;
  abc: string;
  midi: ArrayBuffer | null;
  error: Error | null;
};

/** What an editor captured when it opened: the score is still the same one only while all of it holds. */
export type EditorBase = { generation: number; draftId: string; revision: string | null };

/**
 * One tab's view of the draft record. Local changes are written one at a time,
 * each over the revision the previous write returned; a write that finds
 * another revision stops the session until the record is read again.
 */
export class ScoreDraftSession {
  private status: SessionStatus = 'loading';
  private draftId: string = newDraftToken();
  private abc: string;
  private midi: ArrayBuffer | null = null;
  private revision: string | null = null;
  private generation = 0;
  private error: Error | null = null;
  private pending: ScoreDraftBody | null = null;
  private loaded = false;
  private tail: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private snapshot: SessionView;

  constructor(private readonly store: DraftStore, abc: string) {
    this.abc = abc;
    this.snapshot = this.view();
  }

  private view(): SessionView {
    return { status: this.status, draftId: this.draftId, abc: this.abc, midi: this.midi, error: this.error };
  }

  private publish(): void {
    this.snapshot = this.view();
    for (const listener of this.listeners) listener();
  }

  /** For useSyncExternalStore. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getView = (): SessionView => this.snapshot;

  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    const result = this.tail.then(run);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  /** Reads the record, or seeds it once from the ABC the form already had. Resolves with the record the session now follows. */
  load(follow = false): Promise<SessionView> {
    return this.exclusive(async () => {
      if (this.loaded && !follow) return this.snapshot;
      try {
        let record = await this.store.read();
        const untouched = follow || this.generation === 0;
        if (!record && untouched) {
          try {
            record = await this.store.replace(null, { draftId: this.draftId, abc: this.abc, midi: null });
          } catch (error) {
            if (!(error instanceof DraftConflict)) throw error;
            record = await this.store.read();
          }
        }
        this.revision = record?.revision ?? null;
        if (record && untouched) {
          this.draftId = record.draftId;
          this.abc = record.abc;
          this.midi = record.midi;
        }
        this.loaded = true;
        this.status = 'ready';
        this.error = null;
        if (!untouched) this.pending = { draftId: this.draftId, abc: this.abc, midi: this.midi };
      } catch (error) {
        this.status = 'failed';
        this.error = error instanceof Error ? error : new DraftStoreError(String(error));
      }
      this.publish();
      if (this.status === 'ready' && this.pending) await this.flush();
      return this.snapshot;
    });
  }

  /** Reads the record again, dropping what this tab held that the record does not. */
  reload(): Promise<SessionView> {
    this.pending = null;
    this.generation++;
    this.status = 'loading';
    this.publish();
    return this.load(true);
  }

  /** A change to the score that is not an Apply: the new ABC and, with it, the MIDI it goes with. */
  mutate(next: ScoreDraftBody): number {
    this.generation++;
    this.draftId = next.draftId;
    this.abc = next.abc;
    this.midi = next.midi;
    this.pending = next;
    this.publish();
    if (this.loaded && this.status === 'ready') void this.exclusive(() => this.flush());
    return this.generation;
  }

  /** The ABC changed under the same draft: the complete MIDI belongs to the old ABC, so it goes. */
  replaceAbc(abc: string): void {
    if (abc === this.abc) return;
    this.mutate({ draftId: this.midi ? newDraftToken() : this.draftId, abc, midi: null });
  }

  /** Waits until every local change that can be written has been. */
  settled(): Promise<void> {
    return this.tail;
  }

  private async flush(): Promise<void> {
    const next = this.pending;
    if (!next || this.status !== 'ready') return;
    this.pending = null;
    try {
      const written = await this.store.replace(this.revision, next);
      this.revision = written.revision;
    } catch (error) {
      if (error instanceof DraftConflict) {
        this.status = 'conflict';
      } else {
        this.status = 'failed';
      }
      this.error = error instanceof Error ? error : new DraftStoreError(String(error));
      this.publish();
    }
  }

  /** What an editor opened now must be able to prove at Apply. */
  async base(): Promise<EditorBase> {
    await this.settled();
    return { generation: this.generation, draftId: this.draftId, revision: this.revision };
  }

  /**
   * The Apply of an editor: one write, only if the score is still the one the
   * editor was opened on and the record is still at the revision this tab wrote.
   */
  commit(base: EditorBase, next: { abc: string; midi: ArrayBuffer }): Promise<ScoreDraft> {
    return this.exclusive(async () => {
      if (this.status === 'failed' || this.status === 'loading') throw this.error ?? new DraftStoreError('the score draft is not loaded');
      if (this.status === 'conflict' || this.generation !== base.generation || this.draftId !== base.draftId || this.revision !== base.revision) {
        throw new DraftConflict();
      }
      let written: ScoreDraft;
      try {
        written = await this.store.replace(this.revision, { draftId: base.draftId, abc: next.abc, midi: next.midi });
      } catch (error) {
        if (error instanceof DraftConflict) {
          this.status = 'conflict';
          this.publish();
        }
        throw error;
      }
      this.revision = written.revision;
      this.generation++;
      this.abc = written.abc;
      this.midi = written.midi;
      this.publish();
      return written;
    });
  }
}
