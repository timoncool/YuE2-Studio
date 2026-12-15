import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Song, YueRequest } from '../types';
import { DraftConflict, DraftStoreError, setDraftStoreForTests, type ScoreDraft } from '../services/scoreEditorDraft';
import { nativeModelSetStrings } from '../i18n/nativeModelSet';
import { apiUrl } from '../services/apiBase';
import { CreatePanel } from './CreatePanel';

const { source } = vi.hoisted(() => ({ source: { id: 'origin', title: 'Source track', audioUrl: '/origin.wav' } as Song }));
let panelLanguage: 'en' | 'de' = 'en';
vi.mock('../context/I18nContext', async original => ({
  ...await original<typeof import('../context/I18nContext')>(),
  useI18n: () => ({ language: panelLanguage, t: (key: string) => key, songCount: (count: number) => String(count) }),
}));
vi.mock('../services/studioQueries', async original => ({
  ...await original<typeof import('../services/studioQueries')>(),
  useActivity: () => ({ data: [] }),
  useAssistantStatus: () => ({ data: { available: false } }),
  useLibrarySongs: () => ({ data: [source], isSuccess: true }),
  useOpenRouterSettings: () => ({ data: { configured: false } }),
  useSetupStatus: () => ({ data: { ready: true, engine_ready: true } }),
}));
vi.mock('./ScoreView', () => ({ ScoreView: () => null }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const startupDit = 'acestep-v15-xl-turbo-Q4_K_M.gguf';
const baseDit = 'acestep-v15-xl-base-Q8_0.gguf';
const draftKey = 'studio.createDraft';
let record: (ScoreDraft & { abcUpdatedAt?: number }) | null;
let refuseWrite: boolean;
let refuseRead: boolean;
let ditDownloaded: boolean;
let ditDownloading: boolean;
let ditDownloadDone: boolean;
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
let sent: YueRequest[];

const installDit = vi.fn();
const cancelDit = vi.fn();
const planAce = vi.fn();
const changeMusicEngine = vi.fn();

beforeEach(() => {
  panelLanguage = 'en';
  record = null;
  refuseWrite = false;
  refuseRead = false;
  ditDownloaded = false;
  ditDownloading = false;
  ditDownloadDone = false;
  installDit.mockReset().mockImplementation(() => {
    ditDownloading = true;
    return Response.json({ installing: true });
  });
  cancelDit.mockReset();
  planAce.mockReset();
  changeMusicEngine.mockReset();
  localStorage.clear();
  localStorage.setItem('studio.createFolded', JSON.stringify(['!ace-source']));
  setDraftStoreForTests({
    async read() {
      if (refuseRead) throw new DraftStoreError('read the score draft: UnknownError');
      return record;
    },
    async replace(expected, next) {
      if (refuseWrite) throw new DraftStoreError('write the score draft: QuotaExceededError');
      if (expected !== (record?.revision ?? null)) throw new DraftConflict();
      record = { ...next, revision: crypto.randomUUID() };
      return record;
    },
  });
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/v1/adapters') return Response.json({ installed: [], slots: [], installing: [] });
    if (url === '/v1/rvc/voices') return Response.json([]);
    if (url === '/v1/music/pair') return Response.json({ revision: 1, stage: 'idle', requested: null, active: null, elapsed_ms: 0 });
    if (url === apiUrl('/v1/score/check')) return Response.json({ problem: null });
    if (url === apiUrl('/v1/ace/plan')) return planAce();
    if (url === apiUrl('/v1/ace/dits/install')) return options?.method === 'DELETE' ? cancelDit() : installDit();
    if (url === apiUrl('/v1/ace/dits')) return Response.json({ dits: [
      { file: startupDit, bytes: 100, installed: true },
      { file: baseDit, bytes: 100, installed: ditDownloaded, download: ditDownloading ? {
        downloaded_bytes: ditDownloadDone || ditDownloaded ? 100 : 25, total_bytes: 100, done: ditDownloadDone || ditDownloaded,
      } : null },
    ] });
    if (url === apiUrl('/v1/music/native/acestep-cpp/profiles')) return Response.json({
      engine: 'acestep-cpp', engine_installed: true,
      profiles: [{ id: 'original', label: 'Original', ready: true, missing: [], recommended: true, roles: { dit: startupDit } }],
    });
    return Response.json({});
  }));
  sent = [];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  client.clear();
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setDraftStoreForTests(null);
});

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const render = async (musicEngine: 'local' | 'acestep-cpp', initialData?: { song: Song; timestamp: number }) => {
  act(() => root.render(<QueryClientProvider client={client}>
    <CreatePanel musicEngine={musicEngine} onGenerate={request => sent.push(request)} isGenerating={false} queuedScoreComposition={{ current: null }}
      onMusicEngineChange={musicEngine === 'acestep-cpp' ? changeMusicEngine : undefined} initialData={initialData}
      playlists={[]} playlistId="" onCreatePlaylist={async () => null} onChoosePlaylist={() => undefined} />
  </QueryClientProvider>));
  await flush();
};
const button = (label: string, within: ParentNode = host) => [...within.querySelectorAll('button')]
  .find(element => element.textContent?.trim() === label)!;
