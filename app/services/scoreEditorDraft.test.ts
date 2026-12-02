import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DraftConflict, DraftStoreError, idbDraftStore, ScoreDraftSession, SCORE_MIDI_LIMIT,
  type DraftStore, type ScoreDraft, type ScoreDraftBody,
} from './scoreEditorDraft';

/** One record behind the same compare-and-set the IndexedDB store makes in a single transaction. */
function memoryStore(initial: ScoreDraft | null = null) {
  const cell = { record: initial };
  const writes: ScoreDraftBody[] = [];
  const fail = { read: null as Error | null, replace: null as Error | null };
  const store: DraftStore = {
    async read() {
      if (fail.read) throw fail.read;
      return cell.record;
    },
    async replace(expected, next) {
      if (fail.replace) throw fail.replace;
      if ((cell.record?.revision ?? null) !== expected) throw new DraftConflict();
      cell.record = { ...next, revision: crypto.randomUUID() };
      writes.push(next);
      return cell.record;
    },
  };
  return { cell, writes, fail, store };
}

const bytes = (...values: number[]) => new Uint8Array(values).buffer;
const first = (buffer: ArrayBuffer | null) => (buffer ? Array.from(new Uint8Array(buffer)) : null);

afterEach(() => vi.unstubAllGlobals());