const textBox = (label: string) => host.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!;
const enter = (label: string, value: string) => act(() => {
  const element = textBox(label);
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
});
const click = (element: HTMLElement) => act(() => element.click());
const modelSettings = () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]:not([aria-label])')!;
const openDits = async () => {
  click(modelSettings());
  await flush();
  const dialog = document.getElementById(modelSettings().getAttribute('aria-controls')!)!;
  click([...dialog.querySelectorAll('button')].find(element => element.textContent?.startsWith('DiT'))!);
  return dialog;
};
const pickBase = (dialog: HTMLElement) => click([...dialog.querySelectorAll('button')]
  .find(element => element.textContent?.startsWith('Q8'))!);

it.each([
  ['de', 'audio.cpp', 'stable_audio', 'stable_audio_3_small_music_q8_0'],
  ['en', 'audio.cpp', 'stable_audio', 'stable_audio_3_small_music_q8_0'],
  ['de', 'hotstep', 'stable-audio-3-medium', 'stable-audio-3-medium'],
  ['en', 'hotstep', 'stable-audio-3-medium', 'stable-audio-3-medium'],
] as const)('restores SA3 %s %s (%s), then opens MiniMax with that preference intact',
  async (language, engine, profileId, archivedProfile) => {
    panelLanguage = language;
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    const small = { id: 'stable_audio', name: 'Stable Audio 3', profile_id: 'stable_audio_3_small_music_q8_0', ready: true, missing: [] };
    const medium = { id: 'stable-audio-3-medium', label: 'Stable Audio 3 Medium', ready: true, missing: [] };
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === '/v1/music/audio-cpp/models') return Response.json({ engine: 'audio.cpp', models: [small] });
      if (url === '/v1/music/native/hotstep/profiles') return Response.json({ engine: 'hotstep', engine_installed: true, profiles: [medium] });
      if (url === '/v1/music/native/minimaxmusic-cpp/profiles') return Response.json({ engine: 'minimaxmusic-cpp', engine_installed: true,
        profiles: [{ id: 'quality-q8', label: 'Q8', ready: true, missing: [] }] });
      return fallback(url, init);
    });
    const song = { id: 'stored-sa3', title: 'SA3 take', ditModel: engine, lmModel: archivedProfile,
      style: 'warm guitar', lyrics: '', generationParams: { duration_seconds: 4, seed: 0 } } as Song;
    function Editor({ restore }: { restore: boolean }) {
      const [selected, setSelected] = React.useState<NonNullable<React.ComponentProps<typeof CreatePanel>['musicEngine']>>(engine);
      return <QueryClientProvider client={client}>
        <CreatePanel musicEngine={selected} onMusicEngineChange={setSelected} onGenerate={request => sent.push(request)}
          initialData={restore ? { song, timestamp: 1 } : undefined} isGenerating={false}
          queuedScoreComposition={{ current: null }} playlists={[]} playlistId=""
          onCreatePlaylist={async () => null} onChoosePlaylist={() => undefined} />
      </QueryClientProvider>;
    }
    const saved = () => JSON.parse(localStorage.getItem('studio.nativeMusicProfiles') ?? '{}').selected?.[engine];
    act(() => root.render(<Editor restore />));
    await flush();
    expect(saved()).toBe(profileId);
    act(() => root.render(null));
    act(() => root.render(<Editor restore={false} />));
    await flush();
    expect(saved()).toBe(profileId);
    enter('styleCardTitle', 'warm guitar');
    click(button('create'));
    expect(sent.at(-1)).toMatchObject({ music_source: engine === 'audio.cpp'
      ? { kind: 'audio_cpp', model: profileId }
      : { kind: 'native', engine, model: profileId }, seed: 0 });
    click(host.querySelector('button[aria-haspopup="menu"]')!);
    click([...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
      .find(item => item.querySelector('span span')?.textContent === 'MiniMax Music3')!);
    await flush();
    expect(host.textContent).toContain(language === 'de' ? 'Strukturierte Beschreibung' : 'Structured caption');
    expect(saved()).toBe(profileId);
  });

it.each(['styleCardTitle', 'lyrics', 'both'] as const)('keeps edits to %s while planning and when undoing the plan', async edited => {
  let finish!: (response: Response) => void;
  planAce.mockReturnValue(new Promise<Response>(resolve => { finish = resolve; }));
  await render('acestep-cpp');
  enter('aceSongIdea', 'An early train');
  enter('styleCardTitle', 'Original style');
  enter('lyrics', 'Original lyrics');
  click(button('aceInspire'));
  expect(planAce).toHaveBeenCalledOnce();

  const styleEdited = edited !== 'lyrics';
  const lyricsEdited = edited !== 'styleCardTitle';
  if (styleEdited) enter('styleCardTitle', 'New style');
  if (lyricsEdited) enter('lyrics', 'New lyrics');
  finish(Response.json({ plan: { caption: 'Planned style', lyrics: 'Planned lyrics', duration: 42 } }));
  await flush();
  expect(textBox('styleCardTitle').value).toBe(styleEdited ? 'New style' : 'Planned style');
  expect(textBox('lyrics').value).toBe(lyricsEdited ? 'New lyrics' : 'Planned lyrics');
  click(button('aceUndo'));
  expect(textBox('styleCardTitle').value).toBe(styleEdited ? 'New style' : 'Original style');
  expect(textBox('lyrics').value).toBe(lyricsEdited ? 'New lyrics' : 'Original lyrics');
});

it('reopens on the newer local score after IndexedDB refuses an edit, without attaching older MIDI', async () => {
  const older = 'X:1\nK:C\nCDEF|';
  const newer = 'X:1\nK:D\nDEFG|';
  record = { draftId: 'original', revision: 'r1', abc: older, midi: new Uint8Array([77, 84, 104, 100]).buffer };
  localStorage.setItem(draftKey, JSON.stringify({ abc: older, style: 'folk' }));
  await render('local');
  refuseWrite = true;
  click(textBox('scoreCardTitle').closest('details')!.querySelector('summary')!);
  enter('scoreCardTitle', newer);
  await flush();
  expect(record.abc).toBe(older);
  click(button('Details', host.querySelector('[role="alert"]')!));
  expect(host.textContent).toContain('QuotaExceededError');
  expect(JSON.parse(localStorage.getItem(draftKey)!)).toMatchObject({ abc: newer, abcUpdatedAt: expect.any(Number) });

  act(() => root.render(null));
  await render('local');
  expect(textBox('scoreCardTitle').value).toBe(newer);
  click(button('Details', host.querySelector('[role="alert"]')!));
  expect(host.textContent).toContain('QuotaExceededError');

  act(() => root.render(null));
  refuseWrite = false;
  await render('local');
  expect(textBox('scoreCardTitle').value).toBe(newer);
  expect(JSON.parse(localStorage.getItem(draftKey)!).abc).toBe(newer);
  expect(record).toMatchObject({ abc: newer, midi: null });
});

it('adopts the newer IndexedDB score when the local ABC is out of date', async () => {
  record = { draftId: 'original', revision: 'r2', abc: 'X:1\nK:D\nDEFG|', abcUpdatedAt: 20, midi: null };
  localStorage.setItem(draftKey, JSON.stringify({ abc: 'X:1\nK:C\nCDEF|', abcUpdatedAt: 10, style: 'folk' }));
  await render('local');
  expect(textBox('scoreCardTitle').value).toBe(record.abc);
  expect(record.revision).toBe('r2');
  expect(JSON.parse(localStorage.getItem(draftKey)!)).toMatchObject({ abc: record.abc, abcUpdatedAt: 20 });
});