describe('score draft session', () => {
  it('seeds the record once from the ABC the form already had', async () => {
    const { cell, store } = memoryStore();
    const session = new ScoreDraftSession(store, 'X:1\nK:C\nC|');
    const view = await session.load();
    expect(view.status).toBe('ready');
    expect(cell.record).toMatchObject({ abc: 'X:1\nK:C\nC|', midi: null, draftId: view.draftId });
  });

  it('keeps an edit made while the first draft write is pending', async () => {
    const { cell, writes, store } = memoryStore();
    let signalSeedStarted!: () => void;
    let finishSeed!: () => void;
    const seedStarted = new Promise<void>(resolve => { signalSeedStarted = resolve; });
    const seedInFlight = new Promise<void>(resolve => { finishSeed = resolve; });
    const replace = store.replace;
    vi.spyOn(store, 'replace').mockImplementationOnce(async (expected, next) => {
      signalSeedStarted();
      await seedInFlight;
      return replace(expected, next);
    });

    const session = new ScoreDraftSession(store, 'A');
    const loading = session.load();
    await seedStarted;
    session.replaceAbc('AB');
    finishSeed();

    const view = await loading;
    expect(cell.record).toMatchObject({ abc: 'AB' });
    expect(view).toMatchObject({ status: 'ready', abc: 'AB' });
    expect(session.getView()).toBe(view);

    session.replaceAbc(`${view.abc}C`);
    await session.settled();
    expect(writes.map(write => write.abc)).toEqual(['A', 'AB', 'ABC']);
  });

  it('follows a record another tab seeded first instead of overwriting it', async () => {
    const { cell, store } = memoryStore({ draftId: 'd1', revision: 'r1', abc: 'from the other tab', midi: bytes(1, 2) });
    const session = new ScoreDraftSession(store, 'old localStorage copy');
    const view = await session.load();
    expect(view).toMatchObject({ draftId: 'd1', abc: 'from the other tab' });
    expect(first(view.midi)).toEqual([1, 2]);
    expect(cell.record?.revision).toBe('r1');
  });

  it('drops the complete MIDI with an ABC that is replaced, under a new draft', async () => {
    const { cell, store } = memoryStore({ draftId: 'd1', revision: 'r1', abc: 'A', midi: bytes(1, 2, 3) });
    const session = new ScoreDraftSession(store, 'A');
    await session.load();
    session.replaceAbc('B');
    await session.settled();
    expect(cell.record).toMatchObject({ abc: 'B', midi: null });
    expect(cell.record?.draftId).not.toBe('d1');
    expect(cell.record?.revision).not.toBe('r1');
  });

  it('keeps the draft id of an ABC that never had a MIDI and writes nothing for the same text', async () => {
    const { writes, store } = memoryStore();
    const session = new ScoreDraftSession(store, 'A');
    const { draftId } = await session.load();
    session.replaceAbc('A');
    session.replaceAbc('B');
    await session.settled();
    expect(writes.map(write => write.abc)).toEqual(['A', 'B']);
    expect(writes[1].draftId).toBe(draftId);
  });

  it('commits an Apply: ABC and MIDI together, under a new revision', async () => {
    const { cell, store } = memoryStore({ draftId: 'd1', revision: 'r1', abc: 'A', midi: null });
    const session = new ScoreDraftSession(store, 'A');
    await session.load();
    const base = await session.base();
    const written = await session.commit(base, { abc: 'A edited', midi: bytes(4, 5, 6) });
    expect(written).toMatchObject({ draftId: 'd1', abc: 'A edited' });
    expect(first(cell.record!.midi)).toEqual([4, 5, 6]);
    expect(cell.record!.revision).not.toBe('r1');
    expect(first(session.getView().midi)).toEqual([4, 5, 6]);
  });

  it('refuses an Apply after the score changed, even back to the same text (A, B, A)', async () => {
    const { cell, store } = memoryStore({ draftId: 'd1', revision: 'r1', abc: 'A', midi: bytes(1) });
    const session = new ScoreDraftSession(store, 'A');
    await session.load();
    const base = await session.base();
    session.replaceAbc('B');
    session.replaceAbc('A');
    await session.settled();
    const revision = cell.record!.revision;
    await expect(session.commit(base, { abc: 'A', midi: bytes(9) })).rejects.toBeInstanceOf(DraftConflict);
    expect(cell.record!.revision).toBe(revision);
    expect(cell.record!.midi).toBeNull();
  });

  it('refuses an Apply once the form was reset or undone after the editor opened', async () => {
    const { store } = memoryStore({ draftId: 'd1', revision: 'r1', abc: 'A', midi: bytes(1) });
    const session = new ScoreDraftSession(store, 'A');
    await session.load();
    const base = await session.base();
    session.mutate({ draftId: 'd1', abc: 'A', midi: bytes(1) });
    await expect(session.commit(base, { abc: 'A', midi: bytes(2) })).rejects.toBeInstanceOf(DraftConflict);
    expect(first(session.getView().midi)).toEqual([1]);
  });

  it('undo puts back the earlier ABC with its MIDI and draft, under a fresh revision', async () => {
    const { cell, store } = memoryStore({ draftId: 'd1', revision: 'r1', abc: 'A', midi: bytes(7, 7) });
    const session = new ScoreDraftSession(store, 'A');
    await session.load();
    const before = { draftId: session.getView().draftId, midi: session.getView().midi };
    session.replaceAbc('B');
    await session.settled();
    const replaced = cell.record!.revision;
    session.mutate({ ...before, abc: 'A' });
    await session.settled();
    expect(cell.record).toMatchObject({ draftId: 'd1', abc: 'A' });
    expect(first(cell.record!.midi)).toEqual([7, 7]);
    expect(cell.record!.revision).not.toBe(replaced);
    expect(cell.record!.revision).not.toBe('r1');
  });

  it('lets one of two tabs win an Apply and holds the other tab on its bytes', async () => {
    const { cell, store } = memoryStore({ draftId: 'd1', revision: 'r1', abc: 'A', midi: null });
    const one = new ScoreDraftSession(store, 'A');
    const two = new ScoreDraftSession(store, 'A');
    await one.load();
    await two.load();
    const [baseOne, baseTwo] = [await one.base(), await two.base()];
    await one.commit(baseOne, { abc: 'A from one', midi: bytes(1) });
    await expect(two.commit(baseTwo, { abc: 'A from two', midi: bytes(2) })).rejects.toBeInstanceOf(DraftConflict);
    expect(cell.record).toMatchObject({ abc: 'A from one' });
    expect(first(cell.record!.midi)).toEqual([1]);
    expect(two.getView().status).toBe('conflict');
    two.replaceAbc('typed after the conflict');
    await two.settled();
    expect(cell.record).toMatchObject({ abc: 'A from one' });
  });

  it('does not overwrite a newer draft when Create becomes visible again', async () => {
    const { cell, store } = memoryStore();
    const returning = new ScoreDraftSession(store, 'A');
    const other = new ScoreDraftSession(store, 'A');
    await returning.load();
    await returning.commit(await returning.base(), { abc: 'A from returning tab', midi: bytes(1) });
    await other.load();
    const newer = await other.commit(await other.base(), { abc: 'A from other tab', midi: bytes(2) });

    await returning.load();
    expect(cell.record).toBe(newer);

    returning.replaceAbc('A from returning tab, edited again');
    await returning.settled();
    expect(returning.getView()).toMatchObject({ status: 'conflict', error: expect.any(DraftConflict) });
    expect(cell.record).toBe(newer);
    expect(first(cell.record!.midi)).toEqual([2]);
  });

  it('reloads the record after a conflict and follows it', async () => {
    const { cell, store } = memoryStore({ draftId: 'd1', revision: 'r1', abc: 'A', midi: null });
    const one = new ScoreDraftSession(store, 'A');
    const two = new ScoreDraftSession(store, 'A');
    await one.load();
    await two.load();
    await one.commit(await one.base(), { abc: 'A from one', midi: bytes(1) });
    two.replaceAbc('A from two');
    await two.settled();
    expect(two.getView().status).toBe('conflict');
    const view = await two.reload();
    expect(view).toMatchObject({ status: 'ready', abc: 'A from one' });
    expect(first(view.midi)).toEqual([1]);
    expect(cell.record!.abc).toBe('A from one');
  });

  it('keeps the committed document when the write is refused', async () => {
    const { cell, fail, store } = memoryStore({ draftId: 'd1', revision: 'r1', abc: 'A', midi: bytes(1) });
    const session = new ScoreDraftSession(store, 'A');
    await session.load();
    const base = await session.base();
    fail.replace = new DraftStoreError('write the score draft: QuotaExceededError');
    await expect(session.commit(base, { abc: 'B', midi: bytes(2) })).rejects.toBeInstanceOf(DraftStoreError);
    expect(cell.record).toMatchObject({ revision: 'r1', abc: 'A' });
    expect(session.getView()).toMatchObject({ abc: 'A' });
    expect(first(session.getView().midi)).toEqual([1]);
    fail.replace = null;
    await expect(session.commit(base, { abc: 'B', midi: bytes(2) })).resolves.toMatchObject({ abc: 'B' });
  });

  it('says so when the store cannot be read, and refuses an Apply instead of falling back', async () => {
    const { fail, store } = memoryStore();
    fail.read = new DraftStoreError('open the score draft: IndexedDB is not available in this window.');
    const session = new ScoreDraftSession(store, 'legacy ABC');
    const view = await session.load();
    expect(view.status).toBe('failed');
    expect(view.error).toBe(fail.read);
    expect(view.abc).toBe('legacy ABC');
    session.replaceAbc('legacy ABC edited');
    await session.settled();
    const base = await session.base();
    await expect(session.commit(base, { abc: 'x', midi: bytes(1) })).rejects.toBe(fail.read);
  });

  it('holds changes made while the record loads and writes the latest over the record it found', async () => {
    const { cell, store } = memoryStore({ draftId: 'd1', revision: 'r1', abc: 'stored', midi: bytes(1) });
    const session = new ScoreDraftSession(store, 'legacy');
    const loading = session.load();
    session.replaceAbc('typed meanwhile');
    await loading;
    await session.settled();
    expect(cell.record).toMatchObject({ abc: 'typed meanwhile', midi: null });
    expect(session.getView().abc).toBe('typed meanwhile');
  });

  it('writes a burst of changes one after another, each over the revision before', async () => {
    const { cell, writes, store } = memoryStore();
    const session = new ScoreDraftSession(store, 'A');
    await session.load();
    for (const abc of ['B', 'C', 'D']) session.replaceAbc(abc);
    await session.settled();
    expect(writes.map(write => write.abc)).toEqual(['A', 'D']);
    expect(cell.record?.abc).toBe('D');
  });
});