it.each(['an earlier version', 'a failed read'] as const)('recovers a newer unversioned ABC saved after %s', async origin => {
  const older = 'X:1\nK:C\nCDEF|';
  const newer = 'X:1\nK:D\nDEFG|';
  record = { draftId: 'original', revision: 'r1', abc: older, abcUpdatedAt: 10,
    midi: new Uint8Array([77, 84, 104, 100]).buffer };
  if (origin === 'an earlier version') {
    localStorage.setItem(draftKey, JSON.stringify({ abc: newer, abcUpdatedAt: 20 }));
  } else {
    localStorage.setItem(draftKey, JSON.stringify({ abc: older, abcUpdatedAt: 10 }));
    refuseRead = true;
    await render('local');
    click(textBox('scoreCardTitle').closest('details')!.querySelector('summary')!);
    enter('scoreCardTitle', newer);
    await flush();
    expect(record.abc).toBe(older);
    act(() => root.render(null));
    refuseRead = false;
  }
  const unversioned = JSON.parse(localStorage.getItem(draftKey)!);
  expect(unversioned.abc).toBe(newer);
  expect(unversioned).not.toHaveProperty('abcRecoveryRevision');

  await render('local');
  expect(textBox('scoreCardTitle').value).toBe(newer);
  expect(record).toMatchObject({ abc: newer, midi: null });
  expect(record.revision).not.toBe('r1');
});

it.each([true, false])('does not restore an edit rejected by another tab’s newer score revision (cache updated: %s)', async cacheUpdated => {
  const older = 'X:1\nK:C\nCDEF|';
  const rejected = 'X:1\nK:D\nDEFG|';
  const saved = { draftId: 'original', revision: 'r2', abc: 'X:1\nK:E\nEFGA|', abcUpdatedAt: 20,
    midi: new Uint8Array([77, 84, 104, 100]).buffer };
  record = { draftId: 'original', revision: 'r1', abc: older, abcUpdatedAt: 10, midi: null };
  localStorage.setItem(draftKey, JSON.stringify({ abc: older, abcUpdatedAt: 10, style: 'folk' }));
  await render('local');
  expect(textBox('scoreCardTitle').value).toBe(older);

  record = saved;
  if (cacheUpdated) localStorage.setItem(draftKey, JSON.stringify({ abc: saved.abc, abcUpdatedAt: saved.abcUpdatedAt, style: 'folk' }));
  click(textBox('scoreCardTitle').closest('details')!.querySelector('summary')!);
  enter('scoreCardTitle', rejected);
  const cached = () => JSON.parse(localStorage.getItem(draftKey)!);
  if (cacheUpdated) expect(cached().abc).toBe(saved.abc);
  else expect(cached()).toMatchObject({ abc: rejected, abcRecoveryRevision: 'r1' });
  await flush();
  expect(host.textContent).toContain('midiEdDraftConflict');
  expect(record).toBe(saved);

  act(() => root.render(null));
  await render('local');
  expect(textBox('scoreCardTitle').value).toBe(saved.abc);
  expect(record).toBe(saved);
  expect(record.midi).toBe(saved.midi);
  expect(cached().abc).toBe(saved.abc);
  expect(cached()).not.toHaveProperty('abcRecoveryRevision');
});

it('uses the requested DiT when it downloads with Model Settings closed', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  let acknowledge!: (response: Response) => void;
  installDit.mockReturnValue(new Promise<Response>(resolve => { acknowledge = resolve; }));
  await render('acestep-cpp');
  enter('styleCardTitle', 'Folk');
  const dialog = await openDits();
  pickBase(dialog);
  click(modelSettings());
  expect(dialog.isConnected).toBe(false);

  ditDownloading = true;
  acknowledge(Response.json({ installing: true }));
  await flush();
  ditDownloaded = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
  click(button('create'));
  expect(sent).toMatchObject([{ ace: { synth_model: baseDit } }]);
});