describe('IndexedDB draft store', () => {
  it('creates draft IDs and revisions without randomUUID on a plain-HTTP LAN origin', async () => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
    let record: ScoreDraft | undefined;
    const db = {
      close: vi.fn(),
      transaction() {
        const transaction = {
          oncomplete: vi.fn(),
          objectStore: () => ({
            get() {
              const request = { result: record, onsuccess: vi.fn() };
              queueMicrotask(() => request.onsuccess());
              return request;
            },
            put(next: ScoreDraft) {
              record = next;
              queueMicrotask(() => transaction.oncomplete());
            },
          }),
        };
        return transaction;
      },
    };
    vi.stubGlobal('indexedDB', {
      open() {
        const request = { result: db, onsuccess: vi.fn() };
        queueMicrotask(() => request.onsuccess());
        return request;
      },
    });

    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    const session = new ScoreDraftSession(idbDraftStore, 'A');
    expect(await session.load()).toMatchObject({ status: 'ready', draftId: expect.stringMatching(uuid) });
    const written = await session.commit(await session.base(), { abc: 'A with MIDI', midi: bytes(1) });
    expect(written.revision).toMatch(uuid);

    session.replaceAbc('B');
    await session.settled();
    expect(record).toMatchObject({ abc: 'B', midi: null, draftId: expect.stringMatching(uuid), revision: expect.stringMatching(uuid) });
    expect(record!.draftId).not.toBe(written.draftId);
    expect(record!.revision).not.toBe(written.revision);
  });

  it('names a window without IndexedDB instead of pretending there is a draft', async () => {
    vi.stubGlobal('indexedDB', undefined);
    await expect(idbDraftStore.read()).rejects.toBeInstanceOf(DraftStoreError);
    await expect(idbDraftStore.replace(null, { draftId: 'd', abc: 'A', midi: null })).rejects.toBeInstanceOf(DraftStoreError);
  });

  it('refuses a MIDI past the 8 MiB the server accepts before touching the database', async () => {
    const open = vi.fn();
    vi.stubGlobal('indexedDB', { open });
    await expect(idbDraftStore.replace(null, { draftId: 'd', abc: 'A', midi: new ArrayBuffer(SCORE_MIDI_LIMIT + 1) })).rejects.toBeInstanceOf(DraftStoreError);
    expect(open).not.toHaveBeenCalled();
  });
});