it('keeps polling a finished DiT download until the model is installed', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  await render('acestep-cpp');
  enter('styleCardTitle', 'Folk');
  const dialog = await openDits();
  pickBase(dialog);
  await flush();
  expect(dialog.querySelector('[role="progressbar"]')).not.toBeNull();

  ditDownloadDone = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
  expect(dialog.querySelector('[role="alert"]')).toBeNull();
  ditDownloaded = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
  click(modelSettings());
  click(button('create'));
  expect(sent).toMatchObject([{ ace: { synth_model: baseDit } }]);
});

it('reports a finished DiT download that is still not installed and stops polling', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  await render('acestep-cpp', { timestamp: 1, song: { ...source, ditModel: 'acestep-cpp', lmModel: 'original', style: 'Folk', lyrics: '',
    generationParams: { synth_model: startupDit } } });
  const dialog = await openDits();
  pickBase(dialog);
  await flush();
  expect(dialog.querySelector('[role="progressbar"]')).not.toBeNull();

  ditDownloadDone = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
  expect(dialog.querySelector('[role="alert"]')).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
  const alert = dialog.querySelector('[role="alert"]')!;
  click(button('Details', alert));
  expect(alert.textContent).toContain(baseDit);
  const ditReads = () => vi.mocked(fetch).mock.calls.filter(([url]) => url === apiUrl('/v1/ace/dits')).length;
  const readsAfterFailure = ditReads();
  await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
  expect(ditReads()).toBe(readsAfterFailure);

  click(modelSettings());
  click(button('create'));
  expect(sent).toMatchObject([{ ace: { synth_model: startupDit } }]);
});

it('keeps the reused song’s DiT when an earlier download finishes', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  await render('acestep-cpp');
  const dialog = await openDits();
  pickBase(dialog);
  await flush();
  expect(dialog.querySelector('[role="progressbar"]')).not.toBeNull();
  click(modelSettings());

  await render('acestep-cpp', { timestamp: 1, song: { ...source, ditModel: 'acestep-cpp', lmModel: 'original', style: 'Folk', lyrics: '',
    generationParams: { synth_model: startupDit } } });
  ditDownloaded = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
  click(button('create'));
  expect(sent).toMatchObject([{ ace: { synth_model: startupDit } }]);
});

it.each(['lego', 'extract', 'complete'])('requires Base or XL Base for %s before creating', async task => {
  ditDownloaded = true;
  await render('acestep-cpp');
  enter('styleCardTitle', 'Folk');
  click(host.querySelector<HTMLInputElement>('input[role="combobox"][aria-label="aceSource"]')!);
  click([...document.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent?.includes(source.title))!);
  click(button(`aceTask_${task}`));
  click(button('aceTrack_guitar'));

  click(button('create'));
  expect(sent).toEqual([]);
  expect(host.querySelector('[data-create-field="ace"]')?.textContent).toContain('aceBaseOnlyPick aceVariant_base / aceVariant_xl-base');

  pickBase(await openDits());
  click(modelSettings());
  click(button('create'));
  expect(sent).toHaveLength(1);
  expect(sent[0].ace).toMatchObject({ task_type: task, source_song_id: source.id, synth_model: baseDit });
});

it.each([503, 200])('keeps the pending DiT and shows the reason when cancel is refused (HTTP %d)', async status => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  cancelDit.mockReturnValue(Response.json({ cancelled: false, error: 'Cancel was refused' }, { status }));
  await render('acestep-cpp');
  enter('styleCardTitle', 'Folk');
  const dialog = await openDits();
  pickBase(dialog);
  await flush();

  click(dialog.querySelector<HTMLButtonElement>(`button[aria-label="${nativeModelSetStrings.en.cancel}"]`)!);
  await flush();
  expect(cancelDit).toHaveBeenCalledOnce();
  expect(dialog.textContent).toContain('Could not cancel the download');
  click(button('Details', dialog));
  expect(dialog.textContent).toContain('Cancel was refused');
  expect(dialog.querySelector('[role="progressbar"]')).not.toBeNull();

  ditDownloaded = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
  click(modelSettings());
  click(button('create'));
  expect(sent).toMatchObject([{ ace: { synth_model: baseDit } }]);
});
