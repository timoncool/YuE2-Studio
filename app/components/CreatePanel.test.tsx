import React, { Activity, act } from 'react';
import { readFileSync } from 'node:fs';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Song, YueRequest } from '../types';
import type { MusicRecipe } from '../services/musicRecipes';
import { mapNativeLibrarySong } from '../services/nativeLibrary';
import { useGenerations } from '../services/generations';
import { fetchAdapters } from '../services/adapters';
import { afterGenerationPause } from '../services/generationPause';
import { AuthProvider } from '../context/AuthContext';
import { ResponsiveProvider } from '../context/ResponsiveContext';
import { librarySongsNow, queryClient, useLibrarySongs } from '../services/studioQueries';
import { rvcApplyStrings } from '../i18n/rvcApply';
import { rvcQuickStrings } from '../i18n/rvcQuick';
import { toolResultStrings } from '../i18n/toolResult';
import { voicesPageStrings } from '../i18n/voicesPage';
import { yue2 } from '../i18n/yue2';
import { toolDevicesFixture } from './toolDevicesFixture';
import { DraftConflict, DraftStoreError, ScoreDraftSession, setDraftStoreForTests, type DraftStore, type ScoreDraft } from '../services/scoreEditorDraft';

const bridgeCommands = new Map<string, (args: Record<string, unknown>) => unknown>();
const composeScore = vi.fn();
const composePlans = vi.fn();
const transcribe = vi.fn();
const instrumentalScore = vi.fn();
const chordBed = vi.fn();
const backingTempo = vi.fn();
const backingHarmony = vi.fn();
let scoreSeconds = 0;
let ready = true;
let panelLanguage = 'en';
let enginePaused = false;
let configured = false;
let assistantAvailable = false;
let librarySongs: Song[] = [];
let setupExtras: Record<string, unknown> = {};
let setupReadFailed = false;
let libraryUnavailable = false;
let libraryReadFailed = false;
let useRealScoreSoundSource = false;
vi.mock('../context/I18nContext', async original => ({
  ...await original<typeof import('../context/I18nContext')>(),
  useI18n: () => ({ language: panelLanguage, t: (key: string) => key === 'coverFromLibraryHint' || key === 'chordBedHint' || key === 'chordBedPickHint'
    || key === 'scoreVariant' || key === 'scoreStrayColonsFixed' || key === 'scoreHeaderFixedLines' ? yue2.en[key] : key,
    songCount: (count: number) => `${count} songs` }),
}));
vi.mock('../services/studioQueries', async original => ({
  ...await original<typeof import('../services/studioQueries')>(),
  useLibrarySongs: vi.fn(() => ({ data: libraryUnavailable ? undefined : librarySongs,
    isError: libraryReadFailed, error: libraryReadFailed ? new Error('offline') : null })),
  SELF_READ: {},
  libraryChanged: vi.fn(),
  useActivity: () => ({ data: [] }),
  useAssistantStatus: () => ({ data: { available: assistantAvailable } }),
  setupStatusChanged: vi.fn(),
  useSetupStatus: () => ({ isError: setupReadFailed, data: { ready, engine_ready: ready && !enginePaused, engine_paused: enginePaused, ...setupExtras } }),
  useOpenRouterSettings: () => ({ data: { configured } }),
}));
vi.mock('../services/mcpBridge', () => ({
  useBridgeCommand: (name: string, handler: (args: Record<string, unknown>) => unknown) => bridgeCommands.set(name, handler),
}));
vi.mock('../services/transcription', async importOriginal => ({
  ...await importOriginal<typeof import('../services/transcription')>(),
  composeScore: (...args: unknown[]) => composeScore(...args),
  composePlans: (...args: unknown[]) => composePlans(...args),
  transcribe: (...args: unknown[]) => transcribe(...args),
}));
vi.mock('../services/scoreApi', async original => ({
  ...await original<typeof import('../services/scoreApi')>(),
  instrumentalScore: (abc: string) => instrumentalScore(abc),
  failed: (answer: { error?: string }) => typeof answer?.error === 'string',
  chordBed: (...args: unknown[]) => chordBed(...args),
  bedLine: () => 'Verse',
  backingTempo: (...args: unknown[]) => backingTempo(...args),
  backingHarmony: (...args: unknown[]) => backingHarmony(...args),
  matchSections: vi.fn(),
}));
vi.mock('../services/adapters', async (original) => ({
  ...(await original<typeof import('../services/adapters')>()),
  fetchAdapters: vi.fn(async () => ({ installed: [{ id: 'instrumental', origin: { type: 'catalog', catalog_id: 'yue2-instrumental' }, slots: ['ar', 'nar'], scales: {}, error: null }], installing: [], slots: [] })),
  installCatalogAdapters: vi.fn(),
  useAdapterLibrary: () => ({ installed: [], slots: [] }),
}));
vi.mock('./AdapterPicker', async original => {
  const { AdapterPicker } = await original<typeof import('./AdapterPicker')>();
  return { AdapterPicker: (props: React.ComponentProps<typeof AdapterPicker>) => props.nativeLibrary ? <AdapterPicker {...props} /> : null };
});
vi.mock('./AudioWaveform', () => ({ AudioWaveform: () => null }));
vi.mock('./ScoreView', () => ({
  ScoreView: ({ abc, afterActions, editsDisabled, onEdit }: React.ComponentProps<typeof import('./ScoreView')['ScoreView']>) =>
    <div data-notation={abc}>
      <button>scoreListen</button><button>scoreDownload</button>
      <button onClick={onEdit} disabled={editsDisabled}>scoreEdit</button>
      {afterActions}
    </div>,
}));
vi.mock('./midi/midiSynth', () => ({ MidiSynth: class {
  get currentTime() { return scoreSeconds; }
  async playAlone() {}
  dispose() {}
} }));
vi.mock('./WindowAudioCapture', () => ({
  WindowAudioCapture: ({ disabled, onRecording }: { disabled: boolean; onRecording: (file: File) => void }) =>
    <button disabled={disabled} onClick={() => onRecording(new File(['RIFF'], 'window-audio.wav', { type: 'audio/wav' }))}>Finish fixture recording</button>,
}));
type EditorSource = {
  abc: string;
  midi: ArrayBuffer | null;
  onApply: (abc: string, lyrics: string | null, midi: ArrayBuffer) => Promise<void>;
};
const editorSources: EditorSource[] = [];
vi.mock('./midi/MidiEditor', () => ({
  MidiEditor: ({ source, onClose }: { source: EditorSource; onClose: () => void }) => {
    editorSources.push(source);
    return <><div role="dialog" aria-label="MIDI editor">{source.abc}</div><button onClick={onClose}>close editor</button></>;
  },
}));
vi.mock('./MidiImportDialog', () => ({
  MidiImportDialog: ({ initial, initialFile, onOpen }: React.ComponentProps<typeof import('./MidiImportDialog')['MidiImportDialog']>) =>
    <div role="dialog" aria-label="MIDI import">{initialFile?.name}
      {initial && <button onClick={() => onOpen({
        abc: 'X:1\nK:D\nDEFG|', lyrics: null, summary: '', mode: 'full',
      })}>{initial.name}</button>}
      {initialFile && <button onClick={() => onOpen({
        abc: 'X:1\nK:D\nDEFG|', lyrics: null, summary: '', mode: 'full',
        editorMidi: initialFile.name === 'precise.mid' ? smf(0xff, 0x51, 3, 7, 0xa1, 0xff) : undefined,
      })}>Apply fixture MIDI</button>}
    </div>,
}));
vi.mock('./kit/SoundSource', async original => {
  const actual = await original<typeof import('./kit/SoundSource')>();
  const { SoundSource } = actual;
  return {
    ...actual,
    SoundSource: (props: React.ComponentProps<typeof SoundSource>) => {
      if (useRealScoreSoundSource || (props.place !== 'score-mic' && props.place !== 'score-track')) return <SoundSource {...props} />;
      return <div data-sound-sources={props.sources?.join(',')}>
        {props.sources?.map(origin => <button key={origin} disabled={props.disabled} onClick={() => {
          const song = origin === 'library' ? librarySongs[0] : undefined;
          props.onChange({ songId: song?.id ?? origin, title: song?.title ?? origin, origin, song });
        }}>Pick fixture {origin}</button>)}
      </div>;
    },
  };
});
vi.mock('./PlaylistModals', () => ({ CreatePlaylistModal: () => null, AddToPlaylistModal: () => null }));
vi.mock('./NewsPage', () => ({ NewsPage: () => null }));
vi.mock('./SlideToEnable', () => ({
  SlideToEnable: ({ on, onChange, offLabel, stopLabel }: { on: boolean; onChange: (on: boolean) => void; offLabel: string; stopLabel: string }) =>
    <button onClick={() => onChange(!on)}>{on ? stopLabel : offLabel}</button>,
}));

const { CreatePanel } = await import('./CreatePanel');
const { default: App, useScoreCompositionQueue } = await import('../App');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
const sent: YueRequest[] = [];

/** The draft record behind the same compare-and-set as the browser's transaction. */
const draftRecord: { current: ScoreDraft | null; refuse: Error | null; unreadable: Error | null } = { current: null, refuse: null, unreadable: null };
const memoryDraftStore: DraftStore = {
  async read() {
    if (draftRecord.unreadable) throw draftRecord.unreadable;
    return draftRecord.current;
  },
  async replace(expected, next) {
    if (draftRecord.refuse) throw draftRecord.refuse;
    if ((draftRecord.current?.revision ?? null) !== expected) throw new DraftConflict();
    draftRecord.current = { ...next, revision: crypto.randomUUID() };
    return draftRecord.current;
  },
};
const lastEditor = () => editorSources[editorSources.length - 1];
const smf = (...values: number[]) => new Uint8Array(values).buffer;
const bytesOf = (buffer: ArrayBuffer | null | undefined) => (buffer ? Array.from(new Uint8Array(buffer)) : null);

beforeEach(() => {
  panelLanguage = 'en';
  sent.length = 0;
  editorSources.length = 0;
  draftRecord.current = null;
  draftRecord.refuse = null;
  draftRecord.unreadable = null;
  setDraftStoreForTests(memoryDraftStore);
  bridgeCommands.clear();
  ready = true;
  enginePaused = false;
  configured = false;
  assistantAvailable = false;
  librarySongs = [];
  setupExtras = {};
  setupReadFailed = false;
  libraryUnavailable = false;
  libraryReadFailed = false;
  useRealScoreSoundSource = false;
  localStorage.clear();
  // the logic below works in cards a person would have opened; folding itself has its own test
  localStorage.setItem('studio.createFolded', JSON.stringify(['!native-settings', '!quality', '!ace-source', '!ace-Song parameters', '!ace-Quality']));
  composeScore.mockReset();
  composePlans.mockReset();
  transcribe.mockReset().mockResolvedValue('X:1\nK:C\nC');
  instrumentalScore.mockReset();
  backingTempo.mockReset();
  backingHarmony.mockReset();
  chordBed.mockReset();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({}), { status: 200 })));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  setDraftStoreForTests(null);
});

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

type PanelProps = Pick<React.ComponentProps<typeof CreatePanel>, 'onGenerateFlashStream' | 'onScoreEditorOpened' | 'musicEngine' | 'onMusicEngineChange' | 'onOpenEngines' | 'onCancelJob' | 'activeJobCount' | 'queueBusy' | 'generationPaused'> & Partial<Pick<React.ComponentProps<typeof CreatePanel>, 'playlists' | 'playlistId' | 'onChoosePlaylist'>> & { initialData?: React.ComponentProps<typeof CreatePanel>['initialData']; visible?: boolean; request?: React.ComponentProps<typeof CreatePanel>['request']; onGenerate?: (request: YueRequest) => void };
function ScoreQueueTestPanel(props: PanelProps) {
  const queueBusy = props.queueBusy ?? Boolean(props.activeJobCount);
  const queuedScoreComposition = useScoreCompositionQueue(queueBusy, true);
  return (
    <Activity mode={props.visible === false ? 'hidden' : 'visible'}>
      <CreatePanel musicEngine={props.musicEngine} onMusicEngineChange={props.onMusicEngineChange} onOpenEngines={props.onOpenEngines} onCancelJob={props.onCancelJob} onGenerate={props.onGenerate ?? (request => sent.push(request))} isGenerating={Boolean(props.activeJobCount)} queueBusy={queueBusy} queuedScoreComposition={queuedScoreComposition} activeJobCount={props.activeJobCount} request={props.request} initialData={props.initialData ?? null}
        onScoreEditorOpened={props.onScoreEditorOpened}
        onGenerateFlashStream={props.onGenerateFlashStream}
        generationPaused={props.generationPaused} playlists={props.playlists ?? []} onCreatePlaylist={async () => null} playlistId={props.playlistId ?? ''} onChoosePlaylist={props.onChoosePlaylist ?? (() => undefined)} />
    </Activity>
  );
}
const panel = (props: PanelProps) => <ScoreQueueTestPanel {...props} />;

const field = (name: string) => host.querySelector<HTMLTextAreaElement | HTMLInputElement>(name);
const type = (element: HTMLTextAreaElement | HTMLInputElement, value: string) => act(() => {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')!.set!;
  setter.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
});
const click = (element: Element) => act(() => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
const pickSong = (label: string, title: string) => {
  click(host.querySelector(`input[role="combobox"][aria-label="${label}"]`)!);
  click([...document.querySelectorAll('[role="option"]')].find(option => option.querySelector('.font-semibold')?.textContent === title)!);
};
const listField = (label: string) => host.querySelector<HTMLInputElement>(`input[role="combobox"][aria-label="${label}"]`);
const chooseOption = (label: string, text: string) => {
  click(listField(label)!);
  const option = [...document.querySelectorAll(`[role="listbox"][aria-label="${label}"] [role="option"]`)].find(node => node.textContent === text);
  expect(option, `${label}: ${text}`).toBeDefined();
  click(option!);
};
const modelPill = () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
const pickModel = (name: string) => {
  click(modelPill());
  const option = [...document.querySelectorAll('[role="menuitemradio"]')].find(node => node.querySelector('span span')?.textContent === name);
  expect(option, name).toBeDefined();
  click(option!);
};
const openModelSettings = () => {
  const toggle = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]');
  if (toggle && toggle.getAttribute('aria-expanded') !== 'true') click(toggle);
};
const engineRadios = () => {
  openModelSettings();
  return [...document.querySelectorAll<HTMLButtonElement>('[role="radiogroup"][aria-label="Music engine"] [role="radio"]')];
};
const chooseEngine = (value: string) => click(engineRadios().find(radio => radio.dataset.value === value)!);
const engineValues = () => engineRadios().map(radio => radio.dataset.value);
const chosenEngine = () => engineRadios().find(radio => radio.getAttribute('aria-checked') === 'true')?.dataset.value;
const setRadio = (id: string) => document.querySelector<HTMLInputElement>(`input[type="radio"][value="${id}"]`);
const chooseSet = (id: string) => {
  if (!setRadio(id)) openModelSettings();
  act(() => { setRadio(id)!.click(); });
};
const chosenSet = () => {
  if (!document.querySelector('input[type="radio"][name$="-set"]')) openModelSettings();
  return document.querySelector<HTMLInputElement>('input[type="radio"][name$="-set"]:checked')?.value ?? '';
};
const instrumentalSwitch = () => host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="instrumentalOnly"]');
const buttonNamed = (text: string) => {
  const buttons = [...document.querySelectorAll('button')];
  return buttons.find(button => button.textContent?.trim() === text) ?? buttons.find(button => !button.hasAttribute('aria-haspopup') && button.textContent?.includes(text));
};
const openScoreSource = (source: string, existing = true) => {
  if (existing) {
    click(host.querySelector('button[aria-label="scoreMore"]')!);
    click(buttonNamed('scoreOwnMelody')!);
  } else click(buttonNamed('scoreOwnMelodyMenu')!);
  click(document.querySelector(`[data-score-card-menu] [data-value="${source}"]`)!);
};
/** Create cannot start a song now; a field still to fill is said under the button after the first try. */
const createHeld = () => Boolean(host.querySelector('button[data-create-block]'));
/** Create is held by the studio itself (a missing model, a busy engine), not by a field the person still has to fill. */
const createUnavailable = () => Boolean(host.querySelector('button[data-create-block="system"], button[data-create-block="wait"]'));

it('opens engine management for the current engine and retains the Create draft', async () => {
  const onOpenEngines = vi.fn();
  act(() => root.render(panel({ musicEngine: 'local', onMusicEngineChange: vi.fn(), onOpenEngines })));
  await flush();
  const draft = field('textarea[aria-label="styleCardTitle"]')!;
  type(draft, 'Draft folk arrangement');
  openModelSettings();
  click(buttonNamed('Models and engines')!);
  expect(onOpenEngines).toHaveBeenCalledWith('local');
  expect(draft.value).toBe('Draft folk arrangement');
  expect(sent).toHaveLength(0);
});

it.each(['popover', 'sidebar', 'event'])('closes the model settings popover when Settings opens from %s', async source => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/setup/catalog') return Response.json({ components: [], profiles: [] });
    if (url === '/setup/update') return Response.json({
      plan: { version: '5.0.1', updated: [], added: [], retired: [], download: 0, freed: 0, show: false },
      job: null,
    });
    if (url.startsWith('/v1/hub/state?')) return Response.json({ items: [], telemetry: { acknowledged: true } });
    if (url.startsWith('/setup/own-model')) return Response.json({ files: [], community: [] });
    if (['/v1/library/playlists', '/v1/music/jobs', '/v1/music/jobs/ended'].includes(url)) return Response.json([]);
    return Response.json({});
  }));
  const originalUrl = window.location.href;
  const originalState = window.history.state;
  window.history.replaceState(null, '', '/');
  try {
    await act(async () => root.render(<AuthProvider><ResponsiveProvider><App /></ResponsiveProvider></AuthProvider>));
    openModelSettings();
    const popoverSelector = '[role="dialog"][aria-label="Model settings"]';
    const popover = document.querySelector(popoverSelector);
    expect(popover).not.toBeNull();

    if (source === 'popover') {
      click([...popover!.querySelectorAll('button')].find(button => button.textContent?.startsWith('Models and engines'))!);
    } else if (source === 'sidebar') {
      click(host.querySelector('aside button[title="Models and engines"]')!);
    } else {
      act(() => { window.dispatchEvent(new CustomEvent('yue:open-settings', { detail: 'models' })); });
    }
    await flush();

    const settings = host.querySelector('[role="dialog"][aria-modal="true"]');
    expect(settings?.querySelector('#settings-page-title')?.textContent).toBe('Models and engines');
    expect(document.querySelector(popoverSelector)).toBeNull();
  } finally {
    act(() => root.render(null));
    queryClient.clear();
    window.history.replaceState(originalState, '', originalUrl);
  }
});

it('sends the chosen library backing with the same score and words', async () => {
  const abc = 'X:1\nM:4/4\nL:1/16\nQ:1/4=120\nK:C\nV: Vocal\n"C"z16|';
  librarySongs = [{ id: 'backing', title: 'Instrumental recording', audioUrl: '/test.wav' } as Song];
  act(() => root.render(panel({ request: { id: 1, kind: 'score', abc, lyrics: 'one line' } })));
  await flush();
  openScoreSource('bed');
  pickSong('Sing over a library backing track', 'Instrumental recording');
  click(buttonNamed('create')!);
  expect(sent[0]).toMatchObject({ backing_song_id: 'backing', abc, lyrics: 'one line' });
  expect(sent[0].cover_of).toBeUndefined();
});

it('follows the lyrics sections by default when the lyrics name them, and not when they do not', async () => {
  act(() => root.render(panel({})));
  await flush();
  type(field('textarea[aria-label="styleCardTitle"]')!, 'folk rock');
  type(field('textarea[aria-label="lyrics"]')!, '[Intro]\n\n[Verse 1]\nThe light is ours');
  click(buttonNamed('create')!);
  expect(sent.at(-1)?.harmony).toMatchObject({ follow_lyrics: true });
  type(field('textarea[aria-label="lyrics"]')!, 'The light is ours');
  click(buttonNamed('create')!);
  expect(sent.at(-1)?.harmony?.follow_lyrics).toBeUndefined();
});

it('inserts the keypad stress mark through native editing and syncs the undo input', async () => {
  act(() => root.render(panel({})));
  await flush();
  const box = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="lyrics"]')!;
  const original = 'варианты';
  type(box, original);
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  const execCommand = vi.fn((_command: string, _showUI: boolean, text: string) => {
    const { value, selectionStart, selectionEnd } = box;
    setValue.call(box, `${value.slice(0, selectionStart)}${text}${value.slice(selectionEnd)}`);
    const caret = selectionStart + text.length;
    box.setSelectionRange(caret, caret);
    box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    return true;
  });
  Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
  try {
    act(() => {
      box.focus();
      box.setSelectionRange(5, 6);
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', code: 'AltLeft', altKey: true, bubbles: true }));
      for (const digit of '0769') {
        box.dispatchEvent(new KeyboardEvent('keydown', { key: digit, code: `Numpad${digit}`, altKey: true, bubbles: true }));
      }
      box.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', code: 'AltLeft', bubbles: true, cancelable: true }));
    });
    expect(execCommand).toHaveBeenCalledExactlyOnceWith('insertText', false, '\u0301');
    expect(box.value).toBe('вариа\u0301ты');
    expect([box.selectionStart, box.selectionEnd]).toEqual([6, 6]);
    expect(JSON.parse(localStorage.getItem('studio.createDraft')!).lyrics).toBe(box.value);

    act(() => {
      setValue.call(box, original);
      box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'historyUndo' }));
    });
    expect(JSON.parse(localStorage.getItem('studio.createDraft')!).lyrics).toBe(original);
  } finally {
    Reflect.deleteProperty(document, 'execCommand');
  }
});

it('appends after the highest verse number without filling gaps or renumbering existing sections', async () => {
  const lyrics = '[Verse 1]\nFirst\n\n[Chorus]\nRefrain\n\n[verse 2]\nSecond';
  localStorage.setItem('studio.createDraft', JSON.stringify({ lyrics }));
  act(() => root.render(panel({})));
  await flush();
  const box = field('textarea[aria-label="lyrics"]')!;
  click(buttonNamed('[Verse 3]')!);
  expect(box.value).toBe(`${lyrics}\n\n[Verse 3]\n`);
  expect(buttonNamed('[Verse 4]')).toBeTruthy();
  type(box, '[Verse 1]\nFirst\n[Verse 3]\nThird');
  click(buttonNamed('[Verse 4]')!);
  expect(box.value).toBe('[Verse 1]\nFirst\n[Verse 3]\nThird\n\n[Verse 4]\n');
  type(box, '[Verse]\nPlain');
  click(buttonNamed('[Verse]')!);
  expect(box.value).toBe('[Verse]\nPlain\n\n[Verse]\n');
});

it('keeps appending quick tags after keyboard focus alone', async () => {
  localStorage.setItem('studio.createDraft', JSON.stringify({ lyrics: 'A saved verse' }));
  act(() => root.render(panel({})));
  await flush();
  const box = field('textarea[aria-label="lyrics"]')!;
  const intro = buttonNamed('[Intro]')!;
  act(() => {
    intro.focus();
    box.setSelectionRange(0, 0);
    box.focus();
    intro.focus();
  });

  click(intro);
  expect(box.value).toBe('A saved verse\n\n[Intro]\n');
  expect(document.activeElement).toBe(box);
  expect([box.selectionStart, box.selectionEnd]).toEqual([box.value.length, box.value.length]);

  act(() => { box.setSelectionRange(0, 0); });
  click(buttonNamed('[Verse 1]')!);
  expect(box.value).toBe('A saved verse\n\n[Intro]\n\n[Verse 1]\n');
});

it.each(['pointercancel', 'pointerup'])('counts a touch as caret placement only without cancellation (%s)', async end => {
  const lyrics = 'A long song\n'.repeat(80);
  localStorage.setItem('studio.createDraft', JSON.stringify({ lyrics }));
  act(() => root.render(panel({})));
  await flush();
  const box = field('textarea[aria-label="lyrics"]')!;
  const touch = { bubbles: true, pointerType: 'touch', isPrimary: true, pointerId: 1 };
  act(() => {
    box.focus();
    box.setSelectionRange(0, 0);
    box.dispatchEvent(new PointerEvent('pointerdown', touch));
    box.dispatchEvent(new PointerEvent(end, touch));
  });

  click(buttonNamed('[Intro]')!);
  expect(box.value).toBe(end === 'pointercancel' ? `${lyrics}\n[Intro]\n` : `[Intro]\n${lyrics}`);
});

it('inserts a quick tag at the start of a lyrics drag selection released outside the field', async () => {
  localStorage.setItem('studio.createDraft', JSON.stringify({ lyrics: 'A saved verse' }));
  act(() => root.render(panel({})));
  await flush();
  const box = field('textarea[aria-label="lyrics"]')!;
  act(() => {
    box.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', isPrimary: true }));
    box.focus();
    box.setSelectionRange(2, box.value.length, 'backward');
    host.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse', isPrimary: true }));
  });

  click(buttonNamed('[Intro]')!);
  expect(box.value).toBe('A \n\n[Intro]\nsaved verse');
});

it('never splits a word with a quick tag: a caret inside a word puts the tag before it', async () => {
  localStorage.setItem('studio.createDraft', JSON.stringify({ lyrics: 'первая строка\nвторая строка' }));
  act(() => root.render(panel({})));
  await flush();
  const box = field('textarea[aria-label="lyrics"]')!;
  act(() => {
    box.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', isPrimary: true }));
    box.focus();
    box.setSelectionRange(17, 17);
    host.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse', isPrimary: true }));
  });

  click(buttonNamed('[Intro]')!);
  expect(box.value).toBe('первая строка\n\n[Intro]\nвторая строка');
});

it('never puts a quick tag inside a tag that is already there', async () => {
  localStorage.setItem('studio.createDraft', JSON.stringify({ lyrics: '[Verse]\nfirst line' }));
  act(() => root.render(panel({})));
  await flush();
  const box = field('textarea[aria-label="lyrics"]')!;
  act(() => {
    box.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', isPrimary: true }));
    box.focus();
    box.setSelectionRange(4, 4);
    host.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse', isPrimary: true }));
  });

  click(buttonNamed('[Intro]')!);
  expect(box.value).toBe('[Intro]\n[Verse]\nfirst line');
});

it.each(['pointer', 'keyboard'])('keeps the caret and scroll near quick tags after %s placement', async placement => {
  const lyrics = 'A long song\n'.repeat(80);
  localStorage.setItem('studio.createDraft', JSON.stringify({ lyrics }));
  act(() => root.render(panel({})));
  await flush();
  const box = field('textarea[aria-label="lyrics"]')!;
  const intro = buttonNamed('[Intro]')!;
  act(() => {
    box.focus();
    box.dispatchEvent(placement === 'pointer'
      ? new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', isPrimary: true })
      : new KeyboardEvent('keydown', { key: 'Home', ctrlKey: true, bubbles: true }));
    box.setSelectionRange(0, 0);
    box.scrollTop = 0;
    intro.focus();
  });

  click(intro);
  expect(box.value).toBe(`[Intro]\n${lyrics}`);
  expect(document.activeElement).toBe(box);
  expect([box.selectionStart, box.selectionEnd, box.scrollTop]).toEqual([8, 8, 0]);

  click(buttonNamed('[Verse 1]')!);
  expect(box.value).toBe(`[Intro]\n\n[Verse 1]\n${lyrics}`);
  expect([box.selectionStart, box.selectionEnd, box.scrollTop]).toEqual([19, 19, 0]);
});

it('follows a new score line inside its own frame at 150% zoom without scrolling the page', async () => {
  const { ScoreView } = await vi.importActual<typeof import('./ScoreView')>('./ScoreView');
  scoreSeconds = 0;
  const observe = vi.fn();
  let reportVisibility: (visible: boolean) => void;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(report: (entries: Pick<IntersectionObserverEntry, 'intersectionRatio' | 'isIntersecting'>[]) => void) {
      reportVisibility = visible => report([{ isIntersecting: visible, intersectionRatio: 0 }]);
    }
    observe = observe;
    disconnect() {}
  });
  const pageScroll = vi.spyOn(window, 'scrollTo');
  const ancestorScroll = vi.spyOn(Element.prototype, 'scrollIntoView');
  const startingScroll = window.scrollY;
  document.documentElement.style.zoom = '1.5';
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  try {
    const abc = `X:1\nM:4/4\nL:1/4\nQ:1/4=120\nK:C\n${'CDEF|'.repeat(16)}`;
    act(() => root.render(<div style={{ overflowY: 'auto' }}>
      <ScoreView abc={abc} editsDisabled onChange={vi.fn()} onEdit={vi.fn()} showSongbook={false} />
    </div>));
    const outer = host.firstElementChild as HTMLDivElement;
    const box = host.querySelector<HTMLDivElement>('.score-view')!.parentElement!;
    box.style.overflowY = 'auto';
    expect(observe).toHaveBeenCalledWith(box);
    expect(box.contains(buttonNamed('scoreListen')!)).toBe(false);
    const actions = buttonNamed('scoreListen')!.parentElement!;
    expect([...actions.querySelectorAll('button')].map(button => button.textContent)).toEqual([
      'scoreListen', 'scoreInstrumental', 'scoreVoiceDown', 'scoreVoiceUp', 'scoreEdit', 'scoreDownload',
    ]);
    expect([...actions.querySelectorAll('button:disabled')].map(button => button.textContent)).toEqual([
      'scoreListen', 'scoreInstrumental', 'scoreVoiceDown', 'scoreVoiceUp', 'scoreEdit',
    ]);
    Object.defineProperties(box, { clientHeight: { value: 100 }, clientTop: { value: 2 }, scrollHeight: { value: 320 } });
    const bounds = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === box) return new DOMRect(0, 20, 600, 156);
      const top = this.classList.contains('abcjs-l0') ? 60 : 248;
      return new DOMRect(0, top - box.scrollTop * 1.5, 15, 15);
    });
    try {
      reportVisibility!(true);
      act(() => { vi.advanceTimersByTime(250); });
      await act(async () => { buttonNamed('scoreListen')!.click(); });
      act(() => { vi.advanceTimersToNextFrame(); });
      expect(box.scrollTop).toBe(0);

      scoreSeconds = 31;
      act(() => { vi.advanceTimersToNextFrame(); });
      expect(box.scrollTop).toBe(60);

      reportVisibility!(false);
      scoreSeconds = 0;
      act(() => { vi.advanceTimersToNextFrame(); });
      expect(box.scrollTop).toBe(60);
      expect(host.scrollTop).toBe(0);
      expect(outer.scrollTop).toBe(0);
      expect(window.scrollY).toBe(startingScroll);
      expect(pageScroll).not.toHaveBeenCalled();
      expect(ancestorScroll).not.toHaveBeenCalled();
    } finally {
      bounds.mockRestore();
    }
  } finally {
    document.documentElement.style.zoom = '';
    vi.useRealTimers();
    pageScroll.mockRestore();
    ancestorScroll.mockRestore();
  }
});

it('applies a measured backing tempo only when confirmed', async () => {
  backingTempo.mockResolvedValue({ ok: true, bpm: 121, method: 'beat-this' });
  librarySongs = [{ id: 'backing', title: 'Instrumental recording', audioUrl: '/test.wav' } as Song];
  act(() => root.render(panel({ request: { id: 1, kind: 'score', abc: 'X:1\nK:C\nC|', lyrics: 'one line' } })));
  await flush();
  openScoreSource('bed');
  expect(host.textContent).toContain('Select a backing track below');
  expect(host.textContent).not.toContain('Measure backing tempo');
  pickSong('Sing over a library backing track', 'Instrumental recording');
  expect(host.textContent).toContain('Not sure of the tempo or key? “Measure backing tempo” and “Analyze backing harmony” will suggest them.');
  const bpm = field('input[inputmode="numeric"]')!;
  const previous = bpm.value;
  click(buttonNamed('Measure backing tempo')!);
  await flush();
  expect(backingTempo).toHaveBeenCalledWith('backing');
  expect(bpm.value).toBe(previous);
  click(buttonNamed('Use 121 BPM')!);
  expect(bpm.value).toBe('121');
});

it('offers backing harmony without changing the current score or key', async () => {
  const span = { start_seconds: 0, end_seconds: 2, label: 'G' };
  backingHarmony.mockResolvedValue({ ok: true, analysis: { key: 'G', chords: [span], sections: [] } });
  librarySongs = [{ id: 'backing', title: 'Instrumental recording', audioUrl: '/test.wav' } as Song];
  const abc = 'X:1\nK:C\nC|';
  act(() => root.render(panel({ request: { id: 1, kind: 'score', abc, lyrics: 'one line' } })));
  await flush();
  openScoreSource('bed');
  pickSong('Sing over a library backing track', 'Instrumental recording');
  const key = listField('chordBedKey')!;
  expect(key.value).toBe('C');
  click(buttonNamed('Analyze backing harmony')!);
  await flush();
  expect(backingHarmony).toHaveBeenCalledWith('backing');
  expect(host.textContent).toContain('Suggested chords');
  expect(host.textContent).not.toContain('Repeated sections');
  expect(key.value).toBe('C');
  click(buttonNamed('Use key G')!);
  expect(key.value).toBe('G');
  click(buttonNamed('create')!);
  expect(sent[0]).toMatchObject({ abc, backing_song_id: 'backing' });
});

it('queues the other five readings with exactly one score and one pair of seeds', async () => {
  const abc = 'X:1\nK:C\nCDEF|';
  act(() => root.render(panel({ request: { id: 1, kind: 'score', abc, lyrics: 'one line' } })));
  await flush();
  chooseOption('Performance', 'Tight');
  const existing = buttonNamed('Create variations (5)');
  if (!existing) click(buttonNamed('advanced')!);
  const button = buttonNamed('Create variations (5)')!;
  expect(button.disabled).toBe(false);
  click(button);
  expect(sent).toHaveLength(5);
  expect(new Set(sent.map(request => request.seed)).size).toBe(1);
  expect(new Set(sent.map(request => request.lm_seed)).size).toBe(1);
  expect(new Set(sent.map(request => JSON.stringify(request.semantic_sampling))).size).toBe(5);
  for (const request of sent) {
    expect(request).toMatchObject({ abc, abc_continue: false, lm_batch_size: 1, synth_batch_size: 1 });
    expect(request.semantic_sampling?.temperature).not.toBe(0.8);
  }
});

it('uses explicit controls for the YuE2 engine and follows the shared paused state', async () => {
  act(() => root.render(panel({ onMusicEngineChange: vi.fn() })));
  await flush();
  click(buttonNamed('Unload engine')!);
  await flush();
  expect(fetch).toHaveBeenCalledWith('/engine/pause', { method: 'POST' });

  enginePaused = true;
  act(() => root.render(panel({})));
  expect(host.textContent).toContain('Engine unloaded');
  click(buttonNamed('Load engine')!);
  await flush();
  expect(fetch).toHaveBeenCalledWith('/engine/resume', { method: 'POST' });

  act(() => root.render(panel({ musicEngine: 'openrouter' })));
  expect(buttonNamed('Load engine')).toBeUndefined();
});

it.each([null, 'singer.index'])('snapshots the automatic voice replacement with index %s', async indexName => {
  const labels = voicesPageStrings.en;
  localStorage.setItem('studio.rvc.voiceId', 'installed-voice');
  localStorage.setItem('studio.rvc.backend', 'audio.cpp');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url === '/v1/rvc/voices'
    ? [{ id: 'installed-voice', model_name: 'singer.pth', index_name: indexName, version: 2, origin: { name: 'Warm singer' } }] : {})));
  act(() => root.render(panel({})));
  await flush();
  type(field('textarea')!, 'calm folk');
  click(buttonNamed('create')!);
  expect(sent[0].rvc_after).toBeUndefined();

  click(buttonNamed(rvcQuickStrings.en.after)!);
  click(buttonNamed(labels.addVoice)!);
  click([...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent?.includes('Warm singer'))!);
  expect(host.textContent).toContain('Warm singer');
  const pitch = host.querySelector(`[role="spinbutton"][aria-label="${labels.pitch}"]`)!;
  expect(pitch.getAttribute('aria-valuemin')).toBe('-24');
  expect(pitch.getAttribute('aria-valuemax')).toBe('24');
  for (let step = 0; step < 3; step++) {
    act(() => pitch.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  }
  const blend = host.querySelector<HTMLInputElement>(`input[type="range"][aria-label="${labels.blend}"]`);
  if (indexName) {
    const amount = host.querySelector<HTMLInputElement>(`input[role="spinbutton"][aria-label="${labels.blend}"]`)!;
    expect(blend).toMatchObject({ min: '0', max: '100', step: '5' });
    expect(amount.value).toBe('0%');
    type(blend!, '65');
    expect(amount.value).toBe('65%');
    act(() => amount.focus());
    type(amount, '70');
    act(() => amount.blur());
    expect(blend!.value).toBe('70');
  } else {
    expect(blend).toBeNull();
    expect(host.textContent).toContain(rvcApplyStrings.en.noIndex);
  }
  click(buttonNamed('create')!);
  expect(sent[1].rvc_after).toEqual({ voice_id: 'installed-voice', backend: 'audio.cpp', semitone_shift: -3, retrieval_blend: indexName ? 0.7 : 0 });
});

describe('pauses between repeated generations (#261)', () => {
  const renderQueue = (queueBusy: boolean, activeJobCount = 0) =>
    act(() => root.render(panel({ queueBusy, activeJobCount })));
  const openCreateOptions = () => {
    const toggle = host.querySelector<HTMLButtonElement>('button[aria-label="More: create without stopping"]')!;
    if (toggle.getAttribute('aria-expanded') !== 'true') click(toggle);
  };
  const choosePause = (value: string) => {
    openCreateOptions();
    click(document.querySelector<HTMLButtonElement>(`[role="radiogroup"][aria-label="Pause"] [data-value="${value}"]`)!);
  };
  const foreverSwitch = () => document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Create without stopping"]')!;
  const typeMinutes = (label: string, text: string) => {
    const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}, min"]`)!;
    type(input, text);
    act(() => { input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
  };
  const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

  beforeEach(async () => {
    renderQueue(true, 2);
    await flush();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    type(field('textarea')!, 'calm folk');
    openCreateOptions();
    click(foreverSwitch());
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps the original no-pause behavior by default', () => {
    click(buttonNamed('create')!);
    expect(sent).toHaveLength(1);
    renderQueue(false);
    expect(sent).toHaveLength(2);
  });

  it('counts a fixed interval only after the queue is actually empty', () => {
    choosePause('fixed');
    click(buttonNamed('create')!);
    renderQueue(true);
    advance(5 * 60_000);
    expect(sent).toHaveLength(1);
    renderQueue(false);
    advance(59_999);
    expect(sent).toHaveLength(1);
    advance(1);
    expect(sent).toHaveLength(2);
    expect(sent[1].style).toBe(sent[0].style);
  });

  it('samples a random interval and clears a pending repeat on Cancel all', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    choosePause('random');
    click(buttonNamed('create')!);
    renderQueue(false);
    advance(119_999);
    expect(sent).toHaveLength(1);
    advance(1);
    expect(sent).toHaveLength(2);

    renderQueue(true);
    renderQueue(false);
    act(() => window.dispatchEvent(new CustomEvent('yue:cancel-all')));
    advance(180_000);
    expect(sent).toHaveLength(2);
  });

  it('does not turn a longer-than-browser-timeout pause into an immediate repeat', () => {
    const callback = vi.fn();
    const cancel = afterGenerationPause(2_147_483_647 + 1000, callback);
    advance(2_147_483_647);
    expect(callback).not.toHaveBeenCalled();
    advance(999);
    expect(callback).not.toHaveBeenCalled();
    advance(1);
    expect(callback).toHaveBeenCalledTimes(1);
    cancel();
  });

  it('shows the remaining pause and cancels it from the countdown', () => {
    choosePause('fixed');
    click(buttonNamed('create')!);
    expect(host.querySelector('[role="timer"]')).toBeNull();
    renderQueue(false);
    expect(host.querySelector('[role="timer"]')?.textContent).toBe('next in 1:00');
    advance(1_000);
    expect(host.querySelector('[role="timer"]')?.textContent).toBe('next in 0:59');

    click(buttonNamed('Stop')!);
    expect(host.querySelector('[role="timer"]')).toBeNull();
    expect(buttonNamed('Stop')).toBeUndefined();
    advance(60_000);
    expect(sent).toHaveLength(1);
  });

  it('clears a pending repeat when Without stopping is switched off', () => {
    choosePause('fixed');
    click(buttonNamed('create')!);
    renderQueue(false);
    openCreateOptions();
    click(foreverSwitch());
    advance(60_000);
    expect(sent).toHaveLength(1);
  });

  it('hides the pause while the mode is off and shows an armed state before Create', () => {
    click(foreverSwitch());
    expect(document.querySelector('[role="group"][aria-label="Pause"]')).toBeNull();
    click(foreverSwitch());
    expect(document.querySelector('[role="group"][aria-label="Pause"]')).not.toBeNull();
    expect(host.textContent).toContain('Continuous generation armed');
    expect(buttonNamed('Stop')).toBeDefined();
    click(buttonNamed('create')!);
    expect(host.textContent).toContain('Without stopping');
  });

  it('takes half a minute typed with a comma, and a changed pause waits for the next one', () => {
    choosePause('fixed');
    typeMinutes('Pause', '0,5');
    click(buttonNamed('create')!);
    renderQueue(false);
    expect(host.querySelector('[role="timer"]')?.textContent).toBe('next in 0:30');
    openCreateOptions();
    typeMinutes('Pause', '5');
    expect(host.querySelector('[role="timer"]')?.textContent).toBe('next in 0:30');
    advance(30_000);
    expect(sent).toHaveLength(2);
  });

  it('swaps a random range typed the wrong way round', () => {
    choosePause('random');
    typeMinutes('Pause from', '5');
    const shown = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}, min"]`)!.value;
    expect([shown('Pause from'), shown('Pause to')]).toEqual(['3', '5']);
  });

  it('says why when the studio turns the mode off, and not when the person does', () => {
    const toasts: string[] = [];
    const listen = (event: Event) => toasts.push((event as CustomEvent<{ message: string }>).detail.message);
    window.addEventListener('yue:toast', listen);
    click(buttonNamed('create')!);
    act(() => window.dispatchEvent(new CustomEvent('yue:generation-failed')));
    expect(toasts).toEqual(['Without stopping is off: a song failed.']);
    openCreateOptions();
    click(foreverSwitch());
    click(buttonNamed('create')!);
    click(foreverSwitch());
    expect(toasts).toHaveLength(1);
    window.removeEventListener('yue:toast', listen);
  });
});

describe('Create form project selection', () => {
  const playlists = [{ id: 'work', name: 'Work' }, { id: '7', name: 'Record', kind: 'album' as const }];

  it.each(['local', 'minimaxmusic-cpp'] as const)('sends the controlled project on %s', async musicEngine => {
    if (musicEngine === 'minimaxmusic-cpp') {
      vi.mocked(fetch).mockImplementation(async url => Response.json(url === '/v1/music/native/minimaxmusic-cpp/profiles' ? {
        engine: 'minimaxmusic-cpp', engine_installed: true,
        profiles: [{ id: 'quality-q8', label: 'Quality', ready: true, missing: [], recommended: true }],
      } : {}));
    }
    const onChoosePlaylist = vi.fn();
    const render = (playlistId: string, available = playlists) =>
      act(() => root.render(panel({ musicEngine, playlists: available, playlistId, onChoosePlaylist })));
    render('');
    await flush();
    const label = musicEngine === 'local' ? 'styleCardTitle' : 'Global metadata';
    type(field(`textarea[aria-label="${label}"]`)!, 'Quiet folk');

    for (const playlist_id of ['work', '7', '']) {
      act(() => { bridgeCommands.get('create_set')!({ fields: { playlist_id } }); });
      expect(onChoosePlaylist).toHaveBeenCalledExactlyOnceWith(playlist_id);
      onChoosePlaylist.mockClear();
      render(playlist_id);
      act(() => { bridgeCommands.get('create_set')!({ fields: { lyrics: 'Stay until morning' } }); });
      expect(onChoosePlaylist).not.toHaveBeenCalled();
      expect(bridgeCommands.get('create_get')!({})).toMatchObject({ fields: { playlist_id } });
      const index = sent.length;
      click(buttonNamed('create')!);
      expect(sent).toHaveLength(index + 1);
      if (playlist_id) expect(sent[index].playlist_id).toBe(playlist_id);
      else expect(sent[index]).not.toHaveProperty('playlist_id');
    }
    render('work', [playlists[1]]);
    expect(bridgeCommands.get('create_get')!({})).toMatchObject({ fields: { playlist_id: '' } });
    click(buttonNamed('create')!);
    expect(sent).toHaveLength(4);
    expect(sent[3]).not.toHaveProperty('playlist_id');
  });

  it('rejects invalid projects and inherited field names before applying any changes', async () => {
    const onChoosePlaylist = vi.fn();
    act(() => root.render(panel({ playlists, playlistId: 'work', onChoosePlaylist })));
    await flush();
    type(field('textarea[aria-label="lyrics"]')!, 'Original');
    act(() => {
      for (const playlist_id of [null, 7, ['work'], { id: 'work' }, 'Work', ' work ', 'deleted']) {
        expect(() => bridgeCommands.get('create_set')!({ fields: { lyrics: 'Changed', playlist_id } }))
          .toThrow(/playlist_list.*""/);
      }
      expect(() => bridgeCommands.get('create_set')!({ fields: { lyrics: 'Changed', playlist_id: '7', constructor: 'bad' } }))
        .toThrow(/Unknown fields: constructor/);
    });
    expect(onChoosePlaylist).not.toHaveBeenCalled();
    expect(bridgeCommands.get('create_get')!({})).toMatchObject({ fields: { lyrics: 'Original', playlist_id: 'work' } });
  });
});

describe('automatic Create submissions', () => {
  const enableContinuous = () => {
    click(host.querySelector('button[aria-label="More: create without stopping"]')!);
    click(document.querySelector('[role="switch"][aria-label="Create without stopping"]')!);
  };

  it('repeats a MiniMax Music3 audio.cpp request with a new seed and no LM seed', async () => {
    vi.mocked(fetch).mockImplementation(async url => Response.json(url === '/v1/music/audio-cpp/models' ? {
      engine: 'audio.cpp', engine_installed: true, models: [{ id: 'minimax_music3', ready: true, missing: [] }],
    } : {}));
    const render = (activeJobCount: number) => act(() => root.render(panel({ musicEngine: 'audio.cpp', activeJobCount })));
    render(2);
    await flush();
    type(field('textarea[aria-label="styleCardTitle"]')!, 'Soft piano');
    type(field('textarea[aria-label="lyrics"]')!, 'Stay until morning');
    enableContinuous();
    click(buttonNamed('create')!);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty('lm_seed');

    render(0);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({
      music_source: { kind: 'audio_cpp', model: 'minimax_music3' },
      style: 'Soft piano', lyrics: 'Stay until morning', seed: expect.any(Number),
    });
    expect(sent[1]).not.toHaveProperty('lm_seed');
  });

  it('waits for a non-queueing backend to be idle, including before a job is accepted', async () => {
    vi.mocked(fetch).mockImplementation(async url => Response.json(url === '/v1/music/native/minimaxmusic-cpp/profiles' ? {
      engine: 'minimaxmusic-cpp', engine_installed: true,
      profiles: [{ id: 'quality-q8', label: 'Quality', ready: true, missing: [], recommended: true }],
    } : {}));
    const render = (activeJobCount: number, queueBusy: boolean) =>
      act(() => root.render(panel({ musicEngine: 'minimaxmusic-cpp', activeJobCount, queueBusy })));
    render(2, true);
    await flush();
    type(field('textarea[aria-label="Global metadata"]')!, 'Quiet folk');
    type(field('textarea[aria-label="lyrics"]')!, 'Stay until morning');
    enableContinuous();
    click(buttonNamed('create')!);
    expect(sent).toHaveLength(1);

    render(1, true);
    expect(sent).toHaveLength(1);
    render(0, true);
    expect(sent).toHaveLength(1);
    render(0, false);
    expect(sent).toHaveLength(2);
    expect(sent[1].music_source).toEqual({ kind: 'native', engine: 'minimaxmusic-cpp', model: 'quality-q8' });
  });

  it.each([
    { wait: 'a pause', pause: true, selection: 'changes', switchProfile: true },
    { wait: 'a pause', pause: true, selection: 'stays', switchProfile: false },
    { wait: 'a busy engine', pause: false, selection: 'changes', switchProfile: true },
    { wait: 'a busy engine', pause: false, selection: 'stays', switchProfile: false },
  ])('repeats after $wait only if the native profile stays selected ($selection)', async ({ pause, switchProfile }) => {
    vi.mocked(fetch).mockImplementation(async url => Response.json(url === '/v1/music/native/acestep-cpp/profiles' ? {
      engine: 'acestep-cpp', engine_installed: true,
      profiles: [
        { id: 'original', label: 'Original', ready: true, missing: [], recommended: true },
        { id: 'alternate', label: 'Alternate', ready: true, missing: [] },
      ],
    } : {}));
    const render = (activeJobCount: number) => act(() => root.render(panel({ musicEngine: 'acestep-cpp', activeJobCount })));
    render(1);
    await flush();
    type(field('textarea[aria-label="styleCardTitle"]')!, 'Soft piano');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      enableContinuous();
      if (pause) click(document.querySelector('[role="radiogroup"][aria-label="Pause"] [data-value="fixed"]')!);
      click(buttonNamed('create')!);
      const original = { kind: 'native', engine: 'acestep-cpp', model: 'original' };
      expect(sent.map(request => request.music_source)).toEqual([original]);
      if (pause) {
        render(0);
        expect(host.querySelector('[role="timer"]')).not.toBeNull();
      }
      if (switchProfile) {
        chooseSet('alternate');
        expect(chosenSet()).toBe('alternate');
      }
      if (pause) act(() => { vi.advanceTimersByTime(60_000); });
      else render(0);

      expect(sent.map(request => request.music_source)).toEqual(switchProfile ? [original] : [original, original]);
      if (switchProfile) {
        expect(host.querySelector('[role="timer"]')).toBeNull();
        expect(buttonNamed('Stop')).toBeUndefined();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a queued YuE2 request at a depth of one with fresh seeds', async () => {
    const render = (activeJobCount: number) => act(() => root.render(panel({ activeJobCount })));
    render(2);
    await flush();
    type(field('textarea[aria-label="styleCardTitle"]')!, 'Soft piano');
    enableContinuous();
    click(buttonNamed('create')!);
    expect(sent).toHaveLength(1);

    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      render(1);
      expect(sent).toHaveLength(2);
      expect(sent[1]).toMatchObject({
        music_source: { kind: 'local' }, style: 'Soft piano', seed: 0x80000000, lm_seed: 0x80000000,
      });
    } finally {
      vi.restoreAllMocks();
    }
  });

  const startAcePlan = async (button = 'aceInspireCreate') => {
    let resolvePlan!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { resolvePlan = resolve; });
    const fetcher = vi.mocked(fetch).mockImplementation(async url => {
      if (url === '/v1/ace/plan') return pending;
      if (url === '/v1/music/native/acestep-cpp/profiles') return Response.json({
        engine: 'acestep-cpp', engine_installed: true,
        profiles: [
          { id: 'original', label: 'Original', ready: true, missing: [], recommended: true },
          { id: 'alternate', label: 'Alternate', ready: true, missing: [] },
        ],
      });
      return Response.json({});
    });
    const render = (musicEngine: PanelProps['musicEngine']) => act(() => root.render(panel({ musicEngine })));
    render('acestep-cpp');
    await flush();
    type(field('textarea[aria-label="styleCardTitle"]')!, 'My style');
    type(field('textarea[aria-label="aceSongIdea"]')!, 'An early morning train');
    click(buttonNamed(button)!);
    const plan = fetcher.mock.calls.find(([url]) => url === '/v1/ace/plan')?.[1];
    expect(plan?.method).toBe('POST');
    const body = JSON.parse(String(plan?.body));
    expect(body).toEqual({ mode: 'inspire', profile: 'original', request: {
      caption: 'An early morning train', lyrics: '', vocal_language: 'unknown',
    }, cancel_id: expect.stringMatching(/^[0-9a-f]{32}$/) });
    return {
      render,
      fetcher,
      cancelId: body.cancel_id as string,
      signal: plan?.signal,
      finish: async (response = Response.json({ plan: { caption: 'Written style', lyrics: 'Morning comes', duration: 42 } })) => {
        resolvePlan(response);
        await flush();
      },
    };
  };

  it('discards an ACE plan after selecting another engine', async () => {
    const { render, finish } = await startAcePlan();
    render('local');
    await finish();
    expect(sent).toHaveLength(0);
    expect(field('textarea[aria-label="styleCardTitle"]')?.value).toBe('My style');
  });

  it('discards an ACE plan even when the same engine is picked again before the answer', async () => {
    const { render, finish } = await startAcePlan();
    render('local');
    render('acestep-cpp');
    await flush();
    await finish();
    expect(sent).toHaveLength(0);
    expect(field('textarea[aria-label="styleCardTitle"]')?.value).toBe('My style');
  });

  it('discards an ACE plan after selecting another profile in the same engine', async () => {
    const { finish } = await startAcePlan();
    chooseSet('alternate');
    await finish();
    expect(sent).toHaveLength(0);
    expect(field('textarea[aria-label="styleCardTitle"]')?.value).toBe('My style');
  });

  it('does not create the song from a plan that finishes after Cancel all', async () => {
    const { finish, fetcher, cancelId, signal } = await startAcePlan();
    act(() => window.dispatchEvent(new CustomEvent('yue:cancel-all')));
    expect(fetcher).toHaveBeenCalledWith(`/v1/ace/plan/${cancelId}/cancel`, { method: 'POST', keepalive: true });
    await finish();
    expect(signal?.aborted).toBe(true);
    expect(sent).toHaveLength(0);
    expect(field('textarea[aria-label="styleCardTitle"]')?.value).toBe('My style');
  });

  it('can cancel the active ACE plan from the idea card before any song is queued', async () => {
    const { finish, fetcher, cancelId } = await startAcePlan();
    const cancel = buttonNamed('cancel');
    expect(cancel?.disabled).toBe(false);
    click(cancel!);
    expect(fetcher).toHaveBeenCalledWith(`/v1/ace/plan/${cancelId}/cancel`, { method: 'POST', keepalive: true });
    await finish();
    expect(sent).toHaveLength(0);
    expect(buttonNamed('cancel')).toBeUndefined();
  });

  it('submits exactly one ACE request with the completed plan on the same selection', async () => {
    const { finish } = await startAcePlan();
    expect(sent).toHaveLength(0);
    await finish();
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      music_source: { kind: 'native', engine: 'acestep-cpp', model: 'original' },
      style: 'Written style', lyrics: 'Morning comes', duration_seconds: 42,
    });
  });

  it('writes the ACE plan to the form without submitting from Write the song', async () => {
    const { finish } = await startAcePlan('aceInspire');
    await finish();
    expect(sent).toHaveLength(0);
    expect(field('textarea[aria-label="styleCardTitle"]')?.value).toBe('Written style');
  });

  it('does not create the song when planning fails', async () => {
    const { finish } = await startAcePlan();
    await finish(Response.json({ error: 'The planner failed' }, { status: 500 }));
    expect(sent).toHaveLength(0);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not plan the song');
  });
});

describe('ACE source analysis', () => {
  const render = (musicEngine: PanelProps['musicEngine']) => act(() => root.render(panel({ musicEngine })));
  const setup = async () => {
    librarySongs = [
      { id: 'first', title: 'First recording', audioUrl: '/first.wav' } as Song,
      { id: 'second', title: 'Second recording', audioUrl: '/second.wav' } as Song,
    ];
    const analyses: { request: unknown; signal: AbortSignal | null | undefined; finish: (response: Response) => void }[] = [];
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === '/v1/ace/understand') return new Promise<Response>(finish => {
        analyses.push({ request: JSON.parse(String(init?.body)), signal: init?.signal, finish });
      });
      if (url === '/v1/music/native/acestep-cpp/profiles') return Response.json({
        engine: 'acestep-cpp', engine_installed: true,
        profiles: [
          { id: 'original', label: 'Original', ready: true, missing: [], recommended: true },
          { id: 'alternate', label: 'Alternate', ready: true, missing: [] },
        ],
      });
      return Response.json({});
    });
    render('acestep-cpp');
    await flush();
    pickSong('aceSource', 'First recording');
    return analyses;
  };

  it('ignores the old description without clearing the busy state of the new source analysis', async () => {
    const analyses = await setup();
    const style = field('textarea[aria-label="styleCardTitle"]')!;
    const lyrics = field('textarea[aria-label="lyrics"]')!;
    type(style, 'Draft style');
    type(lyrics, 'Draft lyrics');
    click(buttonNamed('aceDescribeSource')!);
    expect(analyses[0].request).toEqual({ song_id: 'first', profile: 'original' });

    pickSong('aceSource', 'Second recording');
    expect(analyses[0].signal?.aborted).toBe(true);
    expect(buttonNamed('aceDescribeSource')?.disabled).toBe(false);
    click(buttonNamed('aceDescribeSource')!);
    expect(analyses[1].request).toEqual({ song_id: 'second', profile: 'original' });

    await act(async () => analyses[0].finish(Response.json({ request: { caption: 'Old style', lyrics: 'Old lyrics' } })));
    expect(style.value).toBe('Draft style');
    expect(lyrics.value).toBe('Draft lyrics');
    expect(buttonNamed('aceDescribeSource')?.disabled).toBe(true);

    await act(async () => analyses[1].finish(Response.json({ request: { caption: 'New style', lyrics: 'New lyrics' } })));
    expect(style.value).toBe('New style');
    expect(lyrics.value).toBe('New lyrics');
    expect(buttonNamed('aceDescribeSource')?.disabled).toBe(false);
  });

  it.each(['profile', 'engine'])('ignores late audio codes after changing the %s', async selection => {
    const analyses = await setup();
    click(buttonNamed('aceSourceCodes')!);

    if (selection === 'profile') chooseSet('alternate');
    else {
      render('local');
      render('acestep-cpp');
      await flush();
    }
    expect(analyses[0].signal?.aborted).toBe(true);
    click(buttonNamed('aceSourceCodes')!);
    expect(analyses[1].request).toEqual({ song_id: 'first', profile: selection === 'profile' ? 'alternate' : 'original' });

    await act(async () => analyses[1].finish(Response.json({ request: { audio_codes: '3,4' } })));
    await act(async () => analyses[0].finish(Response.json({ request: { audio_codes: '1,2' } })));
    click(buttonNamed('advanced')!);
    const codes = [...host.querySelectorAll('label')].find(label => label.firstElementChild?.textContent === 'aceCodes');
    expect(codes?.querySelector('textarea')?.value).toBe('3,4');
  });
});

it('lets a MIDI file supply a cover score before installing the audio transcriber', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ catalog: { transcriber: false } })));
  act(() => root.render(panel({})));
  await flush();
  click(buttonNamed('coverMode')!);
  await flush();
  expect(buttonNamed('coverPickMidi')?.disabled).toBe(false);
  expect(buttonNamed('Finish fixture recording')?.disabled).toBe(true);
  expect(host.textContent).toContain('transcriberMissing');
});

it('reads a captured window WAV through the existing cover transcription and score form', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ catalog: { transcriber: true } })));
  act(() => root.render(panel({})));
  await flush();
  click(buttonNamed('coverMode')!);
  await flush();
  expect(host.textContent).toContain('The studio takes the melody and the track\'s saved lyrics; to recognise the singing, use “Lyrics from the source”.');
  const record = buttonNamed('Finish fixture recording')!;
  expect(record.disabled).toBe(false);
  click(record);
  await flush();
  expect(transcribe).toHaveBeenCalledWith({ file: expect.objectContaining({ name: 'window-audio.wav', type: 'audio/wav' }) },
    expect.any(Boolean), expect.any(AbortSignal));
  expect(field('textarea[aria-label="scoreCardTitle"]')?.value).toContain('X:1');
});

it('keeps an edited score across a cloud session and reopening the native form', async () => {
  localStorage.setItem('studio.createDraft', JSON.stringify({ style: 'folk', lyrics: 'verse', abc: 'X:1\nK:C\nC|' }));
  act(() => root.render(panel({ musicEngine: 'local' })));
  await flush();
  const score = 'X:1\nK:C\nC D E F|';
  type(field('textarea[aria-label="scoreCardTitle"]')!, score);
  click(buttonNamed('cotMelody')!);
  act(() => root.render(panel({ musicEngine: 'openrouter' })));
  await flush();
  act(() => root.unmount());
  root = createRoot(host);
  act(() => root.render(panel({ musicEngine: 'local' })));
  await flush();
  expect(field('textarea[aria-label="scoreCardTitle"]')!.value).toBe(score);
  expect(JSON.parse(localStorage.getItem('studio.createDraft')!)).toMatchObject({ style: 'folk', lyrics: 'verse', abc: score, cot: 'melody' });
  click(host.querySelector('button[title="resetPrompt"]')!);
  const draft = JSON.parse(localStorage.getItem('studio.createDraft')!);
  expect(draft).toMatchObject({ style: '', lyrics: '', abc: '', cot: '' });
  expect(draft).not.toHaveProperty('continueScore');
});

describe('Create score card', () => {
  const opening = 'X:1\nK:C\nCDEF|';
  const completed = `${opening}GABc|`;
  const another = 'X:1\nK:D\nDEFG|';
  const draft = (fields = {}) => localStorage.setItem('studio.createDraft', JSON.stringify({ abc: opening, style: 'folk', ...fields }));
  const abcField = () => field('textarea[aria-label="scoreCardTitle"]');
  const notation = () => host.querySelector<HTMLElement>('[data-notation]')?.dataset.notation;
  const uploadScore = async (file: File) => {
    const extension = file.name.endsWith('.mid') ? '.mid' : '.abc';
    const input = host.querySelector<HTMLInputElement>(`input[type="file"][accept^="${extension}"]:not([accept=".mid,.midi"])`)!;
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  const startAudioUpload = () => {
    click(host.querySelector('[role="radio"][data-value="file"]')!);
    const input = host.querySelector<HTMLInputElement>('input[type="file"][aria-label="scoreSourceTrack"]')!;
    Object.defineProperty(input, 'files', { value: [new File(['audio'], 'track.wav')] });
    act(() => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  };

  describe('server score check', () => {
    const checkPath = '/v1/score/check';
    const fixPath = '/v1/score/fix';
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const scoreIssue = () => host.querySelector('[data-create-field="score"]');
    const createButton = () => buttonNamed('create')!;
    const scoreRequests = () => vi.mocked(fetch).mock.calls.filter(([url]) => url === checkPath);

    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
    afterEach(() => { vi.useRealTimers(); });

    it('blocks Create for a missing vocal part and opens the folded card and note editor', async () => {
      vi.mocked(fetch).mockImplementation(async url => url === checkPath
        ? Response.json({ problem: { code: 'no_voice_bars', fixable: false } })
        : Response.json({}));
      localStorage.setItem('studio.createFolded', JSON.stringify(['score']));
      draft();
      act(() => root.render(panel({})));

      await advance(500);
      expect(createButton().disabled).toBe(true);
      const footer = createButton().closest('footer')!;
      expect(footer.textContent).toContain('scoreNoVoiceBars');
      expect(scoreIssue()).toBeNull();
      const link = footer.querySelector('a')!;
      expect(link.textContent).toBe('scoreGoTo');
      const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
      try {
        act(() => link.click());
        expect(document.activeElement).toBe(scoreIssue());
        expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ block: 'center' }));
      } finally {
        scroll.mockRestore();
      }
      expect(scoreIssue()?.textContent).toContain('scoreNoVoiceBars');
      click(buttonNamed('scoreOpenEditor')!);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(host.querySelector('[aria-label="MIDI editor"]')?.textContent).toBe(opening);
      expect(sent).toHaveLength(0);
    });

    it('adds C major through the server and can undo the replacement', async () => {
      const missingKey = 'X:1\nCDEF|';
      vi.mocked(fetch).mockImplementation(async (url, options) => {
        if (url === checkPath) return Response.json({ problem: options?.body === JSON.stringify({ abc: missingKey })
          ? { code: 'header_missing', fields: ['K:'], fixable: true } : null });
        if (url === fixPath) return Response.json({ abc: opening, added: ['K:C'] });
        return Response.json({});
      });
      draft({ abc: missingKey });
      act(() => root.render(panel({})));

      await advance(500);
      expect(createButton().disabled).toBe(true);
      expect(scoreIssue()?.textContent).toContain('scoreHeaderMissing');
      await act(async () => { buttonNamed('scoreAddCMajor')!.click(); });
      expect(fetch).toHaveBeenCalledWith(fixPath, expect.objectContaining({
        method: 'POST', body: JSON.stringify({ abc: missingKey, code: 'header_missing' }),
      }));
      expect(notation()).toBe(opening);
      expect(host.textContent).toContain('scoreHeaderFixed');
      expect(host.textContent).toContain('scoreReplaced');
      expect(createButton().disabled).toBe(false);

      click(buttonNamed('scoreUndo')!);
      expect(notation()).toBe(missingKey);
      expect(host.textContent).not.toContain('scoreHeaderFixed');
      await advance(500);
      expect(createButton().disabled).toBe(true);
    });

    it('names a missing meter or note length for what it is and lists what the repair added', async () => {
      const missingMeter = 'X:1\nL:1/8\nK:C\nV:1\nCDEF|';
      vi.mocked(fetch).mockImplementation(async (url, options) => {
        if (url === checkPath) return Response.json({ problem: options?.body === JSON.stringify({ abc: missingMeter })
          ? { code: 'header_missing', fields: ['M:'], fixable: true } : null });
        if (url === fixPath) return Response.json({ abc: opening, added: ['M:4/4'] });
        return Response.json({});
      });
      draft({ abc: missingMeter });
      act(() => root.render(panel({})));

      await advance(500);
      expect(scoreIssue()?.textContent).toContain('scoreHeaderIncomplete');
      expect(scoreIssue()?.textContent).not.toContain('scoreHeaderMissing');
      expect(buttonNamed('scoreAddCMajor')).toBeUndefined();
      await act(async () => { buttonNamed('scoreAddHeader')!.click(); });
      expect(host.textContent).toContain('Added to the header: M:4/4');
      expect(host.textContent).not.toContain('scoreHeaderFixed');
    });

    it('reports how many symbols the server removed', async () => {
      const withColons = 'X:1\nK:C\nC:D:E:F|';
      vi.mocked(fetch).mockImplementation(async url => {
        if (url === checkPath) return Response.json({ problem: { code: 'stray_colons', count: 3, fixable: true } });
        if (url === fixPath) return Response.json({ abc: opening, removed: 3 });
        return Response.json({});
      });
      draft({ abc: withColons });
      act(() => root.render(panel({})));

      await advance(500);
      expect(scoreIssue()?.textContent).toContain('scoreStrayColons');
      await act(async () => { buttonNamed('scoreRemoveStrayColons')!.click(); });
      expect(fetch).toHaveBeenCalledWith(fixPath, expect.objectContaining({
        method: 'POST', body: JSON.stringify({ abc: withColons, code: 'stray_colons' }),
      }));
      expect(notation()).toBe(opening);
      expect(buttonNamed('scoreUndo')).toBeDefined();
      expect(host.textContent).toContain('Removed symbols the model can’t sing: 3');
    });

    it('leaves the score untouched when the server rejects a repair', async () => {
      vi.mocked(fetch).mockImplementation(async url => {
        if (url === checkPath) return Response.json({ problem: { code: 'header_missing', fields: ['K:'], fixable: true } });
        if (url === fixPath) return Response.json({ code: 'score_not_fixable' }, { status: 422 });
        return Response.json({});
      });
      draft();
      act(() => root.render(panel({})));

      await advance(500);
      await act(async () => { buttonNamed('scoreAddCMajor')!.click(); });
      expect(scoreIssue()?.querySelector('[role="alert"]')?.textContent).toContain('scoreFixFailed');
      expect(notation()).toBe(opening);
      expect(buttonNamed('scoreUndo')).toBeUndefined();
      expect(createButton().disabled).toBe(true);
    });

    it('does not offer a server repair for an unfixable problem', async () => {
      vi.mocked(fetch).mockImplementation(async url => url === checkPath
        ? Response.json({ problem: { code: 'header_missing', fields: ['K:'], fixable: false } })
        : Response.json({}));
      draft();
      act(() => root.render(panel({})));

      await advance(500);
      expect(scoreIssue()?.textContent).toContain('scoreHeaderMissing');
      expect(buttonNamed('scoreAddCMajor')).toBeUndefined();
      expect(createButton().disabled).toBe(true);
    });

    it('says the check failed, with the reason, instead of passing the score silently; Create stays open', async () => {
      let broken = true;
      vi.mocked(fetch).mockImplementation(async url => {
        if (url === checkPath && broken) throw new Error('Network unavailable');
        if (url === checkPath) return Response.json({ problem: null });
        return Response.json({});
      });
      draft();
      act(() => root.render(panel({})));

      await advance(500);
      expect(scoreRequests()).toHaveLength(1);
      expect(scoreIssue()).toBeNull();
      expect(host.textContent).toContain('scoreCheckFailed');
      click(buttonNamed('Details')!);
      expect(host.textContent).toContain('Network unavailable');
      expect(createButton().disabled).toBe(false);
      expect(createUnavailable()).toBe(false);

      broken = false;
      type(abcField()!, completed);
      await advance(500);
      expect(host.textContent).not.toContain('scoreCheckFailed');
    });

    it.each([{ abc: ' \n ' }, { cot: 'off' }])('skips the check for a draft with %j', async fields => {
      draft(fields);
      act(() => root.render(panel({})));
      await advance(1000);
      expect(scoreRequests()).toHaveLength(0);
      expect(createButton().disabled).toBe(false);
    });

    it('debounces edits and ignores an older response even if it arrives after abort', async () => {
      let finishFirst!: (response: Response) => void;
      const first = new Promise<Response>(resolve => { finishFirst = resolve; });
      vi.mocked(fetch).mockImplementation(async (url, options) => {
        if (url !== checkPath) return Response.json({});
        if (options?.body === JSON.stringify({ abc: another })) return first;
        return Response.json({ problem: null });
      });
      draft();
      act(() => root.render(panel({})));

      await advance(200);
      type(abcField()!, completed);
      await advance(200);
      type(abcField()!, another);
      await advance(499);
      expect(scoreRequests()).toHaveLength(0);
      await advance(1);
      expect(scoreRequests()).toHaveLength(1);
      const [, request] = scoreRequests()[0];
      expect(request).toMatchObject({ method: 'POST', body: JSON.stringify({ abc: another }) });
      expect(request?.signal?.aborted).toBe(false);
      expect(scoreIssue()).toBeNull();
      expect(createButton().disabled).toBe(false);

      type(abcField()!, opening);
      expect(request?.signal?.aborted).toBe(true);
      await advance(500);
      expect(scoreRequests()).toHaveLength(2);
      await act(async () => { finishFirst(Response.json({ problem: { code: 'header_missing', fixable: true } })); });
      expect(scoreIssue()).toBeNull();
      expect(createButton().disabled).toBe(false);
    });
  });

  it('shows the empty state and all five sources without an ABC field', async () => {
    act(() => root.render(panel({})));
    await flush();
    expect(host.textContent).toContain('scoreEmptyTitle');
    expect(host.textContent).not.toContain('scoreEmptyHint');
    expect(abcField()).toBeNull();
    const compose = buttonNamed('composeScore');
    expect(compose).toBeDefined();
    expect([...host.querySelectorAll('button')].filter(button => button.textContent?.trim() === 'composeScore')).toEqual([compose]);
    expect(compose!.classList.contains('bg-linear-to-r')).toBe(true);
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    let title = walker.nextNode();
    while (title && title.textContent !== 'scoreEmptyTitle') title = walker.nextNode();
    expect(title).not.toBeNull();
    expect(compose!.compareDocumentPosition(title!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    click(buttonNamed('scoreOwnMelodyMenu')!);
    expect([...document.querySelectorAll<HTMLElement>('[data-score-card-menu] [role="menuitem"]')].map(item => item.dataset.value))
      .toEqual(['mic', 'track', 'midi', 'abc', 'bed']);
  });

  it.each(['mic', 'library', 'file', 'midi', 'abc', 'bed'] as const)('applies %s in place without changing either mode, and offers undo', async source => {
    draft({ cot: 'melody' });
    transcribe.mockResolvedValueOnce(another);
    chordBed.mockResolvedValueOnce({ abc: another, sections: [] });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ catalog: { transcriber: 'present' } })));
    act(() => root.render(panel({})));
    await flush();
    openScoreSource(source === 'library' || source === 'file' ? 'track' : source);
    if (source === 'mic') {
      expect(host.querySelector('[data-sound-sources="mic"]')).not.toBeNull();
      click(buttonNamed('Pick fixture mic')!);
      expect(transcribe).not.toHaveBeenCalled();
      click(buttonNamed('scoreExtractNotes')!);
    } else if (source === 'library' || source === 'file') {
      expect(host.querySelector('[data-sound-sources="library,file"]')).not.toBeNull();
      click(buttonNamed(`Pick fixture ${source}`)!);
    } else if (source === 'midi' || source === 'abc') {
      await uploadScore(new File([another], source === 'midi' ? 'tune.mid' : 'tune.abc'));
      if (source === 'midi') click(buttonNamed('Apply fixture MIDI')!);
    } else click(buttonNamed('chordBedWrite')!);
    await flush();
    if (source === 'mic' || source === 'library' || source === 'file') {
      expect(transcribe).toHaveBeenCalledExactlyOnceWith({ songId: source }, true, expect.any(AbortSignal));
    }
    if (source !== 'bed') expect(host.textContent).toContain('scoreSourceOpening');
    expect(notation()).toBe(another);
    expect(buttonNamed('cotMelody')?.getAttribute('aria-checked')).toBe('true');
    expect(buttonNamed('studioMode')?.getAttribute('aria-selected')).toBe('true');
    click(buttonNamed('scoreUndo')!);
    expect(notation()).toBe(opening);
    expect(buttonNamed('scoreUndo')).toBeUndefined();
  });

  it('offers library lyrics only after transcription and applies them only on request', async () => {
    librarySongs = [{ id: 'track-id', title: 'Track', lyrics: 'words from the track' } as Song];
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ catalog: { transcriber: 'present' } })));
    act(() => root.render(panel({})));
    await flush();
    openScoreSource('track', false);
    click(buttonNamed('Pick fixture library')!);
    await flush();
    expect(host.textContent).toContain('scoreTrackHasWords');
    expect(field('textarea[aria-label="lyrics"]')?.value).toBe('');
    click(buttonNamed('scoreTakeWords')!);
    expect(field('textarea[aria-label="lyrics"]')?.value).toBe('words from the track');
    expect(buttonNamed('scoreTakeWords')).toBeUndefined();
  });

  it('keeps the track lyrics offer until a replacement is confirmed', async () => {
    draft({ lyrics: 'Draft lyrics' });
    librarySongs = [{ id: 'track-id', title: 'Track', lyrics: 'Words from the track' } as Song];
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ catalog: { transcriber: 'present' } })));
    act(() => root.render(panel({})));
    await flush();
    openScoreSource('track');
    click(buttonNamed('Pick fixture library')!);
    await flush();
    click(buttonNamed('scoreTakeWords')!);
    expect(host.textContent).toContain('Replace the lyrics?');
    click(buttonNamed('cancel')!);
    expect(field('textarea[aria-label="lyrics"]')?.value).toBe('Draft lyrics');
    click(buttonNamed('scoreTakeWords')!);
    click(buttonNamed('Replace')!);
    expect(field('textarea[aria-label="lyrics"]')?.value).toBe('Words from the track');
    expect(buttonNamed('scoreTakeWords')).toBeUndefined();
  });

  it.each(['transcriber', 'transcriber-base'])('offers download if the selected recogniser is missing %s, then opens the source once ready', async missing => {
    const component = (kind: string) => ({ id: kind, kind, filename: `${kind}-Q8_0.gguf`, bytes: 1024 });
    const components = ['backbone', 'vae', 'transcriber', 'transcriber-base'].map(component);
    const ids = components.map(entry => entry.id);
    const models = { components, profiles: [{ id: 'selected', components: ids }] };
    const job = { id: 'install', status: 'downloading', downloaded_bytes: 0, total_bytes: 2048, error: null };
    setupExtras = { selected_profile_id: 'selected', profile_files: { transcriber: 'transcriber-Q8_0.gguf' },
      installed_components: ids.filter(id => id !== missing) };
    let transcriber: string | null = null;
    const fetcher = vi.fn(async (url: string, _options?: RequestInit) => Response.json(
      url === '/setup/catalog' ? models : url === '/setup/download' ? job : { catalog: { transcriber } },
    ));
    vi.stubGlobal('fetch', fetcher);
    act(() => root.render(panel({})));
    await flush();
    openScoreSource('mic', false);
    await flush();
    expect(host.textContent).toContain('scoreRecogniserNeeded');
    expect(host.querySelector('[data-sound-sources]')).toBeNull();
    click(buttonNamed('download')!);
    await flush();
    expect(JSON.parse(fetcher.mock.calls.find(([url]) => url === '/setup/download')![1]!.body as string))
      .toEqual({ component_ids: ['backbone', 'vae', 'transcriber', 'transcriber-base'] });
    setupExtras = { ...setupExtras, active: { ...job, downloaded_bytes: 1024 } };
    act(() => root.render(panel({})));
    expect(host.querySelector('progress')?.value).toBe(50);
    transcriber = 'present';
    setupExtras = { ...setupExtras, installed_components: ids, active: { ...job, status: 'completed' } };
    act(() => root.render(panel({})));
    await flush();
    expect(host.querySelector('progress')).toBeNull();
    expect(host.querySelector('[data-sound-sources="mic"]')).not.toBeNull();
    expect(transcribe).not.toHaveBeenCalled();
  });

  it('does not offer a download when both selected recogniser weights are installed but the engine is loading', async () => {
    const ids = ['backbone', 'vae', 'transcriber', 'transcriber-base'];
    setupExtras = { selected_component_ids: ids, installed_components: ids };
    const components = ids.map(kind => ({ id: kind, kind, filename: `${kind}-Q8_0.gguf`, bytes: 1024 }));
    vi.mocked(fetch).mockImplementation(async url => Response.json(url === '/setup/catalog'
      ? { components, profiles: [] } : { catalog: { transcriber: null } }));
    act(() => root.render(panel({})));
    await flush();
    openScoreSource('mic', false);
    await flush();
    expect(host.textContent).toContain('engineStartingHint');
    expect(buttonNamed('download')).toBeUndefined();
  });

  it('cancels the recogniser download from its progress notice', async () => {
    const ids = ['backbone', 'vae', 'transcriber', 'transcriber-base'];
    const components = ids.map(kind => ({ id: kind, kind, filename: `${kind}-Q8_0.gguf`, bytes: 1024 }));
    const job = { id: 'install', status: 'downloading', downloaded_bytes: 1024, total_bytes: 2048, error: null };
    setupExtras = { selected_component_ids: ids, installed_components: ['backbone', 'vae'] };
    vi.mocked(fetch).mockImplementation(async url => {
      if (url === '/setup/catalog') return Response.json({ components, profiles: [] });
      if (url === '/setup/download') return Response.json(job);
      if (url === '/setup/cancel') setupExtras = { ...setupExtras, active: { ...job, status: 'cancelled' } };
      return Response.json({});
    });
    act(() => root.render(panel({})));
    await flush();
    openScoreSource('mic', false);
    await flush();
    click(buttonNamed('download')!);
    await flush();
    expect(host.querySelector('progress')?.value).toBe(50);
    click(buttonNamed('cancel')!);
    await flush();
    expect(fetch).toHaveBeenCalledWith('/setup/cancel', expect.objectContaining({ method: 'POST', body: '{}' }));
    expect(host.querySelector('progress')).toBeNull();
    expect(host.textContent).toContain('scoreRecogniserCancelled');
    expect(buttonNamed('download')).toBeDefined();
  });

  it.each(['reset', 'edit', 'No score', 'Only melody'])('ignores an upload completed after %s', async change => {
    useRealScoreSoundSource = true;
    draft({ cot: 'full' });
    let finishUpload!: (response: Response) => void;
    const upload = new Promise<Response>(resolve => { finishUpload = resolve; });
    vi.mocked(fetch).mockImplementation(async url => url === '/v1/library/import'
      ? upload : Response.json({ catalog: { transcriber: 'present' } }));
    act(() => root.render(panel({})));
    await flush();
    openScoreSource('track');
    startAudioUpload();
    expect(fetch).toHaveBeenCalledWith('/v1/library/import', expect.objectContaining({ method: 'POST' }));
    if (change === 'reset') click(host.querySelector('button[aria-label="resetCreateForm"]')!);
    if (change === 'edit') type(abcField()!, another);
    if (change === 'No score') click(buttonNamed('cotOff')!);
    if (change === 'Only melody') click(buttonNamed('cotMelody')!);
    await act(async () => finishUpload(Response.json({ id: 'late', title: 'Late upload', metadata: { duration_seconds: 20 } })));
    expect(transcribe).not.toHaveBeenCalled();
    if (change === 'No score') click(buttonNamed('cotFull')!);
    expect(notation()).toBe(change === 'reset' ? undefined : change === 'edit' ? another : opening);
  });

  it.each([600, 601])('enforces the ten-minute limit on an imported file of %i seconds', async seconds => {
    useRealScoreSoundSource = true;
    draft();
    vi.mocked(fetch).mockImplementation(async url => Response.json(url === '/v1/library/import'
      ? { id: 'recording', title: 'Recording', metadata: { duration_seconds: seconds } }
      : { catalog: { transcriber: 'present' } }));
    act(() => root.render(panel({})));
    await flush();
    openScoreSource('track');
    startAudioUpload();
    await flush();
    if (seconds === 600) {
      expect(transcribe).toHaveBeenCalledExactlyOnceWith({ songId: 'recording' }, false, expect.any(AbortSignal));
      expect(notation()).toBe('X:1\nK:C\nC');
    } else {
      expect(transcribe).not.toHaveBeenCalled();
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('scoreBadAudio');
      expect(notation()).toBe(opening);
    }
  });

  it('shows a transcription failure with its raw detail and lets the user choose another track', async () => {
    draft();
    const message = 'Could not decode audio stream: unsupported audio codec';
    transcribe.mockRejectedValueOnce(new Error(message));
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ catalog: { transcriber: 'present' } })));
    act(() => root.render(panel({})));
    await flush();
    openScoreSource('track');
    click(buttonNamed('Pick fixture file')!);
    await flush();
    const problem = host.querySelector('[role="alert"]');
    expect(problem?.textContent).toContain('Could not write the score from the recording');
    expect(problem?.textContent).not.toContain('scoreBadAudio');
    click(buttonNamed('Details')!);
    expect(problem?.textContent).toContain(message);
    click(buttonNamed('scoreChooseAnother')!);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(notation()).toBe(opening);
  });

  it('rejects a track known to exceed ten minutes before transcription', async () => {
    draft();
    librarySongs = [{ id: 'long-track', title: 'Long track', durationSeconds: 601 } as Song];
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ catalog: { transcriber: 'present' } })));
    act(() => root.render(panel({})));
    await flush();
    openScoreSource('track');
    click(buttonNamed('Pick fixture library')!);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('scoreBadAudio');
    expect(buttonNamed('scoreChooseAnother')).toBeDefined();
    expect(transcribe).not.toHaveBeenCalled();
    expect(notation()).toBe(opening);
  });

  it('keeps the previous score if recognition finishes after Stop', async () => {
    draft();
    let complete!: (score: string) => void;
    transcribe.mockImplementationOnce(() => new Promise<string>(resolve => { complete = resolve; }));
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ catalog: { transcriber: 'present' } })));
    act(() => root.render(panel({})));
    await flush();
    openScoreSource('track');
    click(buttonNamed('Pick fixture file')!);
    expect(host.textContent).toContain('scoreListeningTrack');
    click(buttonNamed('scoreStopRecognition')!);
    expect(transcribe.mock.calls[0][2].aborted).toBe(true);
    expect(host.textContent).toContain('scoreRecognitionStopped');
    await act(async () => complete(another));
    expect(notation()).toBe(opening);
    expect(buttonNamed('scoreUndo')).toBeUndefined();
  });

  it('opens the notes and editor, and keeps the score when No score collapses the card', async () => {
    draft();
    act(() => root.render(panel({})));
    await flush();
    expect(notation()).toBe(opening);
    expect(abcField()?.closest('details')?.open).toBe(false);
    click(buttonNamed('scoreEdit')!);
    await flush();
    expect(host.querySelector('[aria-label="MIDI editor"]')?.textContent).toBe(opening);

    const melody = buttonNamed('cotMelody')!;
    act(() => { melody.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
    expect(buttonNamed('cotOff')?.getAttribute('aria-checked')).toBe('true');
    expect(host.textContent).toContain('scoreSavedOff');
    expect(buttonNamed('cotFull')?.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(melody.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(notation()).toBeUndefined();
    expect(abcField()).toBeNull();
    click(melody);
    expect(notation()).toBe(opening);
  });

  it('continues from the displayed score and keeps exactly one replacement to undo', async () => {
    draft();
    composeScore.mockResolvedValueOnce(completed).mockResolvedValueOnce(another);
    act(() => root.render(panel({})));
    await flush();
    click(buttonNamed('composeContinue')!);
    await flush();
    expect(composeScore).toHaveBeenNthCalledWith(1, expect.objectContaining({ opening }), expect.any(AbortSignal));
    expect(notation()).toBe(completed);
    expect(host.textContent).toContain('scoreReplaced');
    click(buttonNamed('composeContinue')!);
    await flush();
    expect(composeScore).toHaveBeenNthCalledWith(2, expect.objectContaining({ opening: completed }), expect.any(AbortSignal));
    expect(notation()).toBe(another);
    click(buttonNamed('scoreUndo')!);
    expect(notation()).toBe(completed);
    expect(host.textContent).not.toContain('scoreReplaced');
    expect(buttonNamed('scoreUndo')).toBeUndefined();
  });

  describe('complete MIDI of the score editor (#614)', () => {
    const applied = `${opening}GABc|`;
    const openEditor = async () => {
      click(buttonNamed('scoreEdit')!);
      await flush();
      return lastEditor();
    };
    const applyFromEditor = async (midi: ArrayBuffer, abc = applied) => {
      const editor = await openEditor();
      await act(async () => { await editor.onApply(abc, null, midi); });
      click(buttonNamed('close editor')!);
    };

    it.each(['close', 'apply'])('consumes a library edit once across %s and panel remount (#770)', async action => {
      draft();
      const opened = vi.fn();
      function LibraryAction({ instance }: { instance: number }) {
        const [request, setRequest] = React.useState<PanelProps['request']>({ id: 1, kind: 'score', abc: another, edit: true });
        return <>
          <button onClick={() => setRequest({ id: 2, kind: 'score', abc: another, edit: true })}>edit again</button>
          <ScoreQueueTestPanel key={instance} request={request} onScoreEditorOpened={id => {
            opened(id);
            setRequest(current => current?.id === id ? null : current);
          }} />
        </>;
      }
      act(() => root.render(<React.StrictMode><LibraryAction instance={1} /></React.StrictMode>));
      await flush();
      expect(lastEditor().abc).toBe(another);
      expect(opened.mock.calls).toEqual([[1]]);
      if (action === 'apply') {
        await act(async () => { await lastEditor().onApply(applied, null, smf(1, 2)); });
      }
      click(buttonNamed('close editor')!);
      await flush();
      expect(buttonNamed('close editor')).toBeUndefined();
      const renders = editorSources.length;
      act(() => root.render(<React.StrictMode><LibraryAction instance={2} /></React.StrictMode>));
      await flush();
      expect(editorSources).toHaveLength(renders);
      expect(notation()).toBe(action === 'apply' ? applied : another);
      expect(draftRecord.current?.abc).toBe(action === 'apply' ? applied : another);
      click(buttonNamed('edit again')!);
      await flush();
      expect(buttonNamed('close editor')).toBeDefined();
      expect(lastEditor().abc).toBe(another);
      expect(opened.mock.calls).toEqual([[1], [2]]);
    });

    it('keeps the active editor and its draft until confirmed close, then opens only the latest request (#770)', async () => {
      draft();
      const opened = vi.fn();
      const requestEdit = (id: number, abc: string) => {
        act(() => root.render(panel({ request: { id, kind: 'score', abc, edit: true }, onScoreEditorOpened: opened })));
      };
      requestEdit(1, opening);
      await flush();
      const dialog = host.querySelector('[aria-label="MIDI editor"]');
      expect(dialog).not.toBeNull();
      const active = lastEditor();
      requestEdit(2, completed);
      await flush();
      requestEdit(3, another);
      await flush();
      expect(host.querySelector('[aria-label="MIDI editor"]')).toBe(dialog);
      expect(lastEditor().abc).toBe(opening);
      expect(notation()).toBe(opening);
      expect(opened.mock.calls).toEqual([[1]]);
      await act(async () => { await active.onApply(applied, null, smf(3)); });
      expect(draftRecord.current?.abc).toBe(applied);
      click(buttonNamed('close editor')!);
      await flush();
      expect(lastEditor().abc).toBe(another);
      expect(opened.mock.calls).toEqual([[1], [3]]);
    });

    it('opens a new library score after changing engines unmounts the active editor (#770)', async () => {
      draft();
      const opened = vi.fn();
      function LibraryAction({ id }: { id: number }) {
        const [engine, select] = React.useState<PanelProps['musicEngine']>('local');
        return <>
          <button onClick={() => select('openrouter')}>switch engine</button>
          <ScoreQueueTestPanel musicEngine={engine} onMusicEngineChange={select}
            request={{ id, kind: 'score', abc: id === 1 ? opening : another, edit: true }}
            onScoreEditorOpened={opened} />
        </>;
      }
      act(() => root.render(<LibraryAction id={1} />));
      await flush();
      expect(lastEditor().abc).toBe(opening);
      click(buttonNamed('switch engine')!);
      await flush();
      expect(buttonNamed('close editor')).toBeUndefined();
      act(() => root.render(<LibraryAction id={2} />));
      await flush();
      expect(buttonNamed('close editor')).toBeDefined();
      expect(lastEditor().abc).toBe(another);
      expect(opened.mock.calls).toEqual([[1], [2]]);
    });

    it('ignores a late library base after a manual opening and close (#770)', async () => {
      draft();
      act(() => root.render(panel({})));
      await flush();
      const opened = vi.fn();
      let release!: () => void;
      const delayed = new Promise<void>(resolve => { release = resolve; });
      const original = ScoreDraftSession.prototype.base;
      const read = vi.spyOn(ScoreDraftSession.prototype, 'base').mockImplementationOnce(async function (this: ScoreDraftSession) {
        const base = await original.call(this);
        await delayed;
        return base;
      });
      try {
        act(() => root.render(panel({ request: { id: 1, kind: 'score', abc: another, edit: true }, onScoreEditorOpened: opened })));
        await flush();
        expect(read).toHaveBeenCalledTimes(1);
        expect(opened).not.toHaveBeenCalled();
        expect((await openEditor()).abc).toBe(another);
        expect(opened.mock.calls).toEqual([[1]]);
        click(buttonNamed('close editor')!);
        release();
        await flush();
        expect(buttonNamed('close editor')).toBeUndefined();
        expect(opened.mock.calls).toEqual([[1]]);
      } finally {
        read.mockRestore();
      }
    });

    it('keeps a locally applied MIDI and both exact seeds across genre and lyric edits', async () => {
      draft({ lyrics: 'Original words' });
      act(() => root.render(panel({})));
      await flush();
      const marked = opening + '\n%yue2-words 0123456789abcdef';
      await applyFromEditor(smf(9, 7), marked);
      act(() => { bridgeCommands.get('create_set')!({ fields: { seed: 0, lm_seed: 123, randomize_seed: false } }); });
      type(field('textarea[aria-label="styleCardTitle"]')!, 'jazz');
      type(field('textarea[aria-label="lyrics"]')!, 'Rewritten words');
      await flush();
      click(buttonNamed('create')!);
      expect(sent.at(-1)).toMatchObject({ style: 'jazz', lyrics: 'Rewritten words', abc: marked + ' keep', seed: 0, lm_seed: 123 });
      expect(bytesOf(draftRecord.current?.midi)).toEqual([9, 7]);
    });

    it('keeps the complete MIDI beside the ABC across Apply and reopening, and sends only the ABC to the engine', async () => {
      draft();
      act(() => root.render(panel({})));
      await flush();
      expect(draftRecord.current).toMatchObject({ abc: opening, midi: null });
      expect((await openEditor()).midi).toBeNull();
      click(buttonNamed('close editor')!);

      await applyFromEditor(smf(1, 2, 3, 4));
      expect(notation()).toBe(applied);
      expect(draftRecord.current).toMatchObject({ abc: applied });
      expect(bytesOf(draftRecord.current!.midi)).toEqual([1, 2, 3, 4]);
      expect(Object.keys(JSON.parse(localStorage.getItem('studio.createDraft')!)).filter(key => /midi/i.test(key))).toEqual([]);

      expect(bytesOf((await openEditor()).midi)).toEqual([1, 2, 3, 4]);
      click(buttonNamed('close editor')!);
      click(buttonNamed('create')!);
      expect(sent[0].abc).toBe(applied);
      expect(Object.keys(sent[0]).filter(key => /midi/i.test(key))).toEqual([]);
      expect(JSON.stringify(sent[0])).not.toContain('AQIDBA');
    });

    it('replaces the MIDI tempo even for identical ABC, restores it on undo, and drops it on a text edit (#667)', async () => {
      draft();
      act(() => root.render(panel({})));
      await flush();
      const importSong = async (name: string) => {
        openScoreSource('midi');
        await uploadScore(new File([another], name));
        click(buttonNamed('Apply fixture MIDI')!);
        await flush();
      };
      await importSong('precise.mid');
      const first = draftRecord.current!;
      expect(bytesOf((await openEditor()).midi)).toEqual([0xff, 0x51, 3, 7, 0xa1, 0xff]);
      click(buttonNamed('close editor')!);
      await importSong('ordinary.mid');
      expect(draftRecord.current).toMatchObject({ abc: first.abc, midi: null });
      expect(draftRecord.current!.draftId).not.toBe(first.draftId);
      click(buttonNamed('scoreUndo')!);
      await flush();
      expect(bytesOf(draftRecord.current!.midi)).toEqual(bytesOf(first.midi));
      type(abcField()!, another.replace('K:D', 'Q:1/4=144\nK:D'));
      await flush();
      const next = await openEditor();
      expect(next.abc).toContain('Q:1/4=144');
      expect(next.midi).toBeNull();
    });

    it('follows the record after a restart: its ABC and complete MIDI, not the older localStorage copy', async () => {
      draft();
      draftRecord.current = { draftId: 'd9', revision: 'r9', abc: applied, midi: smf(5, 6) };
      act(() => root.render(panel({})));
      await flush();
      expect(notation()).toBe(applied);
      expect(bytesOf((await openEditor()).midi)).toEqual([5, 6]);
      expect(draftRecord.current!.revision).toBe('r9');
    });

    it('returns the earlier ABC with its MIDI when a replacement is undone, under a new revision', async () => {
      draft();
      composeScore.mockResolvedValueOnce(`${applied}ABCD|`);
      act(() => root.render(panel({})));
      await flush();
      await applyFromEditor(smf(9, 9));
      const kept = draftRecord.current!;
      click(buttonNamed('composeContinue')!);
      await flush();
      expect(draftRecord.current).toMatchObject({ abc: `${applied}ABCD|`, midi: null });
      expect(draftRecord.current!.draftId).not.toBe(kept.draftId);
      click(buttonNamed('scoreUndo')!);
      await flush();
      expect(draftRecord.current).toMatchObject({ draftId: kept.draftId, abc: applied });
      expect(bytesOf(draftRecord.current!.midi)).toEqual([9, 9]);
      expect(draftRecord.current!.revision).not.toBe(kept.revision);
      expect(bytesOf((await openEditor()).midi)).toEqual([9, 9]);
    });

    it('refuses an Apply from an editor opened before the score was replaced, and writes nothing', async () => {
      draft();
      composeScore.mockResolvedValueOnce(`${applied}ABCD|`);
      act(() => root.render(panel({})));
      await flush();
      const editor = await openEditor();
      click(buttonNamed('composeContinue')!);
      await flush();
      const record = draftRecord.current!;
      await expect(editor.onApply(applied, null, smf(1))).rejects.toBeInstanceOf(DraftConflict);
      expect(draftRecord.current).toBe(record);
      expect(notation()).toBe(`${applied}ABCD|`);
    });

    it('names a refused write and keeps the ABC the form had', async () => {
      draft();
      act(() => root.render(panel({})));
      await flush();
      const editor = await openEditor();
      draftRecord.refuse = new DraftStoreError('write the score draft: QuotaExceededError');
      await expect(editor.onApply(applied, null, smf(1))).rejects.toBe(draftRecord.refuse);
      expect(notation()).toBe(opening);
      expect(draftRecord.current).toMatchObject({ abc: opening, midi: null });
    });

    it('says the draft could not be read, still opens the editor on the ABC and refuses to apply', async () => {
      draft();
      const unreadable = new DraftStoreError('open the score draft: IndexedDB is not available in this window.');
      draftRecord.unreadable = unreadable;
      act(() => root.render(panel({})));
      await flush();
      expect(host.textContent).toContain('midiEdDraftStoreFailed');
      const editor = await openEditor();
      expect(editor.midi).toBeNull();
      expect(editor.abc).toBe(opening);
      await expect(editor.onApply(applied, null, smf(1))).rejects.toBe(unreadable);
      expect(notation()).toBe(opening);
    });

    it('lets the other window win and offers to reload the score', async () => {
      draft();
      act(() => root.render(panel({})));
      await flush();
      draftRecord.current = { draftId: 'other', revision: 'other-rev', abc: applied, midi: smf(3) };
      type(abcField()!, `${opening}x`);
      await flush();
      expect(host.textContent).toContain('midiEdDraftConflict');
      expect(draftRecord.current).toMatchObject({ revision: 'other-rev', abc: applied });
      click(buttonNamed('midiEdDraftReload')!);
      await flush();
      expect(notation()).toBe(applied);
      expect(host.textContent).not.toContain('midiEdDraftConflict');
      expect(bytesOf((await openEditor()).midi)).toEqual([3]);
    });
  });

  it('starts queued composition exactly once when the song finishes with Create hidden', async () => {
    draft();
    composePlans.mockResolvedValueOnce([{ abc: completed }]);
    act(() => root.render(panel({ queueBusy: true })));
    await flush();
    click(buttonNamed('composeScoreAgain')!);
    expect(host.textContent).toContain('scoreComposeWaiting');
    expect(composePlans).not.toHaveBeenCalled();
    type(field('textarea[aria-label="styleCardTitle"]')!, 'acoustic folk');
    act(() => root.render(panel({ queueBusy: true, visible: false })));
    await flush();
    expect(composePlans).not.toHaveBeenCalled();
    act(() => root.render(panel({ queueBusy: false, visible: false })));
    await flush();
    expect(composePlans).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ style: 'acoustic folk' }), expect.any(AbortSignal));
    act(() => root.render(panel({ queueBusy: false })));
    await flush();
    expect(notation()).toBe(completed);
    expect(composePlans).toHaveBeenCalledTimes(1);
  });

  it('does not start a cancelled queued composition when the song finishes', async () => {
    draft();
    act(() => root.render(panel({ queueBusy: true })));
    await flush();
    click(buttonNamed('composeContinue')!);
    click(buttonNamed('scoreDontWait')!);
    act(() => root.render(panel({ queueBusy: false, visible: false })));
    await flush();
    expect(composeScore).not.toHaveBeenCalled();
  });

  it.each(['styleCardTitle', 'lyrics'])('keeps an edited melody and the resolved seeds after changing %s', async label => {
    const marked = opening.replace('K:C', '%yue2-words 0123456789abcdef\nK:C');
    const song = { title: 'Take', style: 'folk', lyrics: 'Words', ditModel: 'yue2-cpp',
      generationParams: { abc: marked, seed: 0, lm_seed: 4294967295 } } as Song;
    act(() => root.render(panel({ initialData: { song, timestamp: 1 } })));
    await flush();
    type(field(`textarea[aria-label="${label}"]`)!, 'New words');
    click(buttonNamed('create')!);
    expect(sent.at(-1)).toMatchObject({
      abc: marked.replace('0123456789abcdef', '0123456789abcdef keep'), seed: 0, lm_seed: 4294967295,
    });
  });

  it('does not auto-approve a foreign score after changing genre or words', async () => {
    draft({ lyrics: 'Own lyrics' });
    act(() => root.render(panel({})));
    await flush();
    const marked = another + '\n%yue2-words 0123456789abcdef';
    act(() => { bridgeCommands.get('score_open_abc')!({ abc: marked }); });
    type(field('textarea[aria-label="styleCardTitle"]')!, 'jazz');
    type(field('textarea[aria-label="lyrics"]')!, 'Other lyrics');
    expect(bridgeCommands.get('create_get')!({})).toMatchObject({ request: { abc: marked } });
  });

  it('respects an explicit Keep opt-out and a change of notation mode on reuse', async () => {
    const marked = opening + '\n%yue2-words 0123456789abcdef';
    const song = { title: 'Take', style: 'folk', lyrics: 'Words', ditModel: 'yue2-cpp',
      generationParams: { abc: marked, seed: 7, lm_seed: 42, cot: 'full' } } as Song;
    act(() => root.render(panel({ initialData: { song, timestamp: 1 } })));
    await flush();
    act(() => { bridgeCommands.get('create_set')!({ fields: { cot: 'melody' } }); });
    expect(notation()).toBe(marked);
    act(() => { bridgeCommands.get('create_set')!({ fields: { cot: 'full', lyrics: 'New words' } }); });
    expect(notation()).toBe(marked + ' keep');
    const label = [...host.querySelectorAll('label')].find(node => node.textContent === 'Keep the edited score for new words');
    act(() => label!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    type(field('textarea[aria-label="styleCardTitle"]')!, 'jazz');
    expect(bridgeCommands.get('create_get')!({})).toMatchObject({ request: { abc: marked, seed: 7, lm_seed: 42 } });
  });

  it('sets and removes the keep flag on an edited score without changing its notes', async () => {
    const marked = opening.replace('K:C', '%yue2-words 0123456789abcdef\nK:C');
    const kept = marked.replace('0123456789abcdef', '0123456789abcdef keep');
    draft({ abc: marked, lyrics: 'New words' });
    act(() => root.render(panel({})));
    await flush();
    const label = [...host.querySelectorAll('label')].find(node => node.textContent === 'Keep the edited score for new words');
    const checkbox = label?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox?.checked).toBe(false);
    act(() => checkbox!.click());
    expect(checkbox?.checked).toBe(true);
    expect(notation()).toBe(kept);
    click(buttonNamed('create')!);
    expect(sent.at(-1)?.abc).toBe(kept);
    act(() => checkbox!.click());
    expect(notation()).toBe(marked);
  });

  it('adds variants without replacing the score and keeps an edited variant when switching', async () => {
    draft();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url === '/v1/local-models/music'
      ? { catalog: { max_batch: 2 } } : {})));
    composePlans.mockResolvedValueOnce([{ abc: completed }, { abc: another }]);
    act(() => root.render(panel({})));
    await flush();
    click(host.querySelector('button[aria-label="scoreVariantCountLabel: +1"]')!);
    click(buttonNamed('composeScoreAgain')!);
    await flush();
    expect(composePlans).toHaveBeenCalledWith(expect.objectContaining({ count: 2 }), expect.any(AbortSignal));
    expect(host.textContent).not.toContain('scoreReplaced');
    const first = buttonNamed('Variant 1')!;
    const second = buttonNamed('Variant 2')!;
    expect(first.getAttribute('aria-pressed')).toBe('false');
    expect(second.getAttribute('aria-pressed')).toBe('true');
    expect(buttonNamed('Variant 3')).toBeDefined();
    expect(notation()).toBe(completed);
    const details = abcField()!.closest('details')!;
    details.open = true;
    const edited = `${completed}\n% Changed`;
    type(abcField()!, edited);
    expect(second.textContent).toContain('scoreVariantEdited');
    click(first);
    expect(notation()).toBe(opening);
    click(second);
    expect(notation()).toBe(edited);
    expect(second.textContent).toContain('scoreVariantEdited');
    expect(JSON.parse(localStorage.getItem('studio.createDraft')!)).not.toHaveProperty('plans');
  });

  it.each([
    [true, 'X:1\nK:C\nGABC|', 'X:1\nK:C\nGABC|'],
    [true, 'X:1\nK:C\nC2DEF|', opening],
    [true, 'X:1\nK:D\nGABC|', opening],
    [true, 'X:1\nK:C\nGABC|\nw: new', opening],
    [false, 'X:1\nK:C\nC2DEF|', 'X:1\nK:C\nC2DEF|'],
  ] as const)('applies a score revision only within its selected scope (%s, %s)', async (locked, candidate, expected) => {
    assistantAvailable = true;
    act(() => root.render(panel({ request: { id: 1, kind: 'score', abc: opening, lyrics: 'one line' } })));
    await flush();
    const toggle = host.querySelector<HTMLInputElement>('input[aria-label="scorePitchOnly"]')!;
    expect(toggle.checked).toBe(false);
    if (locked) click(toggle);
    type(field('[aria-label="scoreEditPlaceholder"]')!, 'Raise notes');
    const reply = { draft: { abc: candidate, lyrics: 'other words' } };
    vi.mocked(fetch).mockImplementation(async url => url === '/v1/assistant/write/stream'
      ? new Response('data: ' + JSON.stringify(reply) + '\n\n') : Response.json({}));
    click(buttonNamed('scoreEditApply')!);
    await flush();
    expect(notation()).toBe(expected);
    if (locked) expect(field('textarea[aria-label="lyrics"]')!.value).toBe('one line');
  });

  it('locks editing for a kept composition and undo restores the lock', async () => {
    assistantAvailable = true;
    const song = { title: 'Kept composition', ditModel: 'yue2-cpp', style: 'folk', lyrics: '', generationParams: {
      abc: opening, semantic_tokens: '20,33',
    } } as Song;
    act(() => root.render(panel({ initialData: { song, timestamp: 1 } })));
    await flush();
    expect(host.textContent).toContain('scoreCompositionKept');
    for (const label of ['composeScoreAgain', 'composeContinue', 'scoreEdit']) expect(buttonNamed(label)?.disabled).toBe(true);
    expect(abcField()?.disabled).toBe(true);
    expect(field('[aria-label="scoreEditPlaceholder"]')?.disabled).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="scoreMore"]')?.disabled).toBe(true);
    expect(buttonNamed('scoreListen')?.disabled).toBe(false);
    expect(buttonNamed('scoreDownload')?.disabled).toBe(false);
    expect(buttonNamed('cotOff')?.disabled).toBe(false);
    expect(buttonNamed('cotFull')?.disabled).toBe(true);
    expect(buttonNamed('cotMelody')?.disabled).toBe(true);
    click(buttonNamed('scoreChangeMelody')!);
    expect(buttonNamed('cotFull')?.disabled).toBe(false);
    expect(buttonNamed('composeContinue')?.disabled).toBe(false);
    expect(abcField()?.disabled).toBe(false);
    expect(bridgeCommands.get('create_get')!({})).toMatchObject({ request: { abc: opening } });
    expect((bridgeCommands.get('create_get')!({}) as { request: YueRequest }).request.semantic_tokens).toBeUndefined();
    click(buttonNamed('scoreUndo')!);
    expect(buttonNamed('scoreEdit')?.disabled).toBe(true);
    expect(bridgeCommands.get('create_get')!({})).toMatchObject({ request: { semantic_tokens: '20,33' } });
  });

  it('lets an agent open an .abc over the score, return it, and refuses a score that is not one', async () => {
    draft();
    act(() => root.render(panel({})));
    await flush();
    const command = (name: string, args: Record<string, unknown> = {}) => bridgeCommands.get(name)!(args);
    const score = () => (command('create_get') as { score: Record<string, unknown> }).score;
    expect(() => command('score_undo')).toThrow('no replaced score');
    expect(() => command('score_open_abc', { abc: 'CDEF|' })).toThrow('K:');
    expect(notation()).toBe(opening);
    expect(score()).toMatchObject({ can_undo: false, composition_kept: false });

    act(() => { command('score_open_abc', { abc: `${another}\n` }); });
    expect(notation()).toBe(another);
    expect(host.textContent).toContain('scoreReplaced');
    expect(score()).toMatchObject({ can_undo: true });
    act(() => { command('score_undo'); });
    expect(notation()).toBe(opening);
    expect(score()).toMatchObject({ can_undo: false });
    expect(host.textContent).not.toContain('scoreReplaced');
  });

  it('lets an agent release a kept composition and put it back with score_undo', async () => {
    const song = { title: 'Kept composition', ditModel: 'yue2-cpp', style: 'folk', lyrics: '', generationParams: {
      abc: opening, semantic_tokens: '20,33',
    } } as Song;
    act(() => root.render(panel({ initialData: { song, timestamp: 1 } })));
    await flush();
    const command = (name: string, args: Record<string, unknown> = {}) => bridgeCommands.get(name)!(args);
    const score = () => (command('create_get') as { score: Record<string, unknown> }).score;
    expect(score()).toMatchObject({ composition_kept: true });
    expect(() => command('score_open_abc', { abc: another })).toThrow('score_composition_release');
    expect(() => command('score_compose_another', { count: 1 })).toThrow('score_composition_release');
    act(() => { command('score_composition_release'); });
    expect(score()).toMatchObject({ composition_kept: false, can_undo: true });
    expect(() => command('score_composition_release')).toThrow('not a kept composition');
    act(() => { command('score_undo'); });
    expect(score()).toMatchObject({ composition_kept: true, can_undo: false });
  });

  it('lets an agent compose another with its own count, beside the score already there', async () => {
    draft();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url === '/v1/local-models/music'
      ? { catalog: { max_batch: 2 } } : {})));
    composePlans.mockResolvedValueOnce([{ abc: completed }, { abc: another }]);
    act(() => root.render(panel({})));
    await flush();
    const command = (name: string, args: Record<string, unknown> = {}) => bridgeCommands.get(name)!(args);
    expect(() => command('score_compose_another', { count: 3 })).toThrow('from 1 to 2');
    expect(() => command('score_compose_another', { count: 1.5 })).toThrow('from 1 to 2');
    expect(composePlans).not.toHaveBeenCalled();
    act(() => { command('score_compose_another', { count: 2 }); });
    await flush();
    expect(composePlans).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ count: 2 }), expect.any(AbortSignal));
    expect((command('create_get') as { score: Record<string, unknown> }).score).toMatchObject({ variants: 3, selected_variant: 1, busy: false });
    expect(host.textContent).not.toContain('scoreReplaced');
  });

  it('returns the earlier score after a recording is read over it for a cover', async () => {
    draft();
    transcribe.mockResolvedValueOnce(another);
    act(() => root.render(panel({ request: { id: 1, kind: 'transcribe', song: { id: 'a', title: 'A', lyrics: '' } as Song, melodyOnly: true } })));
    await flush();
    expect(notation()).toBe(another);
    expect(host.textContent).toContain('scoreReplaced');
    click(buttonNamed('scoreUndo')!);
    expect(notation()).toBe(opening);
    expect(host.textContent).not.toContain('scoreReplaced');
  });

  it.each([{ abc_continue: true }, { continueScore: '1' }])('reads a legacy opening without persisting or submitting the flag (%j)', async legacy => {
    draft(legacy);
    act(() => root.render(panel({})));
    await flush();
    expect(host.textContent).toContain('scoreOpening');
    expect(host.querySelector('[aria-label="continueScore"]')).toBeNull();
    expect((bridgeCommands.get('create_get')!({}) as { request: YueRequest }).request.abc_continue).toBeUndefined();
    const saved = JSON.parse(localStorage.getItem('studio.createDraft')!);
    expect(saved).not.toHaveProperty('continueScore');
    expect(saved).not.toHaveProperty('abc_continue');
  });

  it('uses the replayed opening and runs the MCP continue action once with the new form fields', async () => {
    const song = { title: 'Opening', ditModel: 'yue2-cpp', style: 'folk', lyrics: '', generationParams: {
      abc: opening, abc_continue: true,
    } } as Song;
    composeScore.mockResolvedValueOnce(completed);
    act(() => root.render(panel({ initialData: { song, timestamp: 1 } })));
    await flush();
    expect(host.textContent).toContain('scoreOpening');
    const set = bridgeCommands.get('create_set')!;
    act(() => { set({ fields: { continue_score: false } }); });
    expect(composeScore).not.toHaveBeenCalled();
    act(() => { set({ fields: { continue_score: true, abc: another } }); });
    await flush();
    expect(composeScore).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ opening: another }), expect.any(AbortSignal));
    expect(notation()).toBe(completed);
    expect(host.textContent).not.toContain('scoreOpening');
    expect(host.textContent).toContain('scoreReplaced');
  });

  it('keeps the disabled assistant in view and opens its settings', async () => {
    draft();
    act(() => root.render(panel({})));
    await flush();
    expect(field('[aria-label="scoreEditPlaceholder"]')?.disabled).toBe(true);
    expect(host.textContent).toContain('assistantNeedsModel');
    const receive = vi.fn();
    window.addEventListener('yue:open-settings', receive, { once: true });
    click(buttonNamed('setUpAssistant')!);
    expect(receive).toHaveBeenCalledWith(expect.objectContaining({ detail: 'models:assistant' }));
  });
});

it.each(['midi', 'score'] as const)('opens the YuE2 %s editor when the library action arrives in OpenRouter', async kind => {
  const song = { id: 'piece', title: 'Piece', lyrics: '' } as Song;
  const abc = 'X:1\nK:C\nC D E F|';
  const midiUrl = '/v1/library/songs/piece/midi/file';
  const fetcher = vi.fn(async (url: string) => url === midiUrl
    ? new Response(new Uint8Array([77, 84, 104, 100]), { headers: { ETag: '"revision"' } })
    : Response.json({}));
  vi.stubGlobal('fetch', fetcher);
  const request: NonNullable<React.ComponentProps<typeof CreatePanel>['request']> =
    kind === 'midi' ? { id: 1, kind, song } : { id: 1, kind, abc, edit: true };
  function LibraryAction({ open }: { open: boolean }) {
    const [engine, select] = React.useState<React.ComponentProps<typeof CreatePanel>['musicEngine']>('openrouter');
    return panel({ musicEngine: engine, onMusicEngineChange: select, request: open ? request : undefined });
  }
  act(() => root.render(<LibraryAction open={false} />));
  await flush();
  act(() => root.render(<LibraryAction open />));
  await flush();
  expect(host.querySelector(kind === 'midi' ? '[aria-label="MIDI import"]' : '[aria-label="MIDI editor"]')?.textContent)
    .toBe(kind === 'midi' ? 'Piece.mid' : abc);
  expect(fetcher.mock.calls.filter(([url]) => url === midiUrl)).toHaveLength(Number(kind === 'midi'));
});

it('keeps settings by native engine and profile and submits the selected pair', async () => {
  const score = 'X:1\nK:C\nC D E F|';
  localStorage.setItem('studio.createDraft', JSON.stringify({ style: 'folk', lyrics: 'shared words', abc: score }));
  const profiles = [
    { id: 'balanced', label: 'Balanced', total_bytes: 10, ready: true, missing: [] },
    { id: 'quality', label: 'Quality', total_bytes: 15, ready: true, missing: [] },
    { id: 'missing', label: 'Missing weights', total_bytes: 20, ready: false, missing: ['model.gguf'] },
  ];
  let aceInstalled = false;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const engine = url.match(/^\/v1\/music\/native\/([^/]+)\/profiles$/)?.[1];
    return Response.json(engine ? {
      engine, engine_installed: engine === 'minimaxmusic-cpp' || aceInstalled, profiles,
    } : {});
  }));
  const setup = async (engine: NonNullable<React.ComponentProps<typeof CreatePanel>['musicEngine']>) => {
    act(() => root.render(panel({ musicEngine: engine })));
    await flush();
  };
  const select = (name: string) => chooseSet(name);
  const number = (label: string) =>
    [...host.querySelectorAll('label')].find(node => node.textContent?.trim() === label)!.querySelector('input')!;
  const create = () => buttonNamed('create') as HTMLButtonElement;
  await setup('minimaxmusic-cpp');
  select('missing');
  expect(createHeld()).toBe(true);
  expect(host.textContent).not.toContain('model.gguf');
  select('balanced');
  type(number('Duration (seconds)'), '36');
  type(number('Language model seed'), '4');
  expect(host.textContent).toContain('The draft keeps your ABC score.');
  click(create());
  expect(sent.at(-1)).toEqual({
    music_source: { kind: 'native', engine: 'minimaxmusic-cpp', model: 'balanced' },
    style: 'folk', lyrics: 'shared words', duration_seconds: 36, lm_seed: 4, output_format: 'flac',
  });
  select('quality');
  expect(number('Duration (seconds)').value).toBe('');
  type(number('Duration (seconds)'), '48');
  await setup('acestep-cpp');
  select('balanced');
  expect(host.textContent).toContain('Download ACE-Step');
  expect(createHeld()).toBe(true);
  aceInstalled = true;
  act(() => { window.dispatchEvent(new Event('focus')); });
  await flush();
  expect(number('Duration (seconds)').value).toBe('');
  type(number('CFG'), '2.5');
  type(number('Steps'), '8');
  click(create());
  expect(sent.at(-1)).toEqual({
    music_source: { kind: 'native', engine: 'acestep-cpp', model: 'balanced' },
    style: 'folk', lyrics: 'shared words', steps: 8,
    ace: { guidance_scale: 2.5, think: true, shift: 3, solver: 'heun', scheduler: 'linear_quadratic' },
  });

  act(() => root.unmount());
  root = createRoot(host);
  await setup('minimaxmusic-cpp');
  expect(number('Duration (seconds)').value).toBe('48');
  select('balanced');
  expect(number('Duration (seconds)').value).toBe('36');
  expect(number('Language model seed').value).toBe('4');
  await setup('local');
  expect(field('textarea[aria-label="scoreCardTitle"]')!.value).toBe(score);

  act(() => root.render(panel({ musicEngine: 'minimaxmusic-cpp', activeJobCount: 2 })));
  await flush();
  expect(create().textContent).toContain('2');
  click(host.querySelector('button[aria-label="resetCreateForm"]')!);
  expect(create().textContent).toContain('2');
  expect(number('Duration (seconds)').value).toBe('');
  expect(number('Language model seed').value).toBe('');
  expect(chosenSet()).toBe('balanced');
  expect(field('textarea[aria-label="lyrics"]')!.value).toBe('');
  expect(sent).toHaveLength(2);

  select('quality');
  expect(number('Duration (seconds)').value).toBe('48');
  await setup('acestep-cpp');
  expect(number('Steps').value).toBe('8');
  await setup('local');
  expect(field('textarea[aria-label="scoreCardTitle"]')).toBeNull();
});

it('offers the ACE runtime update while the installed fallback remains usable', async () => {
  const install = vi.fn();
  let updateRequired = true;
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (String(url).endsWith('/acestep-cpp/profiles')) return Response.json({
      engine: 'acestep-cpp', engine_installed: true, adapter_runtime_update: updateRequired,
      profiles: [{ id: 'balanced', label: 'Balanced', ready: true, missing: [], total_bytes: 1 }],
    });
    if (String(url).endsWith('/acestep-cpp/runtime')) {
      if (options?.method === 'POST') {
        install();
        return Response.json({ started: true }, { status: 202 });
      }
      return Response.json({ supported: true, installed: false, bytes: 2 ** 30 });
    }
    return Response.json([]);
  });
  act(() => root.render(panel({ musicEngine: 'acestep-cpp' })));
  await flush();
  chooseSet('balanced');
  type(field('textarea[aria-label="styleCardTitle"]')!, 'acoustic folk');
  expect(createHeld()).toBe(false);
  click(buttonNamed('Update · 1 GB')!);
  expect(install).toHaveBeenCalledOnce();
  expect(createHeld()).toBe(false);
  expect(host.textContent).not.toContain('Refresh models');
});

it('downloads the missing weights of the chosen ACE set from the form', async () => {
  const requests: unknown[] = [];
  let installing = false;
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (String(url).endsWith('/acestep-cpp/profiles/install')) {
      requests.push(JSON.parse(String(options?.body)));
      installing = true;
      return Response.json({ installing: true });
    }
    if (String(url).endsWith('/acestep-cpp/profiles')) return Response.json({
      engine: 'acestep-cpp', engine_installed: true,
      profiles: [{ id: 'minimal', label: 'Minimal', ready: false, missing: ['vae-BF16.gguf'], total_bytes: 2 ** 30,
        installable: true, missing_bytes: 2 ** 30, installing,
        download: installing ? { downloaded_bytes: 2 ** 29, total_bytes: 2 ** 30, done: false } : null }],
    });
    if (String(url).endsWith('/acestep-cpp/runtime')) return Response.json({ supported: true, installed: true });
    return Response.json([]);
  });
  act(() => root.render(panel({ musicEngine: 'acestep-cpp' })));
  await flush();
  chooseSet('minimal');
  await flush();
  expect(host.textContent).not.toContain('vae-BF16.gguf');
  click(buttonNamed('Download ACE-Step — 1.0 GB')!);
  await flush();
  expect(requests).toEqual([{ model: 'minimal' }]);
  expect(host.textContent).toContain('Downloading the model · 0.5 of 1.0 GB');
  expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('50');
});

it('creates native ACE covers and restores a migrated repaint with its source, reference and range', async () => {
  librarySongs = [
    { id: 'origin', title: 'Source track', audioUrl: '/origin.wav' },
    { id: 'voice', title: 'Reference track', audioUrl: '/voice.wav' },
  ] as Song[];
  vi.mocked(fetch).mockImplementation(async url => String(url).endsWith('/acestep-cpp/profiles')
    ? Response.json({ engine: 'acestep-cpp', engine_installed: true, profiles: [{ id: 'balanced', label: 'Balanced', ready: true, missing: [], total_bytes: 1 }] })
    : Response.json([]));
  const select = (label: string, value: string) => pickSong(label, librarySongs.find(song => song.id === value)?.title ?? value);
  const control = (name: string) => field(`input[aria-label="${name}"]`) as HTMLInputElement;
  const create = () => buttonNamed('create') as HTMLButtonElement;
  act(() => root.render(panel({ musicEngine: 'acestep-cpp' })));
  await flush();
  chooseSet('balanced');
  await flush();
  type(field('textarea[aria-label="styleCardTitle"]')!, 'acoustic folk');
  expect(buttonNamed('aceTask_cover')).toBeUndefined();
  select('aceSource', 'origin');
  expect(buttonNamed('aceTask_cover')!.getAttribute('aria-pressed')).toBe('true');
  const strength = host.querySelector<HTMLInputElement>('input[role="spinbutton"][aria-label="aceCoverStrength"]')!;
  expect(strength.value).toBe('1.00');
  type(field('input[type="range"][aria-label="aceCoverStrength"]') as HTMLInputElement, '0.65');
  expect(strength.value).toBe('0.65');
  click(create());
  expect(sent[0]).toMatchObject({
    music_source: { kind: 'native', engine: 'acestep-cpp', model: 'balanced' },
    style: 'acoustic folk',
    ace: { task_type: 'cover', source_song_id: 'origin', audio_cover_strength: 0.65 },
  });

  const imported = {
    ditModel: 'acestep-cpp', lmModel: 'balanced', title: 'Migrated repaint', style: 'indie pop', lyrics: 'new verse',
    generationParams: {
      task_type: 'repaint', source_song_id: 'origin', reference_song_id: 'voice', repainting_start: 2, repainting_end: 4,
      guidance_scale: 3, seed: 22, music_source: { kind: 'native', engine: 'acestep-cpp', model: 'balanced' },
    },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'acestep-cpp', initialData: { song: imported, timestamp: 1 } })));
  await flush();
  expect(buttonNamed('aceTask_repaint')!.getAttribute('aria-pressed')).toBe('true');
  expect(host.querySelector<HTMLInputElement>('input[role="combobox"][aria-label="aceReference"]')!.value).toBe('Reference track');
  expect(control('aceRepaintStart').value).toBe('2');
  expect(control('aceRepaintEnd').value).toBe('4');
  expect(field('input[aria-label="aceCoverStrength"]')).toBeNull();
  type(control('aceRepaintEnd'), '1');
  expect(createHeld()).toBe(true);
  type(control('aceRepaintEnd'), '4');
  click(create());
  expect(sent[1]).toMatchObject({ seed: 22, ace: {
    task_type: 'repaint', repainting_start: 2, repainting_end: 4, source_song_id: 'origin',
    reference_song_id: 'voice', guidance_scale: 3,
  } });
});

it('prepares the restored native profile when reusing a saved song', async () => {
  const prepares: unknown[] = [];
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (String(url) === '/v1/music/pair' && init?.method === 'POST') {
      const { music_source } = JSON.parse(String(init.body));
      prepares.push(music_source);
      return Response.json({ revision: prepares.length, requested: music_source, stage: 'ready' });
    }
    if (String(url).endsWith('/acestep-cpp/profiles')) return Response.json({
      engine: 'acestep-cpp', engine_installed: true,
      profiles: [{ id: 'balanced', label: 'Balanced', ready: true, missing: [], total_bytes: 1 }],
    });
    return Response.json({});
  });
  const song = {
    title: 'Old ACE take', style: 'acoustic folk', lyrics: '[Instrumental]',
    ditModel: 'acestep-cpp', lmModel: 'balanced', generationParams: { duration: 12, seed: 314 },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'acestep-cpp', onMusicEngineChange: vi.fn(), initialData: { song, timestamp: 1 } })));
  await flush();
  expect(prepares).toEqual([{ kind: 'native', engine: 'acestep-cpp', model: 'balanced' }]);
});

it('keeps compatible native ACE LoRA separate and restores its saved scale', async () => {
  const xl = { id: 'ace-xl', name: 'ACE XL Synthwave', engine: 'acestep-cpp', kind: 'style',
    trigger: 'xl-exact', slots: ['dit'], scales: { dit: 0.6 }, model: 'xl', origin: { type: 'imported' } };
  vi.mocked(fetch).mockImplementation(async url => {
    const engine = String(url).match(/\/v1\/music\/native\/([^/]+)\/profiles$/)?.[1];
    if (!engine) return Response.json([]);
    const profile = { id: 'balanced', label: 'Balanced', ready: true, missing: [], total_bytes: 1 };
    return Response.json({ engine, engine_installed: true, profiles: [
      { ...profile, native_adapters: engine === 'acestep-cpp' ? [xl] : [] },
      { ...profile, id: 'minimal', label: 'Minimal', native_adapters: [] },
    ] });
  });
  const show = async (engine: 'acestep-cpp' | 'minimaxmusic-cpp', initialData?: { song: Song; timestamp: number }) => {
    act(() => root.render(panel({ musicEngine: engine, initialData })));
    await flush();
  };
  const select = (profile: string) => chooseSet(profile);
  const create = () => buttonNamed('create') as HTMLButtonElement;
  await show('acestep-cpp');
  select('balanced');
  await flush();
  type(field('textarea[aria-label="styleCardTitle"]')!, 'bright folk');
  click(buttonNamed('adaptersCardTitle')!);
  click(buttonNamed('adaptersAdd')!);
  click(buttonNamed('ACE XL Synthwave')!);
  click(create());
  expect(sent[0]).toMatchObject({ style: 'xl-exact, bright folk', ace: { adapters: [{ name: 'ace-xl', scale: 0.6 }] } });
  select('minimal');
  expect(createHeld()).toBe(true);
  await show('minimaxmusic-cpp');
  select('balanced');
  await flush();
  click(create());
  expect(sent[1]?.ace).toBeUndefined();
  expect(sent[1]?.style).toBe('bright folk');
  await show('acestep-cpp');
  select('balanced');
  await flush();
  expect(field('input[aria-label="ACE XL Synthwave"]')).toBeTruthy();

  const saved = { ditModel: 'acestep-cpp', lmModel: 'balanced', title: 'Saved take',
    style: 'bright folk', lyrics: '[Verso]\n¿Dónde está el niño? (Aquí)\n¡Mi corazón!', durationSeconds: 38.8,
    generationParams: { adapters: [{ name: 'ace-xl', scale: 0.35 }], seed: 0, duration_seconds: 40, steps: 22, vocal_language: 'es' } } as Song;
  await show('acestep-cpp', { song: saved, timestamp: 1 });
  click(create());
  click(create());
  for (const request of sent.slice(2)) {
    expect(request).toMatchObject({
      lyrics: saved.lyrics, seed: 0, duration_seconds: 40, steps: 22,
      ace: { vocal_language: 'es', adapters: [{ name: 'ace-xl', scale: 0.35 }] },
    });
  }
  expect(sent).toHaveLength(4);
});

it('restores native MiniMax DiT and LM LoRA scales only in the MiniMax request', async () => {
  const tune = { id: 'mm3-lora', name: 'MiniMax tune', engine: 'minimaxmusic-cpp', kind: 'sound',
    slots: ['lm', 'dit'], scales: { lm: 0.2, dit: 0.9 }, origin: { type: 'imported' } };
  vi.mocked(fetch).mockImplementation(async url => {
    const engine = String(url).match(/\/v1\/music\/native\/([^/]+)\/profiles$/)?.[1];
    return engine ? Response.json({ engine, engine_installed: true, profiles: [{
      id: 'balanced', label: 'Balanced', ready: true, missing: [], total_bytes: 1,
      native_adapters: engine === 'minimaxmusic-cpp' ? [tune] : [],
    }] }) : Response.json([]);
  });
  const show = async (engine: 'minimaxmusic-cpp' | 'acestep-cpp', initialData?: { song: Song; timestamp: number }) => {
    act(() => root.render(panel({ musicEngine: engine, initialData })));
    await flush();
    chooseSet('balanced');
    await flush();
  };
  const create = () => buttonNamed('create') as HTMLButtonElement;
  await show('minimaxmusic-cpp');
  type(field('textarea[aria-label="Global metadata"]')!, 'warm piano');
  type(field('textarea[aria-label="lyrics"]')!, 'short verse');
  click(buttonNamed('adaptersCardTitle')!);
  click(buttonNamed('adaptersAdd')!);
  click(buttonNamed('MiniMax tune')!);
  click(create());
  expect(sent[0]?.minimax?.adapters).toEqual([{ name: 'mm3-lora', lm_scale: 0.2, dit_scale: 0.9 }]);
  await show('acestep-cpp');
  click(create());
  expect(sent[1]?.minimax).toBeUndefined();
  await show('minimaxmusic-cpp');
  expect(field('input[aria-label="MiniMax tune"]')).toBeTruthy();

  const saved = { ditModel: 'minimaxmusic-cpp', lmModel: 'balanced', title: 'Migrated MiniMax take',
    style: 'warm piano', lyrics: 'short verse',
    generationParams: { adapters: [{ name: 'mm3-lora', scale: 1, lm_scale: 0.3, dit_scale: 0.75 }, { id: 'mm3-lora', scales: { lm: 0 } }] },
  } as Song;
  await show('minimaxmusic-cpp', { song: saved, timestamp: 1 });
  click(create());
  expect(sent[2]?.minimax?.adapters).toEqual([{ name: 'mm3-lora', lm_scale: 0, dit_scale: 0.75 }]);
  await show('acestep-cpp', { song: saved, timestamp: 1 });
  click(create());
  expect(sent[3]?.minimax).toBeUndefined();
  expect(sent[3]?.ace?.adapters?.some(adapter => adapter.name === 'mm3-lora')).not.toBe(true);
});

it('posts the remembered MiniMax output format and keeps it out of ACE requests', async () => {
  vi.stubGlobal('EventSource', class { close() {} });
  const profiles = ['balanced', 'quality'].map(id => ({ id, label: id, ready: true, missing: [], total_bytes: 1 }));
  const posted: YueRequest[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const engine = url.match(/^\/v1\/music\/native\/([^/]+)\/profiles$/)?.[1];
    if (engine) return Response.json({ engine, engine_installed: true, profiles });
    if (url === '/v1/music/jobs' && init?.method === 'POST') {
      posted.push(JSON.parse(String(init.body)));
      return Response.json({ id: `job-${posted.length}`, status: 'completed', songs: [] });
    }
    return Response.json([]);
  }));
  localStorage.setItem('studio.createDraft', JSON.stringify({ style: 'folk' }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Editor({ engine }: { engine: 'minimaxmusic-cpp' | 'acestep-cpp' }) {
    const { generate } = useGenerations({ enabled: false, notify: () => {}, onFinished: () => {} });
    return panel({ musicEngine: engine, onGenerate: generate });
  }
  const setup = async (engine: 'minimaxmusic-cpp' | 'acestep-cpp') => {
    act(() => root.render(<QueryClientProvider client={client}><Editor engine={engine} /></QueryClientProvider>));
    await flush();
  };
  const format = () => listField('outputFormat') ?? undefined;
  const numeric = (label: string) =>
    [...host.querySelectorAll('label')].find(node => node.textContent?.trim() === label)?.querySelector('input');
  const submit = async () => { click(buttonNamed('create')!); await flush(); };

  await setup('minimaxmusic-cpp');
  chooseSet('balanced');
  expect(format()?.value).toBe('FLAC');
  await submit();
  chooseOption('outputFormat', 'WAV (32-bit float)');
  type(numeric('lmCfgScale')!, '1.2');
  type(numeric('lmTopK')!, '35');
  type(numeric('DiT cfgScale')!, '2.4');
  await submit();
  chooseSet('quality');
  expect(format()?.value).toBe('FLAC');
  chooseOption('outputFormat', 'MP3');
  expect(numeric('lmCfgScale')?.value).toBe('');
  type(numeric('mp3Bitrate')!, '256');
  type(numeric('fadeInLabel')!, '0.25');
  type(numeric('fadeOutLabel')!, '1');
  await submit();
  await setup('acestep-cpp');
  chooseSet('balanced');
  expect(format()).toBeUndefined();
  expect(numeric('lmCfgScale')).toBeUndefined();
  await submit();
  await setup('minimaxmusic-cpp');
  expect(chosenSet()).toBe('quality');
  expect(format()?.value).toBe('MP3');
  chooseSet('balanced');
  expect(format()?.value).toBe('WAV (32-bit float)');
  expect(numeric('lmTopK')?.value).toBe('35');
  await submit();

  expect(posted.map(({ music_source, output_format }) => [music_source, output_format])).toEqual([
    [{ kind: 'native', engine: 'minimaxmusic-cpp', model: 'balanced' }, 'flac'],
    [{ kind: 'native', engine: 'minimaxmusic-cpp', model: 'balanced' }, 'wav32'],
    [{ kind: 'native', engine: 'minimaxmusic-cpp', model: 'quality' }, 'mp3'],
    [{ kind: 'native', engine: 'acestep-cpp', model: 'balanced' }, undefined],
    [{ kind: 'native', engine: 'minimaxmusic-cpp', model: 'balanced' }, 'wav32'],
  ]);
  expect(posted[0].minimax).toBeUndefined();
  expect(posted[1].minimax).toEqual({ lm_cfg: 1.2, lm_top_k: 35, dit_cfg: 2.4 });
  expect(posted[2]).toMatchObject({ mp3_bitrate: 256, fade_in: 0.25, fade_out: 1 });
  expect(posted[3].minimax).toBeUndefined();
  expect(posted[4].minimax).toEqual(posted[1].minimax);
  expect(posted[4].mp3_bitrate).toBeUndefined();
});

it.each([
  { engine: 'acestep-cpp' as const, settings: { duration: 18, inference_steps: 7, guidance_scale: 2.5 }, extra: { ace: { guidance_scale: 2.5 } } },
  { engine: 'minimaxmusic-cpp' as const,
    settings: { duration: 18, steps: 7, lm_seed: 55, lm_cfg: 1.25, lm_top_k: 51, dit_cfg: 2.1, output_format: 'mp3', mp3_bitrate: 192, fade_out: 0.4 },
    extra: { lm_seed: 55, minimax: { lm_cfg: 1.25, lm_top_k: 51, dit_cfg: 2.1 }, output_format: 'mp3', mp3_bitrate: 192, fade_out: 0.4 } },
])('reuses the original profile and settings of a migrated $engine take', async ({ engine, settings, extra }) => {
  const song = { title: 'Old take', style: 'folk', lyrics: 'verse', ditModel: engine, lmModel: 'original', generationParams: { ...settings, seed: 42 } } as Song;
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ engine, engine_installed: true,
    profiles: [{ id: 'original', label: 'Original', ready: true, total_bytes: 1, missing: [] }] })));
  act(() => root.render(panel({ musicEngine: engine, initialData: { song, timestamp: 1 } })));
  await flush();
  expect(chosenSet()).toBe('original');
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ music_source: { kind: 'native', engine, model: 'original' },
    style: 'folk', lyrics: 'verse', duration_seconds: 18, steps: 7, seed: 42, ...extra });
});

it('shows the waiting pair without cancelling the song and keeps the selected YuE2 LoRA through the change', async () => {
  const source = { kind: 'native', engine: 'minimaxmusic-cpp', model: 'quality-q8' };
  const previous = { kind: 'local' };
  let status: Record<string, unknown> = { revision: 0, requested: null, active: previous, stage: 'idle', elapsed_ms: 0 };
  const pairRequests: Record<string, unknown>[] = [];
  const cancel = vi.fn(async (jobId: string) => {
    expect(jobId).toBe('holding-song');
    status = { revision: 1, requested: source, active: source, stage: 'ready', elapsed_ms: 1000, load_on_create: true };
  });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/v1/music/pair') {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        pairRequests.push(body);
        status = body.music_source.kind === 'local'
          ? { revision: 2, requested: previous, active: previous, stage: 'ready', elapsed_ms: 500 }
          : { revision: 1, requested: source, active: previous, stage: 'waiting_for_generation', elapsed_ms: 1200, waiting_job_id: 'holding-song' };
      }
      return Response.json(status);
    }
    if (url === '/v1/music/native/minimaxmusic-cpp/profiles') return Response.json({
      engine: 'minimaxmusic-cpp', engine_installed: true,
      profiles: [{ id: 'quality-q8', label: 'Quality', ready: true, missing: [] }],
    });
    return Response.json({});
  }));
  function Editor() {
    const [engine, setEngine] = React.useState<NonNullable<React.ComponentProps<typeof CreatePanel>['musicEngine']>>('local');
    return panel({ musicEngine: engine, onMusicEngineChange: setEngine, onCancelJob: cancel });
  }
  const choose = (select: HTMLSelectElement, value: string) => act(() => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  act(() => root.render(<Editor />));
  await flush();
  expect(pairRequests).toHaveLength(0);
  act(() => { bridgeCommands.get('create_set')?.({ fields: { style: 'folk', lyrics: 'Light',
    adapters: [{ id: 'my-acoustic-lora', scales: { nar: 0.7 } }] } }); });
  pickModel('MiniMax Music3');
  await flush();
  chooseSet('quality-q8');
  await flush();
  expect(pairRequests).toHaveLength(1);
  expect(pairRequests[0]).toMatchObject({ music_source: source, sequence: expect.any(Number), client_id: expect.any(String) });
  expect(host.textContent).toContain('Waiting for the active song');
  expect(host.textContent).toContain('my-acoustic-lora');
  expect(createHeld()).toBe(true);
  expect(cancel).not.toHaveBeenCalled();
  click(buttonNamed('Cancel the active song')!);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)); });
  expect(cancel).toHaveBeenCalledOnce();
  expect(host.textContent).not.toContain('Waiting for the active song');
  expect(createHeld()).toBe(false);
  click(buttonNamed('create')!);
  expect(sent[0]).toMatchObject({ music_source: source, style: 'folk' });
  expect(sent[0]).not.toHaveProperty('adapters');
  pickModel('YuE2');
  await flush();
  expect(pairRequests[1].client_id).toBe(pairRequests[0].client_id);
  expect(Number(pairRequests[1].sequence)).toBeGreaterThan(Number(pairRequests[0].sequence));
  click(buttonNamed('create')!);
  expect(sent[1]).toMatchObject({ music_source: { kind: 'local' }, adapters: [{ id: 'my-acoustic-lora', scales: { nar: 0.7 } }] });
});

it('shows the engine memory failure and returns to the working pair with the draft intact', async () => {
  const oldPair = { kind: 'local' };
  const failingPair = { kind: 'native', engine: 'minimaxmusic-cpp', model: 'minimal' };
  const cancel = vi.fn(async () => {});
  let status: Record<string, unknown> = { revision: 0, stage: 'idle', active: oldPair, elapsed_ms: 0 };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/v1/music/pair') {
      if (init?.method === 'POST') {
        const { music_source } = JSON.parse(String(init.body));
        status = music_source.kind === 'local'
          ? { revision: 2, stage: 'ready', active: oldPair, requested: oldPair, elapsed_ms: 100 }
          : { revision: 1, stage: 'error', active: oldPair, requested: failingPair, elapsed_ms: 600,
              error: 'MiniMax ran out of GPU memory while loading. See minimax-engine.log' };
      }
      return Response.json(status);
    }
    if (url === '/v1/music/native/minimaxmusic-cpp/profiles') return Response.json({
      engine: 'minimaxmusic-cpp', engine_installed: true,
      profiles: [{ id: 'minimal', label: 'Minimal', ready: true, missing: [] }],
    });
    return Response.json({});
  }));
  function Editor() {
    const [engine, setEngine] = React.useState<NonNullable<React.ComponentProps<typeof CreatePanel>['musicEngine']>>('local');
    return panel({ musicEngine: engine, onMusicEngineChange: setEngine, onCancelJob: cancel });
  }
  act(() => root.render(<Editor />));
  await flush();
  act(() => { bridgeCommands.get('create_set')?.({ fields: { style: 'folk', lyrics: 'Keep this verse' } }); });
  pickModel('MiniMax Music3');
  await flush();
  chooseSet('minimal');
  await flush();
  click(buttonNamed('Details')!);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('ran out of GPU memory');
  expect(host.textContent).not.toContain('Active pair');
  expect(createHeld()).toBe(true);
  expect(cancel).not.toHaveBeenCalled();
  click(buttonNamed('Back to the previous model')!);
  await flush();
  click(buttonNamed('create')!);
  expect(sent[0]).toMatchObject({ music_source: oldPair, style: 'folk', lyrics: 'Keep this verse' });
});

it('submits the same MuLaCover reference after switching engines in either direction', async () => {
  const firstScore = 'X:1\nK:C\nCDEF|';
  const secondScore = 'X:1\nK:D\nDEFG|';
  librarySongs = [
    { id: 'first-recording', title: 'First', audioUrl: '/first.wav', generationParams: { abc: firstScore } },
    { id: 'second-recording', title: 'Second', audioUrl: '/second.wav', generationParams: { abc: secondScore } },
  ] as Song[];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url === '/v1/music/audio-cpp/models' ? {
    engine: 'audio.cpp', engine_installed: true, models: [{ id: 'mulacover', ready: true, missing: [] }],
  } : url === '/v1/music/native/hotstep/profiles' ? {
    engine: 'hotstep', engine_installed: true,
    profiles: [{ id: 'heartmula-mulacover', label: 'MuLaCover', ready: true, missing: [] }],
  } : {})));
  function Editor() {
    const [route, choose] = React.useState<NonNullable<React.ComponentProps<typeof CreatePanel>['musicEngine']>>('local');
    return panel({ musicEngine: route, onMusicEngineChange: choose });
  }
  const select = (label: string) => host.querySelector<HTMLInputElement>(`input[role="combobox"][aria-label="${label}"]`)!;
  const choose = (label: string, value: string) => {
    click(select(label));
    const title = value === 'first-recording' ? 'First' : 'Second';
    click([...document.querySelectorAll('[role="option"]')].find(option => option.textContent?.startsWith(title))!);
  };
  act(() => root.render(<Editor />));
  await flush();
  pickModel('MuLaCover');
  await flush();
  choose('Original song', 'first-recording');
  click(buttonNamed('create')!);
  expect(sent[0]).toMatchObject({ music_source: { kind: 'audio_cpp', model: 'mulacover' }, cover_of: 'first-recording', style: '' });
  expect(sent[0]).not.toHaveProperty('abc');
  chooseEngine('hotstep');
  await flush();
  expect(select('Original song').value).toBe('First');
  for (const style of ['', '   ', ',']) {
    act(() => { bridgeCommands.get('create_set')?.({ fields: { style } }); });
    click(buttonNamed('create')!);
    expect(sent).toHaveLength(1);
    expect(host.textContent).toContain('Describe the cover style, for example rock or jazz.');
    expect(document.activeElement?.getAttribute('data-create-field')).toBe('style');
  }
  act(() => { bridgeCommands.get('create_set')?.({ fields: { style: 'rock' } }); });
  click(buttonNamed('create')!);
  expect(sent[1]).toMatchObject({
    style: 'rock', lyrics: '',
    music_source: { kind: 'native', engine: 'hotstep', model: 'heartmula-mulacover' }, cover_of: 'first-recording', abc: firstScore,
  });
  choose('Original song', 'second-recording');
  chooseEngine('audio.cpp');
  await flush();
  expect(select('Original song').value).toBe('Second');
  expect(host.textContent).toContain('The draft keeps your ABC score.');
  click(buttonNamed('create')!);
  expect(sent[2]).toMatchObject({ music_source: { kind: 'audio_cpp', model: 'mulacover' }, cover_of: 'second-recording' });
  expect(sent[2]).not.toHaveProperty('abc');
  chooseEngine('hotstep');
  await flush();
  click(buttonNamed('create')!);
  expect(sent[3]).toMatchObject({ cover_of: 'second-recording', abc: secondScore });

  const style = 'я'.repeat(2048);
  const lyrics = 'а'.repeat(16383) + '\r\nx';
  act(() => { bridgeCommands.get('create_set')?.({ fields: { style: style + 'x' } }); });
  click(buttonNamed('create')!);
  expect(sent).toHaveLength(4);
  expect(host.textContent).toContain('Shorten the style description to 4096 bytes.');
  act(() => { bridgeCommands.get('create_set')?.({ fields: { style: style + ', ', lyrics: lyrics + 'x' } }); });
  click(buttonNamed('create')!);
  expect(sent).toHaveLength(4);
  expect(host.textContent).toContain('Shorten the lyrics to 32768 bytes.');
  expect(document.activeElement?.getAttribute('data-create-field')).toBe('lyrics');
  act(() => { bridgeCommands.get('create_set')?.({ fields: { lyrics: ' ' + lyrics + ' ' } }); });
  click(buttonNamed('create')!);
  expect(sent[4]).toMatchObject({ style, lyrics: lyrics.replace('\r\n', '\n'), cover_of: 'second-recording', abc: secondScore });
});

it('edits the same style and lyrics drafts full screen, remembers zoom and never submits from the editor', async () => {
  act(() => root.render(panel({ musicEngine: 'local' })));
  await flush();
  const expand = (title: string) => click(host.querySelector(`button[aria-label="Open full screen editor — ${title}"]`)!);
  expand('styleCardTitle');
  const editor = field('dialog textarea')!;
  type(editor, 'slow jazz');
  const wheel = (shiftKey = false) => act(() => {
    // happy-dom's WheelEvent inherits UIEvent, not MouseEvent, so it drops shiftKey.
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: shiftKey ? 50 : -50 });
    Object.defineProperty(event, 'shiftKey', { value: shiftKey });
    editor.dispatchEvent(event);
  });
  wheel();
  expect(editor.style.fontSize).toBe('20px');
  wheel(true);
  expect(editor.style.fontSize).toBe('20px');
  expect(editor.scrollTop).toBe(50);
  const key = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ctrlKey: true, key: 'Enter' });
  act(() => { editor.dispatchEvent(key); });
  expect(key.defaultPrevented).toBe(true);
  expect(sent).toHaveLength(0);
  act(() => { host.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true })); });
  expect(host.querySelector('dialog')).toBeNull();
  expect(field('textarea[aria-label="styleCardTitle"]')?.value).toBe('slow jazz');
  expand('lyrics');
  const lyrics = field('dialog textarea')!;
  expect(lyrics.style.fontSize).toBe('20px');
  type(lyrics, 'One\nTwo');
  click(host.querySelector('dialog [aria-label="Reset text size"]')!);
  expect(lyrics.style.fontSize).toBe('18px');
  click(host.querySelector('dialog [aria-label="close"]')!);
  expect(field('textarea[aria-label="lyrics"]')?.value).toBe('One\nTwo');
});

it('opens the stored MiniMax Music3 engine in German without a blank screen', async () => {
  panelLanguage = 'de';
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url === '/v1/music/native/minimaxmusic-cpp/profiles'
    ? { engine: 'minimaxmusic-cpp', engine_installed: true, profiles: [{ id: 'quality-q8', label: 'Q8', ready: true, missing: [] }] }
    : {})));
  act(() => root.render(panel({ musicEngine: 'minimaxmusic-cpp' })));
  await flush();
  expect(host.textContent).toContain('Strukturierte Beschreibung');
  expect(field('textarea[aria-label="Allgemeine Metadaten"]')).toBeTruthy();
  click(host.querySelector('button[aria-label="Vollbildeditor öffnen — Strukturierte Beschreibung"]')!);
  expect(host.querySelectorAll('dialog textarea')).toHaveLength(3);
  type(field('dialog textarea[aria-label="Gesangsdetails"]')!, 'Duett');
  click(host.querySelector('dialog [aria-label="close"]')!);
  expect(field('textarea[aria-label="Gesangsdetails"]')?.value).toBe('Duett');
});

const nightRecipe = {
  family: 'night', title: 'Night Singer', variant: 'Q4', lyrics: true, abc: false, adapters: false,
  min_seconds: 1, max_seconds: 600, default_seconds: 120,
  attribution: { name: 'Night', url: 'https://night.test', license: 'https://night.test/license' },
  presets: [{ label: { en: 'Fast' }, parameters: { steps: 12, voice: 'warm' } }],
  fields: [
    { key: 'stream', label: { en: 'Stream' }, type: 'boolean', default: true },
    { key: 'steps', label: { en: 'Denoise' }, type: 'integer', default: 15, min: 1, max: 100 },
    { key: 'voice', label: { en: 'Voice style' }, type: 'select', default: 'warm', options: ['warm', 'bright'] },
  ],
};
const nightNative = {
  ...nightRecipe, engine_title: 'Night Runtime', variant: 'BF16', abc: true, adapters: true,
  presets: [], hf_queries: ['night LoRA'],
  fields: [
    { key: 'adapter', type: 'select', default: '', label: { en: 'Adapter' } },
    { key: 'adapter_scale', type: 'number', default: 1, min: 0, max: 2, label: { en: 'Strength' } },
  ],
};
function nightCatalogues(recommendLow = false) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url === '/v1/music/audio-cpp/models' ? {
    engine: 'audio.cpp', engine_installed: false, models: [
      { id: 'night-low', recipe: nightRecipe, ready: false, missing: ['q4'], recommended: recommendLow },
      { id: 'night-high', recipe: { ...nightRecipe, variant: 'Q8' }, ready: true, missing: [] },
    ],
  } : url === '/v1/music/native/hotstep/profiles' ? {
    engine: 'hotstep', engine_installed: false, profiles: [
      { id: 'night-custom', label: 'Custom', recipe: nightNative, ready: true, missing: [], adapters: ['soft'], model_directory: '/test/night' },
    ],
  } : {})));
}

it('opens the Re-back source in YuE2 instrumental mode with its existing score, without auto-generating', async () => {
  const song = { id: 'old', title: 'Old track', style: 'vintage band', lyrics: 'Words',
    generationParams: { abc: 'X:1\nM:4/4\nK:D\nDEF' } } as Song;
  function Editor() {
    const [engine, setEngine] = React.useState<NonNullable<PanelProps['musicEngine']>>('audio.cpp');
    return panel({ musicEngine: engine, onMusicEngineChange: setEngine,
      request: { kind: 'transcribe', id: 1, song, melodyOnly: false, instrumental: true } });
  }
  act(() => root.render(<Editor />));
  await flush();
  expect(instrumentalSwitch()?.getAttribute('aria-checked')).toBe('true');
  expect(field('textarea[aria-label="styleCardTitle"]')?.value).toBe('vintage band');
  expect(field('textarea[aria-label="scoreCardTitle"]')?.value).toContain('DEF');
  expect(transcribe).not.toHaveBeenCalled();
  expect(sent).toHaveLength(0);
});

it.each([
  { start: 17.5, end: 24, offset: 15.5, contextStart: 2, seconds: 28 },
  { start: 15, end: 595, offset: 15, contextStart: 0, seconds: 600 },
])('keeps YuE2 editing and seeds in the scroll body and confirms a $seconds second draft', async ({ start, end, offset, contextStart, seconds }) => {
  librarySongs = [{ id: 'first', title: 'First take', audioUrl: '/song.wav', durationSeconds: end,
    ditModel: 'yue2-cpp', nativeReplayAvailable: true } as Song];
  vi.stubGlobal('AudioContext', class {
    async decodeAudioData() { return { duration: end, getChannelData: () => new Float32Array(160) }; }
    async close() {}
  });
  act(() => root.render(panel({})));
  await flush();
  const details = [...host.querySelectorAll('details')].find(node => node.querySelector('summary')?.textContent === 'Replace a phrase')!;
  expect(details.open).toBe(false);
  const body = details.closest('.overflow-y-auto')!;
  expect(body.contains(details.previousElementSibling)).toBe(true);
  expect(details.previousElementSibling?.textContent).toContain('Continue a YuE2 excerpt');
  expect(details.nextElementSibling?.querySelector('[aria-label="randomizeSeed"]')).toBeTruthy();
  expect(details.closest('footer')).toBeNull();
  const lyrics = field('textarea[aria-label="lyrics"]')!;
  type(lyrics, 'Old words');
  type(field('textarea[aria-label="styleCardTitle"]')!, 'folk');
  click(details.querySelector('summary')!);
  await flush();
  click(listField('Original song')!);
  click([...document.querySelectorAll<HTMLElement>('[role="listbox"][aria-label="Original song"] [role="option"]')]
    .find(option => option.title === 'First take\nfirst')!);
  const buttons = (name: string) => [...details.querySelectorAll('button')].filter(button => button.textContent === name);
  click(buttons('Select phrase')[0]);
  await flush();
  type(details.querySelector<HTMLInputElement>('input[type=range]')!, String(start));
  click(buttons('Keep this piece')[0]);
  expect(details.querySelector<HTMLInputElement>('input[type=number]')!.valueAsNumber).toBe(offset);
  type(details.querySelector('textarea')!, 'New line');
  click(buttons('Fill in form')[0]);
  click(buttons('cancel')[0]);
  expect(lyrics.value).toBe('Old words');
  click(buttons('Fill in form')[0]);
  type(details.querySelector('textarea')!, '   ');
  expect(buttons('Fill in form')).toHaveLength(1);
  expect(buttons('Fill in form')[0].disabled).toBe(true);
  expect(lyrics.value).toBe('Old words');
  type(details.querySelector('textarea')!, 'New line');
  const confirmDraft = () => {
    click(buttons('Fill in form')[0]);
    click(buttons('Fill in form')[1]);
  };
  const ready = 'The form is filled in.';
  confirmDraft();
  expect(details.textContent).toContain(ready);
  type(lyrics, 'Edited in the form');
  expect(details.textContent).not.toContain(ready);
  confirmDraft();
  expect(details.textContent).toContain(ready);
  click([...details.previousElementSibling!.querySelectorAll('button')].find(button => button.textContent === 'remove')!);
  expect(details.textContent).not.toContain(ready);
  confirmDraft();
  expect(lyrics.value).toBe('New line');
  expect(sent).toHaveLength(0);
  click(buttonNamed('create')!);
  expect(sent[0]).toMatchObject({ lyrics: 'New line', duration_seconds: seconds,
    artist_reference: { song_id: 'first', start_seconds: contextStart, length_seconds: 15 } });
});

it('sends a local excerpt as a continuation without leaking its saved name or id', async () => {
  librarySongs = [{
    id: 'clip-source', title: 'First take', audioUrl: '/test.wav', durationSeconds: 12,
    ditModel: 'yue2-cpp', nativeReplayAvailable: true,
  } as Song];
  act(() => root.render(panel({})));
  await flush();
  type(field('textarea[aria-label="styleCardTitle"]')!, 'indie');
  type(field('textarea[aria-label="lyrics"]')!, 'Swallow the sun');
  const section = [...host.querySelectorAll('details')].find(el => el.textContent?.includes('Continue a YuE2 excerpt'))!;
  click(section.querySelector('summary')!);
  type(section.querySelector('input[maxlength="100"]')!, 'My local name');
  pickSong('YuE2 song with replay data', 'First take');
  const save = [...section.querySelectorAll('button')].find(button => button.textContent === 'save')!;
  const start = section.querySelector<HTMLInputElement>('input[max="360"]')!;
  type(start, '3');
  expect(save.disabled).toBe(true);
  type(start, '2');
  expect(save.disabled).toBe(false);
  click(save);
  click(buttonNamed('create')!);
  expect(sent.at(-1)?.artist_reference).toEqual({ song_id: 'clip-source', start_seconds: 2, length_seconds: 10 });
});

it('withholds tokenizer controls when a failed setup refresh retains an old job', async () => {
  librarySongs = [{ id: 'voice', title: 'My recording', ditModel: 'imported-audio', fromPerson: true,
    audioUrl: '/voice.wav' } as Song];
  const job = { id: 'mine', status: 'downloading', component_ids: ['tokenizer-q8'],
    downloaded_bytes: 10, total_bytes: 100, error: null };
  const request = vi.fn(async (url: string) => url === '/setup/download'
    ? Response.json(job, { status: 202 }) : Response.json({}));
  vi.stubGlobal('fetch', request);
  setupExtras = { audio_tokenizer: { ready: false, missing_bytes: 100 } };
  const render = async () => {
    act(() => root.render(panel({})));
    await flush();
  };
  await render();
  const section = [...host.querySelectorAll('details')].find(el => el.textContent?.includes('Prepare recordings'))!;
  click(section.querySelector('summary')!);
  const control = (label: string) => [...section.querySelectorAll('button')].find(b => b.textContent?.includes(label));
  click(control('Prepare recordings')!);
  await flush();
  setupExtras.active = job;
  await render();
  expect(control('cancel')?.disabled).toBe(false);
  setupReadFailed = true;
  await render();
  expect(control('cancel')).toBeUndefined();
  expect(control('Prepare recordings')).toBeUndefined();
  expect(request.mock.calls.some(([url]) => url.startsWith('/setup/cancel'))).toBe(false);
  setupReadFailed = false;
  await render();
  expect(control('cancel')?.disabled).toBe(false);
});

it('keeps an imported excerpt selected but blocks creation while its tokenizer or source is unavailable', async () => {
  const recording = { id: 'voice', title: 'My recording', ditModel: 'imported-audio', fromPerson: true,
    durationSeconds: 14, audioUrl: 'https://external.invalid/file.wav' } as Song;
  librarySongs = [recording];
  const render = async (ready: boolean) => {
    setupExtras = { audio_tokenizer: { ready, missing_bytes: ready ? 0 : 2000 } };
    act(() => root.render(panel({})));
    await flush();
  };
  await render(true);
  type(field('textarea[aria-label="styleCardTitle"]')!, 'indie');
  type(field('textarea[aria-label="lyrics"]')!, 'Swallow the sun');
  const section = [...host.querySelectorAll('details')].find(el => el.textContent?.includes('Continue an excerpt in YuE2'))!;
  click(section.querySelector('summary')!);
  type(section.querySelector('input[maxlength="100"]')!, 'Private name');
  pickSong('YuE2 song or imported recording', 'My recording');
  type(section.querySelector('input[max="360"]')!, '4');
  libraryReadFailed = true;
  await render(true);
  expect(section.querySelector('[role=combobox]')).toBeNull();
  expect([...section.querySelectorAll('button')].some(button => button.textContent === 'save')).toBe(false);
  expect(section.textContent).toContain('The library is unavailable.');
  libraryReadFailed = false;
  await render(true);
  click([...section.querySelectorAll('button')].find(button => button.textContent === 'save')!);
  libraryReadFailed = true;
  await render(true);
  expect(section.querySelector('summary')?.textContent).toContain('Private name');
  expect(section.textContent).toContain('The library is unavailable.');
  click(buttonNamed('create')!);
  expect(sent).toHaveLength(0);
  libraryReadFailed = false;
  await render(false);
  click(buttonNamed('create')!);
  expect(sent).toHaveLength(0);
  expect(host.textContent).not.toContain('No longer in the library');
  expect(host.textContent).toContain('This model set is not ready to continue recordings.');
  libraryUnavailable = true;
  await render(true);
  click(buttonNamed('create')!);
  expect(sent).toHaveLength(0);
  expect(host.textContent).toContain('The library is unavailable.');
  expect(host.textContent).not.toContain('No longer in the library');
  libraryUnavailable = false;
  librarySongs = [];
  await render(true);
  click(buttonNamed('create')!);
  expect(sent).toHaveLength(0);
  expect(host.textContent).toContain('No longer in the library');
  librarySongs = [recording];
  await render(true);
  click(buttonNamed('create')!);
  expect(sent.at(-1)?.artist_reference).toEqual({ song_id: 'voice', start_seconds: 4, length_seconds: 10 });
  expect(JSON.stringify(sent.at(-1))).not.toMatch(/Private name|external\.invalid/);
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('external.invalid'))).toBe(false);
});

it('prepares an editable cross-model cover from saved ABC without transcribing the recording', async () => {
  nightCatalogues();
  const song = { id: 'old', title: 'Evening', style: 'indie', lyrics: 'Light',
    generationParams: { abc: 'X:1\nK:D\nDEF' }, durationSeconds: 91 } as Song;
  function Editor() {
    const [engine, setEngine] = React.useState<NonNullable<PanelProps['musicEngine']>>('local');
    return panel({ musicEngine: engine, onMusicEngineChange: setEngine, request: { kind: 'cross-model-cover', song, id: 13 } });
  }
  act(() => root.render(<Editor />));
  await flush();
  click(buttonNamed('Night Singer · Night Runtime')!);
  await flush();
  expect(transcribe).not.toHaveBeenCalled();
  expect(modelPill().textContent).toContain('Night Singer');
  expect(host.querySelector('button[aria-label="scoreMore"]')).toBeTruthy();
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({
    style: 'indie', lyrics: 'Light', abc: 'X:1\nK:D\nDEF', duration_seconds: 91, cover_of: 'old',
    music_source: { kind: 'native', engine: 'hotstep', model: 'night-custom' },
  });
});

it('offers one unknown family across runtimes and quants, and sends only declared fields', async () => {
  nightCatalogues();
  librarySongs = [{ id: 'old', title: 'Evening', generationParams: { abc: 'X:1\nK:D\nDEF' } } as Song];
  function Editor() {
    const [engine, setEngine] = React.useState<NonNullable<PanelProps['musicEngine']>>('local');
    return panel({ musicEngine: engine, onMusicEngineChange: setEngine });
  }
  act(() => root.render(<Editor />));
  await flush();
  click(modelPill());
  const entries = [...document.querySelectorAll('[role="menuitemradio"]')].filter(node => node.textContent?.includes('Night Singer'));
  expect(entries).toHaveLength(1);
  click(entries[0]);
  await flush();
  expect(modelPill().textContent).toContain('Night Singer');
  expect(host.querySelector('a[href="https://night.test"]')?.textContent).toBe('Night');
  expect(host.querySelector('a[href="https://night.test/license"]')).toBeNull();
  const routes = engineRadios();
  expect(routes.map(radio => radio.textContent)).toEqual(['audio.cpp', 'Night Runtime']);
  expect(createHeld()).toBe(true);
  type(field('textarea[data-create-field="style"]')!, 'indie');
  const steps = field('input[max="100"]')!;
  click(buttonNamed('Fast')!);
  expect(steps.value).toBe('12');
  type(steps, '101');
  expect(createHeld()).toBe(true);
  type(steps, '19');
  chooseOption('Voice style', 'bright');
  click(host.querySelector('[role="switch"][aria-label="Stream"]')!);
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({
    style: 'indie', lyrics: '', music_source: { kind: 'audio_cpp', model: 'night-high' },
    parameters: { steps: 19, stream: false, voice: 'bright' },
  });
  expect(sent.at(-1)).not.toHaveProperty('steps');
  expect(sent.at(-1)).not.toHaveProperty('cfg_scale');
  chooseEngine(routes[1].dataset.value!);
  await flush();
  expect(host.querySelector('[role="switch"][aria-label="Stream"]')).toBeNull();
  expect(field('input[max="2"]')).toBeNull();
  expect(host.textContent).toContain('/test/night/adapters');
  expect(host.querySelector('a[href="https://huggingface.co/models?search=night%20LoRA"]')).toBeTruthy();
  pickSong('Score from the library', 'Evening');
  chooseOption('Adapter', 'soft');
  type(field('input[max="2"]')!, '0.25');
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({
    style: 'indie', lyrics: '', music_source: { kind: 'native', engine: 'hotstep', model: 'night-custom' },
    abc: 'X:1\nK:D\nDEF', parameters: { adapter: 'soft', adapter_scale: 0.25 },
  });
  expect(sent.at(-1)).not.toHaveProperty('cover_of');
  chooseEngine(routes[0].dataset.value!);
  await flush();
  expect(field('input[max="100"]')?.value).toBe('19');
  expect(field('input[max="600"]')?.placeholder).toBe('120');
});

it('switches between two previously unknown recipe-v1 engines without losing the favourite or leaking controls', async () => {
  const profiles = ['orchid', 'dawn'].map((key, index) => ({
    id: key + '-bf16', ready: true, missing: [], recipe: {
      ...nightRecipe, variant: 'BF16', engine_key: key, engine_title: index ? 'Dawn' : 'Orchid',
      fields: index ? [{ key: 'depth', type: 'integer', control: 'slider', min: 1, max: 17, step: 1, default: 3, label: { en: 'Depth' } }] : nightRecipe.fields,
      presets: index ? [] : nightRecipe.presets,
    },
  }));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url === '/v1/music/recipes/recipe-v1/profiles'
    ? { engine: 'recipe-v1', profiles } : {})));
  const song = { id: 'favourite', title: 'Saved', style: 'piano', lyrics: 'First light', ditModel: 'recipe-v1',
    generationParams: { music_source: { kind: 'native', engine: 'recipe-v1', model: profiles[0].id },
      recipe: profiles[0].recipe, seed: 0, duration_seconds: 147, parameters: { steps: 23 } } } as Song;
  function Editor() {
    // App.handleReuse selects the saved engine before passing the song to the editor.
    const [engine, setEngine] = React.useState<NonNullable<PanelProps['musicEngine']>>('recipe-v1');
    return panel({ musicEngine: engine, onMusicEngineChange: setEngine, initialData: { song, timestamp: 1 } });
  }
  act(() => root.render(<Editor />));
  await flush();
  const routes = engineRadios();
  expect(routes.map(r => r.textContent)).toEqual(['Orchid', 'Dawn']);
  expect(field('input[max="100"]')?.value).toBe('23');
  chooseEngine(routes[1].dataset.value!);
  await flush();
  type(field('input[type="range"][aria-label="Depth"]')!, '8');
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ style: 'piano', lyrics: 'First light', seed: 0, duration_seconds: 147,
    music_source: { kind: 'native', engine: 'recipe-v1', model: 'dawn-bf16' }, parameters: { depth: 8 } });
  expect(sent.at(-1)).not.toHaveProperty('parameters.steps');
  chooseEngine(routes[0].dataset.value!);
  await flush();
  expect(field('input[max="100"]')?.value).toBe('23');
});

it('reuses a favourite on another catalogue engine without forcing an old score or redrawing the seed', async () => {
  nightCatalogues();
  const song = { id: 'favourite', title: 'Evening song', ditModel: 'yue2-cpp', style: 'dream pop', lyrics: 'Misty morning',
    generationParams: { duration_seconds: 147, seed: 0, lm_seed: 42, abc: 'X:1\nK:C\nCDEF|', output_format: 'wav32' } } as Song;
  const before = JSON.stringify(song);
  function Editor() {
    const [engine, setEngine] = React.useState<NonNullable<PanelProps['musicEngine']>>('local');
    return panel({ musicEngine: engine, onMusicEngineChange: setEngine, initialData: { song, timestamp: 1 } });
  }
  act(() => root.render(<Editor />));
  await flush();
  click(modelPill());
  click([...document.querySelectorAll('[role="menuitemradio"]')].find(node => node.textContent?.includes('Night Singer'))!);
  await flush();
  chooseEngine(engineRadios()[1].dataset.value!);
  await flush();
  const score = host.querySelector('[role="switch"][aria-label="Use the saved score (ABC)"]')!;
  const statuses = () => [...host.querySelectorAll('[role="status"]')].map(node => node.textContent);
  const off = 'The notes won’t be sent. Turn on the switch to use this melody.';
  const on = 'The score will be sent with the request.';
  expect(score?.getAttribute('aria-checked')).toBe('false');
  expect(statuses()).toContain(off);
  expect(host.textContent).not.toContain('Add a melody to follow');
  expect(draftRecord.current?.abc).toBe(song.generationParams?.abc);
  expect(sent).toHaveLength(0);
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ style: song.style, lyrics: song.lyrics, duration_seconds: 147, seed: 0,
    output_format: 'wav32', music_source: { kind: 'native', engine: 'hotstep', model: 'night-custom' } });
  expect(sent.at(-1)).not.toHaveProperty('abc');
  const noVocals = host.querySelector('[role="switch"][aria-label="instrumentalOnly"]')!;
  click(noVocals);
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ lyrics: '', instrumental_only: true });
  click(noVocals);
  click(score);
  expect(score.getAttribute('aria-checked')).toBe('true');
  expect(statuses()).toContain(on);
  expect(statuses()).not.toContain(off);
  expect(sent).toHaveLength(2);
  click(buttonNamed('create')!);
  expect(sent.at(-1)?.lyrics).toBe(song.lyrics);
  expect(sent.at(-1)?.abc).toBe(song.generationParams?.abc);
  click(score);
  expect(score.getAttribute('aria-checked')).toBe('false');
  expect(statuses()).toContain(off);
  expect(statuses()).not.toContain(on);
  expect(draftRecord.current?.abc).toBe(song.generationParams?.abc);
  expect(sent).toHaveLength(3);
  click(buttonNamed('create')!);
  expect(sent).toHaveLength(4);
  expect(sent.at(-1)).not.toHaveProperty('abc');
  expect(JSON.stringify(song)).toBe(before);
});

describe('Flash score edits (#766)', () => {
  const header = 'X:1\nM:4/4\nL:1/4\nK:C\n';
  const input = header + 'CDEF|GABc|';
  const generated = header + 'GABc|cBAG|';
  const edited = header + 'CEGE|DFAD|';

  it.each([
    { source: 'saved input', input_abc: input, opening: input },
    { source: 'inactive generated score', input_abc: null, opening: generated },
  ])('reopens the edited $source with its MIDI and sends the new melody to Flash', async ({ input_abc, opening }) => {
    const recipe: MusicRecipe = {
      family: 'ace_music', title: 'ACE Music V1 Flash', variant: 'BF16', lyrics: true, abc: true, adapters: false,
      min_seconds: 30, max_seconds: 600, default_seconds: 120, fields: [],
    };
    const flash = { id: 'acemusic-flash-bf16', ready: true, recommended: true, missing: [], adapters: [], recipe };
    const fixtureFetch = fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/v1/music/recipes/acemusic-cpp/profiles') return Response.json({ engine: 'acemusic-cpp', profiles: [flash] });
      return fixtureFetch(url, init);
    }));
    const music_source = { kind: 'native', engine: 'acemusic-cpp', model: flash.id };
    const song = {
      id: 'saved', title: 'Saved take', ditModel: 'acemusic-cpp', style: 'jazz', lyrics: 'Misty morning',
      generationParams: { music_source, recipe, duration_seconds: 120, parameters: {}, input_abc, abc: generated },
    } as Song;
    act(() => root.render(panel({ musicEngine: 'acemusic-cpp', onMusicEngineChange: vi.fn(), initialData: { song, timestamp: 1 } })));
    await flush();

    if (input_abc === null) {
      click(buttonNamed('create')!);
      expect(sent).toHaveLength(1);
      expect(sent[0]).not.toHaveProperty('abc');
    }
    click(buttonNamed('scoreEdit')!);
    await flush();
    expect(lastEditor().abc).toBe(opening);
    const bytes = [0, 0x90, 60, 100, 96, 0x80, 60, 0];
    await act(async () => { await lastEditor().onApply(edited, null, smf(...bytes)); });
    click(buttonNamed('close editor')!);
    expect(draftRecord.current?.abc).toBe(edited);
    expect(bytesOf(draftRecord.current?.midi)).toEqual(bytes);
    expect([...host.querySelectorAll('[role="status"]')].map(node => node.textContent))
      .toContain('The score will be sent with the request.');

    click(buttonNamed('scoreEdit')!);
    await flush();
    expect(lastEditor().abc).toBe(edited);
    expect(bytesOf(lastEditor().midi)).toEqual(bytes);
    click(buttonNamed('close editor')!);
    click(buttonNamed('create')!);
    expect(sent.at(-1)).toMatchObject({ music_source, abc: edited, style: 'jazz', lyrics: 'Misty morning' });
  });
});

it('Flash auto_duration omits manual seconds, blocks plans and codes, and restores the manual input', async () => {
  const recipe: MusicRecipe = {
    family: 'ace_music', title: 'ACE Music V1 Flash', variant: 'BF16', lyrics: true, abc: false, adapters: false,
    min_seconds: 30, max_seconds: 600, default_seconds: 120, fields: [
      { key: 'auto_duration', type: 'boolean', default: false, label: { en: 'Automatic duration' } },
      { key: 'plan', type: 'multiline', default: '', label: { en: 'Flash plan' } },
      { key: 'music_tokens', type: 'multiline', default: '', label: { en: 'Flash codes' } },
    ],
  };
  const flash = { id: 'acemusic-flash-bf16', ready: true, recommended: true, missing: [], adapters: [], recipe };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/v1/music/recipes/acemusic-cpp/profiles') return Response.json({ engine: 'acemusic-cpp', profiles: [flash] });
    return Response.json({});
  }));
  const song = { id: 'saved', title: 'Saved take', ditModel: 'acemusic-cpp', style: 'jazz', lyrics: 'Misty morning',
    generationParams: { music_source: { kind: 'native', engine: 'acemusic-cpp', model: flash.id },
      recipe, duration_seconds: 120, parameters: { auto_duration: true } } } as Song;
  act(() => root.render(panel({ musicEngine: 'acemusic-cpp', onMusicEngineChange: vi.fn(), initialData: { song, timestamp: 1 } })));
  await flush();
  const toggle = host.querySelector('[role="switch"][aria-label="Automatic duration"]')!;
  const seconds = () => field('[data-create-field="parameters"] input[placeholder="120"]');
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(seconds()).toBeNull();
  click(buttonNamed('create')!);
  expect(sent[0]?.parameters).toMatchObject({ auto_duration: true });
  expect(sent[0]).not.toHaveProperty('duration_seconds');

  click(toggle);
  type(seconds()!, '1');
  expect(seconds()?.getAttribute('aria-invalid')).toBe('true');
  click(toggle);
  for (const [label, value] of [['Flash plan', 'verse'], ['Flash codes', '1,2']]) {
    const input = field(`textarea[aria-label="${label}"]`)!;
    type(input, value);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    click(buttonNamed('create')!);
    expect(sent).toHaveLength(1);
    type(input, '');
  }
  click(buttonNamed('create')!);
  expect(sent).toHaveLength(2);
  expect(sent[1]).not.toHaveProperty('duration_seconds');
  click(toggle);
  expect(seconds()?.value).toBe('1');
  type(seconds()!, '153');
  click(toggle);
  click(toggle);
  expect(seconds()?.value).toBe('153');
  click(buttonNamed('create')!);
  expect(sent[2]).toMatchObject({ duration_seconds: 153, parameters: { auto_duration: false } });
});

it('Flash defaults to Auto after style and lyrics and restores manual duration with settings folded', async () => {
  localStorage.setItem('studio.createFolded', JSON.stringify(['native-settings']));
  const recipe: MusicRecipe = {
    family: 'ace_music', title: 'ACE Music V1 Flash', variant: 'BF16', lyrics: true, abc: false, adapters: false,
    min_seconds: 30, max_seconds: 600, default_seconds: 120, fields: [
      { key: 'auto_duration', type: 'boolean', default: false, label: { en: 'Automatic duration' } },
      { key: 'duration_mode', type: 'select', default: 'target', options: ['target', 'limit'],
        when: { auto_duration: false }, label: { en: 'Duration mode' } },
    ],
  };
  const flash = { id: 'acemusic-flash-bf16', ready: true, recommended: true, missing: [], adapters: [], recipe };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/v1/music/recipes/acemusic-cpp/profiles') return Response.json({ engine: 'acemusic-cpp', profiles: [flash] });
    return Response.json({});
  }));
  const song = { id: 'saved', title: 'Saved take', ditModel: 'acemusic-cpp', style: 'jazz', lyrics: 'Misty morning',
    generationParams: { music_source: { kind: 'native', engine: 'acemusic-cpp', model: flash.id },
      recipe, parameters: {} } } as Song;
  act(() => root.render(panel({ musicEngine: 'acemusic-cpp', onMusicEngineChange: vi.fn(), initialData: { song, timestamp: 1 } })));
  await flush();
  expect(host.querySelector('[data-create-field="parameters"]')).toBeNull();
  expect(host.querySelectorAll('[role="group"][aria-label="Duration"]')).toHaveLength(1);
  const group = host.querySelector('[role="group"][aria-label="Duration"]')!;
  expect(group.closest('footer, [data-create-field="parameters"]')).toBeNull();
  const style = host.querySelector('[data-create-field="style"]')!;
  const lyrics = host.querySelector('[data-create-field="lyrics"]')!;
  expect(style.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(lyrics.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const buttons = Array.from(group.querySelectorAll<HTMLButtonElement>('button[type="button"]'));
  expect(buttons.map(button => button.textContent?.trim())).toEqual(['Auto', 'About', 'At most']);
  const [auto, about, limit] = buttons;
  const expectSelected = (selected: Element) => {
    for (const button of buttons) expect(button.getAttribute('aria-pressed')).toBe(String(button === selected));
  };
  const seconds = () => group.querySelector<HTMLInputElement>('input[type="number"][placeholder="120"]');
  const slider = () => group.querySelector<HTMLInputElement>('input[type="range"]');
  expectSelected(auto);
  expect(seconds()).toBeNull();
  expect(slider()).toBeNull();
  expect(host.querySelector('[role="switch"][aria-label="Automatic duration"]')).toBeNull();
  expect(listField('Duration mode')).toBeNull();
  click(buttonNamed('create')!);
  expect(sent[0]?.parameters).toMatchObject({ auto_duration: true });
  expect(sent[0]?.parameters).not.toHaveProperty('duration_mode');
  expect(sent[0]).not.toHaveProperty('duration_seconds');
  click(about);
  expectSelected(about);
  expect(listField('Duration mode')).toBeNull();
  expect(host.querySelectorAll('input[type="number"][placeholder="120"]')).toHaveLength(1);
  expect(seconds()?.getAttribute('min')).toBe('30');
  expect(seconds()?.getAttribute('max')).toBe('600');
  expect(slider()?.value).toBe('120');
  expect(slider()?.min).toBe('30');
  expect(slider()?.max).toBe('600');
  expect(slider()?.step).toBe('1');
  type(seconds()!, '1');
  expect(seconds()?.value).toBe('1');
  expect(seconds()?.getAttribute('aria-invalid')).toBe('true');
  click(buttonNamed('create')!);
  expect(sent).toHaveLength(1);
  expect(document.activeElement).toBe(seconds());
  expect(host.querySelector('[data-create-field="parameters"]')).toBeNull();
  type(seconds()!, '180');
  expect(slider()?.value).toBe('180');
  expect(group.textContent).toContain('3:00');
  click(buttonNamed('create')!);
  expect(sent[1]).toMatchObject({ duration_seconds: 180, parameters: { auto_duration: false, duration_mode: 'target' } });
  click(limit);
  expectSelected(limit);
  expect(slider()?.value).toBe('180');
  type(slider()!, '153');
  expect(seconds()?.value).toBe('153');
  expect(slider()?.getAttribute('aria-valuetext')).toBe('Seconds: 153');
  expect(group.textContent).toContain('2:33');
  click(buttonNamed('create')!);
  expect(sent[2]).toMatchObject({ duration_seconds: 153, parameters: { auto_duration: false, duration_mode: 'limit' } });
  click(auto);
  expectSelected(auto);
  expect(slider()).toBeNull();
  const preferences = JSON.parse(localStorage.getItem('studio.nativeMusicProfiles')!);
  expect(preferences.settings[JSON.stringify(['acemusic-cpp', flash.id])]).toMatchObject({
    duration_seconds: '153',
    parameters: { auto_duration: true, duration_mode: 'limit' },
  });
  expect(listField('Duration mode')).toBeNull();
  expect(seconds()).toBeNull();
  click(buttonNamed('create')!);
  expect(sent[3]?.parameters).toMatchObject({ auto_duration: true });
  expect(sent[3]?.parameters).not.toHaveProperty('duration_mode');
  expect(sent[3]).not.toHaveProperty('duration_seconds');
  click(limit);
  expectSelected(limit);
  expect(seconds()?.value).toBe('153');
  expect(slider()?.value).toBe('153');
  click(buttonNamed('create')!);
  expect(sent[4]).toMatchObject({ duration_seconds: 153, parameters: { auto_duration: false, duration_mode: 'limit' } });

  const legacySong = { ...song, id: 'legacy', generationParams: { ...song.generationParams, duration_seconds: 153 } };
  act(() => root.render(panel({ musicEngine: 'acemusic-cpp', onMusicEngineChange: vi.fn(),
    initialData: { song: legacySong, timestamp: 2 } })));
  await flush();
  expectSelected(about);
  expect(seconds()?.value).toBe('153');
  expect(slider()?.value).toBe('153');
  click(buttonNamed('create')!);
  expect(sent[5]).toMatchObject({ duration_seconds: 153, parameters: { auto_duration: false, duration_mode: 'target' } });

  act(() => { window.dispatchEvent(new CustomEvent('yue:unfold-card', { detail: 'native-settings' })); });
  expect(host.querySelectorAll('[role="group"][aria-label="Duration"]')).toHaveLength(1);
  const settings = host.querySelector('[data-create-field="parameters"]')!;
  const expanded = settings.querySelector('[role="group"][aria-label="Duration"]')!;
  const seed = settings.querySelector('input[type="number"][min="-1"][max="4294967295"]')!;
  expect(expanded.compareDocumentPosition(seed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(expanded.querySelector('[aria-pressed="true"]')?.textContent).toBe('About');
  expect(expanded.querySelector<HTMLInputElement>('input[type="number"]')?.value).toBe('153');
  expect(expanded.querySelector<HTMLInputElement>('input[type="range"]')?.value).toBe('153');
  expect(listField('Duration mode')).toBeNull();
  expect(settings.querySelector('[role="switch"][aria-label="Automatic duration"]')).toBeNull();
});

const flashTargets = [
  ['audio.cpp', 'ace_music_f16'],
  ['hotstep', 'hotstep-flash-bf16'],
  ['acemusic-cpp', 'acemusic-flash-bf16'],
] as const;
it.each(flashTargets.flatMap(([target, profileId]) => (['acestep-cpp', 'local'] as const)
  .map(origin => ({ origin, target, profileId }))))(
  'submits an archived $origin take on Flash $target without old model-only fields', async ({ origin, target, profileId }) => {
  const manifest = JSON.parse(readFileSync('../docs/components/1/components.json', 'utf8')) as
    { sets: Record<string, { id: string; recipe: MusicRecipe }[]> };
  const recipe = manifest.sets[target].find(entry => entry.id === profileId)!.recipe;
  const flash = { id: profileId, ready: true, recommended: true, missing: [], adapters: [], recipe };
  const ace = { id: 'legacy-ace', label: 'Legacy ACE', ready: true, missing: [], total_bytes: 1,
    native_adapters: [{ id: 'legacy-voice', name: 'Legacy voice', engine: 'acestep-cpp', kind: 'sound', slots: ['dit'], scales: { dit: 1 }, origin: { type: 'imported' } }] };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/v1/music/native/acestep-cpp/profiles') return Response.json({ engine: 'acestep-cpp', engine_installed: true, profiles: [ace] });
    if (url === '/v1/music/audio-cpp/models') return Response.json({ engine: 'audio.cpp', models: target === 'audio.cpp' ? [flash] : [] });
    if (url === '/v1/music/native/hotstep/profiles') return Response.json({ engine: 'hotstep', profiles: target === 'hotstep' ? [flash] : [] });
    if (url === '/v1/music/recipes/acemusic-cpp/profiles') return Response.json({ engine: 'acemusic-cpp', profiles: target === 'acemusic-cpp' ? [flash] : [] });
    return Response.json({});
  }));
  const localTake = origin === 'local';
  const song = { id: 'archive', title: 'Old take', ditModel: localTake ? 'yue2-cpp' : origin, lmModel: localTake ? undefined : ace.id,
    style: 'warm guitar', lyrics: '[Verso]\n¿Dónde está el niño?',
    generationParams: { seed: 0, duration_seconds: 147, steps: 22, guidance_scale: 3, cot: 'off',
      instrumental_only: !localTake, vocal_language: 'es',
      adapters: localTake ? [] : [{ name: 'legacy-voice', dit_scale: 0.4 }], parameters: { adapter: 'legacy-voice', private_flag: true },
      audio_codes: '1,2,3', cover_of: 'old-original' },
  } as Song;
  const original = JSON.stringify(song);
  function Editor() {
    const [engine, setEngine] = React.useState<NonNullable<PanelProps['musicEngine']>>(origin);
    return panel({ musicEngine: engine, onMusicEngineChange: setEngine, initialData: { song, timestamp: 1 } });
  }
  act(() => root.render(<Editor />));
  await flush();
  pickModel('ACE Music V1 Flash');
  await flush();
  const source = target === 'audio.cpp' ? { kind: 'audio_cpp', model: profileId } : { kind: 'native', engine: target, model: profileId };
  const noVocals = instrumentalSwitch()!;
  expect(noVocals.getAttribute('aria-checked')).toBe(String(!localTake));
  if (localTake) click(noVocals);
  click(buttonNamed('create')!);
  const muted = sent.at(-1);
  expect(muted).toMatchObject({ music_source: source, duration_seconds: 147, seed: 0, instrumental_only: true, lyrics: '', style: song.style });
  expect(JSON.stringify(muted)).not.toMatch(/legacy-voice|private_flag|1,2,3|old-original/);
  expect(muted).not.toHaveProperty('ace');
  click(noVocals);
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ lyrics: song.lyrics, style: song.style, seed: 0, duration_seconds: 147 });
  expect(sent.at(-1)).not.toHaveProperty('instrumental_only');
  if (target === 'audio.cpp') expect(sent.at(-1)?.parameters).toMatchObject({ language: 'es' });
  else expect(sent.at(-1)?.parameters).not.toHaveProperty('language');

  pickModel(localTake ? 'YuE2' : 'ACE-Step');
  await flush();
  expect(sent).toHaveLength(2);
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject(localTake ? {
    music_source: { kind: 'local' }, style: song.style, lyrics: song.lyrics, duration_seconds: 147, seed: 0, steps: 22,
  } : {
    music_source: { kind: 'native', engine: 'acestep-cpp', model: ace.id }, duration_seconds: 147, seed: 0, steps: 22,
    ace: { adapters: [{ name: 'legacy-voice', scale: 0.4 }] },
  });
  expect(JSON.stringify(song)).toBe(original);
});

it('returns to the restored variant instead of asking to download the recommended one', async () => {
  nightCatalogues(true);
  const music_source = { kind: 'audio_cpp', model: 'night-high' };
  const song = { id: 'saved', title: 'Saved take', ditModel: 'audio.cpp', style: 'jazz', lyrics: 'Misty morning',
    generationParams: { music_source, recipe: { ...nightRecipe, variant: 'Q8' }, duration_seconds: 120,
      seed: 42, parameters: { steps: 19 } } } as Song;
  function Editor() {
    const [engine, setEngine] = React.useState<NonNullable<PanelProps['musicEngine']>>('audio.cpp');
    return panel({ musicEngine: engine, onMusicEngineChange: setEngine, initialData: { song, timestamp: 1 } });
  }
  act(() => root.render(<Editor />));
  await flush();
  const routes = engineValues();
  chooseEngine(routes[1]);
  await flush();
  expect(chosenEngine()).toBe(routes[1]);
  chooseEngine(routes[0]);
  await flush();
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ music_source, seed: 42, duration_seconds: 120,
    style: song.style, lyrics: song.lyrics, parameters: { steps: 19 } });
});

it('does not offer unrelated cover weights when restoring a recipe before the catalogue arrives', async () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
  const song = {
    title: 'Saved take', ditModel: 'hotstep', style: 'jazz', lyrics: 'Misty morning',
    generationParams: { music_source: { kind: 'native', engine: 'hotstep', model: 'night-custom' },
      recipe: nightNative, seed: 42, abc: 'X:1\nK:C\nC' },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'hotstep', onMusicEngineChange: vi.fn(), initialData: { song, timestamp: 1 } })));
  await flush();
  expect(host.textContent).not.toContain('Cover score');
  expect(host.textContent).not.toContain('Install HOT-Step and cover weights');
});

it('restores an unknown native model, its editable ABC, and only the saved controls still in the catalogue', async () => {
  nightCatalogues();
  const music_source = { kind: 'native', engine: 'hotstep', model: 'night-custom' };
  const song = {
    title: 'Saved take', ditModel: 'hotstep', style: 'jazz', lyrics: 'Misty morning',
    generationParams: { music_source, recipe: nightNative, duration_seconds: 64, seed: 42, cfg_scale: 7,
      abc: 'X:1\nK:C\nC', parameters: { adapter: 'soft', adapter_scale: 0.5, retired: 'old' } },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'hotstep', onMusicEngineChange: vi.fn(), initialData: { song, timestamp: 1 } })));
  await flush();
  expect(modelPill().textContent).toContain('Night Singer');
  expect(host.querySelector('button[aria-label="scoreMore"]')).toBeTruthy();
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({
    music_source, abc: 'X:1\nK:C\nC', seed: 42, duration_seconds: 64,
    style: 'jazz', lyrics: 'Misty morning',
  });
  expect(sent.at(-1)?.parameters).toEqual({ adapter: 'soft', adapter_scale: 0.5 });
  expect(sent.at(-1)).not.toHaveProperty('cfg_scale');
  expect(sent.at(-1)).not.toHaveProperty('cot');
});

it('keeps focus, the song draft and pair settings when switching the MiniMax Music3 engine', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url === '/v1/music/audio-cpp/models' ? {
    engine: 'audio.cpp', engine_installed: true,
    models: [{ id: 'heartmula', ready: true, missing: [] }, { id: 'minimax_music3', ready: true, missing: [] }],
  } : url === '/v1/music/native/minimaxmusic-cpp/profiles' ? {
    engine: 'minimaxmusic-cpp', engine_installed: true,
    profiles: [{ id: 'quality-q8', label: 'Q8', ready: true, missing: [] }],
  } : {})));
  function Editor() {
    const [engine, setEngine] = React.useState<NonNullable<React.ComponentProps<typeof CreatePanel>['musicEngine']>>('audio.cpp');
    return panel({ musicEngine: engine, onMusicEngineChange: setEngine, activeJobCount: 1 });
  }
  const labeled = (name: string) => [...host.querySelectorAll('label')].find(node => node.textContent?.startsWith(name))!;
  act(() => root.render(<Editor />));
  await flush();
  pickModel('HeartMuLa');
  expect(buttonNamed('create')).toBeTruthy();
  pickModel('MiniMax Music3');
  expect(modelPill().textContent).toContain('MiniMax Music3');
  expect(chosenEngine()).toBe('audio.cpp');
  chooseEngine('minimaxmusic-cpp');
  await flush();
  chooseSet('quality-q8');
  type(field('textarea[aria-label="Global metadata"]')!, 'acoustic folk');
  type(field('textarea[aria-label="lyrics"]')!, 'Morning light');
  type(labeled('Seed').querySelector('input')!, '11');
  chooseEngine('audio.cpp');
  await flush();
  expect(modelPill().textContent).toContain('MiniMax Music3');
  expect(field('textarea[aria-label="lyrics"]')?.value).toBe('Morning light');
  expect(document.body.textContent).toContain('Reference speed on RTX 4090');
  expect(document.body.textContent).toContain('CUDA 13 0.37 audio s/s');
  expect(document.body.textContent).not.toContain('41242418');
  type(labeled('Seed').querySelector('input')!, '22');
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({
    music_source: { kind: 'audio_cpp', model: 'minimax_music3' }, seed: 22, lyrics: 'Morning light',
  });
  chooseEngine('minimaxmusic-cpp');
  await flush();
  expect(chosenSet()).toBe('quality-q8');
  expect(labeled('Seed').querySelector('input')?.value).toBe('11');
  expect(document.body.textContent).toContain('CUDA 13 1.8 audio s/s');
  expect(document.body.textContent).not.toContain('46c4c90');
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({
    music_source: { kind: 'native', engine: 'minimaxmusic-cpp', model: 'quality-q8' }, seed: 11, lyrics: 'Morning light',
  });
  pickModel('HeartMuLa');
  expect(engineValues()).toEqual(['audio.cpp', 'hotstep']);
  expect(chosenEngine()).toBe('audio.cpp');
  expect(host.textContent).not.toContain('Reference speed on RTX 4090');
  pickModel('MiniMax Music3');
  await flush();
  expect(chosenEngine()).toBe('minimaxmusic-cpp');
  expect(labeled('Seed').querySelector('input')?.value).toBe('11');
});

it('chooses MiniMax Music3 through audio.cpp and reuses the saved seed and format', async () => {
  let ready = false;
  let heartMuLaReady = false;
  let engineInstalled: boolean | undefined;
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/v1/music/audio-cpp/models/install') {
      expect(init?.method).toBe('POST');
      expect(JSON.parse(String(init?.body))).toEqual({ model: 'heartmula' });
      heartMuLaReady = true;
      return Response.json({ started: true, installing: true });
    }
    return Response.json(url === '/v1/music/audio-cpp/models' ? {
    engine: 'audio.cpp',
    engine_installed: engineInstalled,
    models: [{ id: 'minimax_music3', profile_id: 'quality-q8', quantization: 'Q8_0', ready,
      missing: ready ? [] : ['language_model_q8_0.gguf'] },
      { id: 'heartmula', name: 'HeartMuLa', profile_id: 'heartmula_q8_0', quantization: 'Q8_0',
        installable: true, bytes: 7659762592, ready: heartMuLaReady, missing: heartMuLaReady ? [] : ['heartmula.gguf'] }],
    } : {});
  });
  vi.stubGlobal('fetch', fetcher);
  function Editor() {
    const [engine, setEngine] = React.useState<NonNullable<React.ComponentProps<typeof CreatePanel>['musicEngine']>>('local');
    return panel({ musicEngine: engine, onMusicEngineChange: setEngine });
  }
  act(() => root.render(<Editor />));
  await flush();
  pickModel('MiniMax Music3');
  chooseEngine('audio.cpp');
  await flush();
  const generate = () => buttonNamed('create') as HTMLButtonElement;
  expect(createUnavailable()).toBe(true);
  expect(host.textContent).not.toContain('language_model_q8_0.gguf');
  ready = true;
  act(() => { window.dispatchEvent(new Event('focus')); });
  await flush();
  expect(createUnavailable()).toBe(false);
  engineInstalled = false;
  act(() => { window.dispatchEvent(new Event('focus')); });
  await flush();
  expect(createUnavailable()).toBe(true);
  engineInstalled = true;
  act(() => { window.dispatchEvent(new Event('focus')); });
  await flush();
  expect(createUnavailable()).toBe(false);
  expect(host.textContent).not.toContain('quality-q8 · Q8_0');
  pickModel('HeartMuLa');
  expect(modelPill().textContent).toContain('HeartMuLa');
  expect(createHeld()).toBe(true);
  expect(host.textContent).not.toContain('heartmula.gguf');
  const installHeartMuLa = () => [...host.querySelectorAll('button')]
    .find(button => button.textContent?.startsWith('Download HeartMuLa'));
  expect(installHeartMuLa()?.textContent).toContain('7.1 GB');
  click(installHeartMuLa()!);
  await flush();
  await flush();
  expect(heartMuLaReady).toBe(true);
  expect(installHeartMuLa()).toBeUndefined();

  const song = { title: 'Music3 take', style: 'folk', lyrics: '[verse] Good morning',
    ditModel: 'audio.cpp', lmModel: 'quality-q8', nativeReplayAvailable: false,
    generationParams: { music_source: { kind: 'audio_cpp', model: 'minimax_music3' },
      seed: 424242, duration_seconds: 18, steps: 7, guidance_scale: 2.5, output_format: 'mp3' },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 1 } })));
  await flush();
  const label = (name: string) => [...host.querySelectorAll('label')].find(node => node.textContent?.startsWith(name))!;
  expect(label('Seed').querySelector('input')?.value).toBe('424242');
  expect(listField('outputFormat')?.value).toBe('MP3');
  expect(host.textContent).not.toContain('Language model seed');
  click(generate());
  expect(sent.at(-1)).toEqual({
    music_source: { kind: 'audio_cpp', model: 'minimax_music3' }, style: 'folk',
    lyrics: '[verse] Good morning', title: 'Music3 take',
    seed: 424242, duration_seconds: 18, steps: 7, cfg_scale: 2.5, output_format: 'mp3',
  });
});

it.each([
  ['heartmula', { heartmula: { top_k: 30, temperature: 0.9 } }, 'pop', ''],
  ['vevo2', { vevo2: { voice_song_id: 'original-take' } }, '', 'Words to sing'],
  ['soulx_singer', { soulx: { reference_song_id: 'reference', reference_metadata: '[{}]', target_metadata: '[{}]', control: 'score' } }, '', ''],
  ['soulx_singer_svc', { soulx: { reference_song_id: 'reference', source_song_id: 'vocals' } }, '', ''],
  ['midashenglm_gen', { duration_seconds: 5, midasheng: { caption: '', music: 'quiet piano', speech_text: '', speech_style: '', effects: '', environment: 'rain' } }, 'quiet piano', ''],
] as const)('restores and submits model-specific settings for %s', async (model, options, style, lyrics) => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ engine: 'audio.cpp', models: [
    { id: model, name: model, profile_id: 'q8', quantization: 'Q8_0', ready: true, missing: [] },
  ] })));
  const song = {
    title: 'Saved take', ditModel: 'audio.cpp', style, lyrics,
    generationParams: { music_source: { kind: 'audio_cpp', model }, ...options },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 1 } })));
  await flush();
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ music_source: { kind: 'audio_cpp', model }, ...options });
  if (model === 'midashenglm_gen') {
    expect(host.textContent).toContain('Duration limit (seconds)');
    const duration = host.querySelector<HTMLInputElement>('input[aria-describedby]');
    expect(duration?.value).toBe('5');
    expect(document.getElementById(duration?.getAttribute('aria-describedby') ?? '')?.textContent)
      .toBe('The model rounds the limit to audio blocks and can finish sooner.');
  }
});

it('uses a saved Vevo2 weights folder without offering a conversion download', async () => {
  const local = 'D:/Models/Singing';
  const license = 'https://huggingface.co/RMSnow/Vevo2';
  let directory: string | null = null;
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/model-directory')) {
      const body = JSON.parse(String(init?.body));
      directory = body.pick ? local : body.directory;
      return Response.json({ configured_directory: directory });
    }
    return Response.json({ engine: 'audio.cpp', models: [{
      id: 'vevo2', name: 'Vevo2', profile_id: 'quality-q8', quantization: 'Q8_0',
      ready: directory !== null, missing: directory ? [] : ['vevo2-q8_0.gguf'],
      model_directory: 'audiocpp/models/vevo2', configured_directory: directory, license_url: license,
    }] });
  });
  vi.stubGlobal('fetch', request);
  const song = {
    title: 'Singing', lyrics: 'Words to sing', style: '', ditModel: 'audio.cpp',
    generationParams: { music_source: { kind: 'audio_cpp', model: 'vevo2' }, vevo2: { voice_song_id: 'voice' } },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 1 } })));
  await flush();
  expect(createHeld()).toBe(true);
  expect(host.querySelector(`a[href="${license}"]`)).toBeNull();
  expect(host.textContent).not.toContain('Original model terms');
  click(buttonNamed('Choose folder')!);
  await flush();
  expect(directory).toBe(local);
  expect(buttonNamed('Use the Studio folder')).toBeDefined();
  expect(createHeld()).toBe(false);
});

it('takes two aligned score files in SoulX-Singer and sends their contents', async () => {
  const model = 'soulx_singer';
  librarySongs = [{ id: 'reference', title: 'Singing reference', audioUrl: '/voice.wav' } as Song];
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ engine: 'audio.cpp', models: [
    { id: model, name: 'SoulX-Singer SVS', profile_id: 'quality-q8', quantization: 'Q8_0', ready: true, missing: [] },
  ] })));
  const song = { title: 'SoulX score', style: '', lyrics: '', ditModel: 'audio.cpp', generationParams: {
    music_source: { kind: 'audio_cpp', model }, soulx: { reference_song_id: 'reference' },
  } } as Song;
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 1 } })));
  await flush();
  expect(host.textContent).toContain('Pitch contour mode also needs F0 samples at 50 Hz.');
  const fields = [...host.querySelectorAll<HTMLInputElement>('input[type=file]')];
  expect(fields).toHaveLength(2);
  const upload = async (input: HTMLInputElement, text: string) => {
    const file = new File([text], 'score.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => text });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
  };
  await upload(fields[0], '[]');
  expect(host.textContent).toContain('Use an aligned vocals JSON file up to 256 KiB.');
  const reference = '[{"phoneme":"AA","note_pitch":"60"}]';
  const target = '[{"phoneme":"AA","note_pitch":"62"}]';
  await upload(fields[0], reference);
  await upload(fields[1], target);
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ music_source: { kind: 'audio_cpp', model }, soulx: {
    reference_song_id: 'reference', reference_metadata: reference, target_metadata: target,
  } });
});

it('restores a Magenta reference and submits either the available reference or text style', async () => {
  const model = 'magenta_realtime_2';
  librarySongs = [{ id: 'ref-take', title: 'Reference take', audioUrl: '/audio.wav' } as Song];
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ engine: 'audio.cpp', models: [
    { id: model, name: 'Magenta RealTime 2', profile_id: 'small-f16', quantization: 'F16', ready: true, missing: [] },
  ] })));
  const song = {
    title: 'Saved instrumental', ditModel: 'audio.cpp', style: 'jazz piano', lyrics: 'old lyrics',
    generationParams: { music_source: { kind: 'audio_cpp', model }, magenta: { reference_song_id: 'ref-take' } },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 1 } })));
  await flush();
  const generate = buttonNamed('create')!;
  expect(field('textarea[aria-label="lyrics"]')).toBeNull();
  expect(field('textarea[aria-label="styleCardTitle"]')).toBeNull();
  click(generate);
  expect(sent.at(-1)).toMatchObject({
    music_source: { kind: 'audio_cpp', model }, magenta: { reference_song_id: 'ref-take' }, lyrics: '',
  });

  const reference = host.querySelector<HTMLInputElement>('input[role="combobox"][aria-label="Style reference"]')!;
  expect(reference.value).toBe('Reference take');
  click(reference);
  click([...document.querySelectorAll('[role="option"]')].find(option => option.textContent === 'Use text style')!);
  expect(field('textarea[aria-label="styleCardTitle"]')!.value).toBe('jazz piano');
  click(generate);
  expect(sent.at(-1)).toMatchObject({ music_source: { kind: 'audio_cpp', model }, style: 'jazz piano', magenta: {}, lyrics: '' });

  librarySongs = [];
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 2 } })));
  await flush();
  expect(createHeld()).toBe(true);
  expect(host.querySelector<HTMLInputElement>('input[role="combobox"][aria-label="Style reference"]')!.value).toBe('Reference unavailable');
});

it('asks for an explicit profile when a migrated ACE take used custom weights', async () => {
  const engine = 'acestep-cpp';
  const models = ['acestep-v15-xl-sft-Q4_K_M.gguf', 'acestep-5Hz-lm-4B-BF16.gguf', 'vae-BF16.gguf'];
  const song = { title: 'Old ACE take', style: 'synthwave', lyrics: 'verse', ditModel: engine, generationParams: {
    synth_model: models[0], lm_model: models[1], vae: models[2],
    duration: 120, inference_steps: 8, seed: 1234, guidance_scale: 2.5,
  } } as Song;
  localStorage.setItem('studio.nativeMusicProfiles', JSON.stringify({ selected: { [engine]: 'native' }, settings: {} }));
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ engine, engine_installed: true,
    profiles: [{ id: 'native', label: 'XL Turbo', ready: true, total_bytes: 1, missing: [] }] })));
  act(() => root.render(panel({ musicEngine: engine, initialData: { song, timestamp: 1 } })));
  await flush();

  const generate = buttonNamed('create') as HTMLButtonElement;
  expect(chosenSet()).toBe('');
  expect(createHeld()).toBe(true);
  expect(host.textContent).toContain('Choose a profile to create a new take.');
  for (const model of models) expect(host.textContent).toContain(model);
  const duration = [...host.querySelectorAll('label')].find(label => label.textContent === 'Duration (seconds)')!.querySelector('input')!;
  expect(duration.value).toBe('120');

  chooseSet('native');
  expect(createHeld()).toBe(false);
  expect(host.textContent).not.toContain(models[0]);
  click(generate);
  expect(sent.at(-1)).toMatchObject({
    music_source: { kind: 'native', engine, model: 'native' },
    style: 'synthwave', lyrics: 'verse', duration_seconds: 120, steps: 8, seed: 1234,
    ace: { guidance_scale: 2.5 },
  });

  act(() => root.render(panel({ musicEngine: engine, initialData: { song, timestamp: 2 } })));
  await flush();
  expect(chosenSet()).toBe('');
  expect(host.textContent).toContain(models[0]);
  click(host.querySelector('button[aria-label="resetCreateForm"]')!);
  expect(chosenSet()).toBe('native');
  expect(host.textContent).not.toContain(models[0]);
  expect(duration.value).toBe('120');
  expect(field('textarea[aria-label="lyrics"]')!.value).toBe('');
  expect(sent).toHaveLength(1);
});

describe('an instrumental (#217)', () => {
  it('waits for the Instrumental LoRA and permits an ordinary request without it (#234)', async () => {
    const installed = await fetchAdapters();
    let finishLookup!: (result: typeof installed) => void;
    vi.mocked(fetchAdapters).mockReturnValueOnce(new Promise(resolve => { finishLookup = resolve; }));
    act(() => root.render(panel({})));
    await flush();
    type(field('textarea')!, 'calm folk, acoustic guitar');
    click(buttonNamed('cotOff')!);
    const instrumental = instrumentalSwitch()!;
    click(instrumental);
    click(buttonNamed('createInstrumental')!);
    await flush();
    expect(sent).toHaveLength(0);

    await act(async () => { finishLookup(installed); });
    click(buttonNamed('createInstrumental')!);
    await flush();
    expect(sent[0].adapters).toEqual([expect.objectContaining({ id: 'instrumental' })]);
    expect(sent[0].lyrics).toBe('[instrumental]');
    expect(sent[0].instrumental_only).toBe(true);

    click(instrumental);
    click(buttonNamed('create')!);
    await flush();
    expect(sent).toHaveLength(2);
    expect(sent[1].adapters).toBeUndefined();
    expect(sent[1].lyrics).toBe('');
    expect(sent[1].instrumental_only).toBeUndefined();
  });

  it('keeps the instrumental tags when the user removes the automatically selected adapter', async () => {
    act(() => root.render(panel({})));
    await flush();
    type(field('textarea')!, 'calm folk, acoustic guitar');
    click(buttonNamed('cotOff')!);
    click(instrumentalSwitch()!);
    await flush();
    act(() => { bridgeCommands.get('create_set')!({ fields: { adapters: [] } }); });
    click(buttonNamed('createInstrumental')!);
    await flush();
    expect(sent[0]).toMatchObject({ cot: 'off', instrumental_only: true, lyrics: '[instrumental]' });
    expect(sent[0]).not.toHaveProperty('adapters');
  });

  it.each([
    { settings: [] }, { settings: [{ name: 'instrumental', ar_scale: 0, nar_scale: 0.55 }] },
  ])('restores Instrumental mode without changing saved adapters $settings', async ({ settings }) => {
    const abc = 'X:1\nM:4/4\nL:1/16\nQ:1/4=96\nK:C\nV:Vocal\nz16|\nV:Ins\nC16|';
    const lyrics = '[Verse]\n\n[Outro]';
    const original = { title: 'Instrumental take', ditModel: 'yue2-cpp', style: 'Calm folk', lyrics,
      generationParams: { abc, cot: 'full', instrumental_only: true, adapters: settings, seed: 721, lm_seed: 721 },
    } as Song;
    instrumentalScore.mockImplementation(async score => ({ abc: score, moved: 0, trimmed: 0, dropped: 0 }));
    act(() => root.render(panel({ initialData: { song: original, timestamp: 1 } })));
    await flush();
    const restored = buttonNamed('createInstrumental');
    expect(restored).toBeDefined();
    click(restored!);
    await flush();
    expect(sent[0]).toMatchObject({ abc, lyrics, instrumental_only: true, seed: 721, lm_seed: 721 });
    if (settings.length) expect(sent[0].adapters).toEqual([{ id: 'instrumental', scales: { ar: 0, nar: 0.55 } }]);
    else expect(sent[0].adapters).toBeUndefined();
  });

  it.each([
    { settings: [{ name: 'yue2-instrumental', ar_scale: 1, nar_scale: 0 }], instrumental: true },
    { settings: [], instrumental: false },
  ])('only restores old section-only prompts as instrumental with the catalogued LoRA ($instrumental)', async ({ settings, instrumental }) => {
    const abc = 'X:1\nM:4/4\nL:1/16\nQ:1/4=96\nK:C\nV:Vocal\nz16|\nV:Ins\nC16|';
    const lyrics = '[Verse]\n\n[Chorus]';
    const song = { title: 'Old take', ditModel: 'yue2-cpp', style: 'Calm folk', lyrics,
      generationParams: { abc, cot: 'full', adapters: settings, seed: 721, lm_seed: 721 },
    } as Song;
    instrumentalScore.mockImplementation(async score => ({ abc: score, moved: 0, trimmed: 0, dropped: 0 }));
    act(() => root.render(panel({ initialData: { song, timestamp: 2 } })));
    await flush();
    expect(Boolean(buttonNamed('createInstrumental'))).toBe(instrumental);
    click(buttonNamed(instrumental ? 'createInstrumental' : 'create')!);
    await flush();
    expect(sent[0]).toMatchObject({ abc, lyrics, seed: 721, lm_seed: 721 });
    expect(sent[0].instrumental_only).toBe(instrumental ? true : undefined);
    if (instrumental) expect(sent[0].adapters).toEqual([{ id: 'yue2-instrumental', scales: { ar: 1, nar: 0 } }]);
    else expect(sent[0].adapters).toBeUndefined();
  });

  it('keeps a score written for one submission out of the form and writes a new one for the next', async () => {
    act(() => root.render(panel({})));
    await flush();
    type(field('textarea[aria-label="styleLabel"], textarea')!, 'calm folk, acoustic guitar');
    const instrumental = instrumentalSwitch();
    click(instrumental!);
    await flush();
    composeScore.mockResolvedValueOnce('X:1\nPLAN-A').mockResolvedValueOnce('X:1\nPLAN-B');
    instrumentalScore.mockImplementation(async (abc: string) => ({ abc: `${abc}\nINSTR`, moved: 0, trimmed: 0, dropped: 0 }));
    click(buttonNamed('createInstrumental')!);
    await flush();
    click(buttonNamed('createInstrumental')!);
    await flush();
    expect(sent.map(request => request.abc)).toEqual(['X:1\nPLAN-A\nINSTR', 'X:1\nPLAN-B\nINSTR']);
    expect(sent.map(request => request.lyrics)).toEqual(['[instrumental]', '[instrumental]']);
    expect(composeScore).toHaveBeenCalledTimes(2);
  });

  it('honours No score: no score is written and the request goes with cot off', async () => {
    act(() => root.render(panel({})));
    await flush();
    type(field('textarea')!, 'calm folk, acoustic guitar');
    click(instrumentalSwitch()!);
    await flush();
    click(buttonNamed('cotOff')!);
    click(buttonNamed('createInstrumental')!);
    await flush();
    expect(composeScore).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(sent[0].cot).toBe('off');
    expect(sent[0].abc).toBeUndefined();
    expect(sent[0].semantic_tokens).toBeUndefined();
  });
});

describe('selecting a second cover source', () => {
  describe('waiting for a style description', () => {
    const requests: {
      signal: AbortSignal;
      body: RequestInit['body'];
      reply: (response: Response) => void;
      fail: (reason: Error) => void;
    }[] = [];
    const describeButton = () => buttonNamed('describeByEar')!;
    const style = () => field('textarea[aria-label="styleCardTitle"]')!;
    const problem = () => host.querySelector('[role="alert"]');
    const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

    beforeEach(async () => {
      requests.length = 0;
      vi.mocked(fetch).mockImplementation(async (url, options) => {
        const path = String(url).split('?')[0];
        if (path.endsWith('/v1/score/check')) return Response.json({ problem: null });
        if (!path.endsWith('/describe-style')) return Response.json({});
        return new Promise<Response>((reply, fail) => {
          requests.push({ signal: options!.signal!, body: options!.body, reply, fail });
        });
      });
      const song = { id: 'cover', title: 'Cover', lyrics: '' } as Song;
      act(() => root.render(panel({ request: { id: 1, kind: 'transcribe', song, melodyOnly: true } })));
      await flush();
      type(style(), 'my style');
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    });
    afterEach(() => { vi.useRealTimers(); });

    it('releases Fast after five minutes even if fetch ignores abort and answers during the retry', async () => {
      click(describeButton());
      advance(299_999);
      expect(describeButton().disabled).toBe(true);
      expect(requests[0].signal.aborted).toBe(false);
      advance(1);
      expect(requests[0].signal.aborted).toBe(true);
      expect(describeButton().disabled).toBe(false);
      expect(buttonNamed('Stop waiting')).toBeUndefined();
      expect(problem()?.textContent).toContain('within 5 minutes');
      expect(style().value).toBe('my style');

      click(describeButton());
      await act(async () => requests[0].reply(Response.json({ style: 'late' })));
      expect(problem()).toBeNull();
      expect(style().value).toBe('my style');
      expect(describeButton().disabled).toBe(true);
      await act(async () => requests[1].reply(Response.json({ style: 'heard style' })));
      expect(style().value).toBe('heard style');
      expect(describeButton().disabled).toBe(false);
      advance(300_000);
      expect(problem()).toBeNull();
    });

    it('shares the eight-minute Detailed deadline between uploading a recording and reading JSON', async () => {
      vi.stubGlobal('URL', class extends URL {
        static createObjectURL() { return 'blob:recording'; }
        static revokeObjectURL() {}
      });
      const input = field('input[type="file"][accept*="audio/x-midi"]')!;
      Object.defineProperty(input, 'files', { value: [new File(['RIFF'], 'track.wav', { type: 'audio/wav' })] });
      await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
      await act(async () => { field('input[aria-label="describeByEarDetailed"]')!.click(); });
      click(describeButton());
      expect(requests[0].body).toBeInstanceOf(FormData);
      advance(300_000);
      let finish!: (body: unknown) => void;
      const response = new Response();
      vi.spyOn(response, 'json').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
      await act(async () => requests[0].reply(response));
      expect(response.json).toHaveBeenCalledOnce();
      advance(179_999);
      expect(describeButton().disabled).toBe(true);
      advance(1);
      expect(requests[0].signal.aborted).toBe(true);
      expect(problem()?.textContent).toContain('within 8 minutes');
      expect(describeButton().disabled).toBe(false);
      click(describeButton());
      await act(async () => finish({ style: 'late JSON' }));
      expect(style().value).toBe('my style');
      expect(describeButton().disabled).toBe(true);
      expect(problem()).toBeNull();
      await act(async () => requests[1].reply(Response.json({ style: 'detailed' })));
      expect(style().value).toBe('detailed');
    });

    it('stops waiting quietly, ignores a late failure and cancels the retry on unmount', async () => {
      const timeouts = vi.spyOn(window, 'setTimeout');
      const intervals = vi.spyOn(window, 'setInterval');
      const clearTimeout = vi.spyOn(window, 'clearTimeout');
      const clearInterval = vi.spyOn(window, 'clearInterval');
      const start = () => {
        timeouts.mockClear();
        intervals.mockClear();
        click(describeButton());
        const deadline = timeouts.mock.calls.findIndex(([, delay]) => delay === 300_000);
        const counter = intervals.mock.calls.findIndex(([, delay]) => delay === 1000);
        expect(deadline).toBeGreaterThanOrEqual(0);
        expect(counter).toBeGreaterThanOrEqual(0);
        return { deadline: timeouts.mock.results[deadline].value, counter: intervals.mock.results[counter].value };
      };
      try {
        expect(buttonNamed('Stop waiting')).toBeUndefined();
        const first = start();
        advance(60_000);
        click(buttonNamed('Stop waiting')!);
        expect(requests[0].signal.aborted).toBe(true);
        expect(clearTimeout).toHaveBeenCalledWith(first.deadline);
        expect(clearInterval).toHaveBeenCalledWith(first.counter);
        expect(buttonNamed('Stop waiting')).toBeUndefined();
        expect(describeButton().disabled).toBe(false);
        expect(problem()).toBeNull();
        const retry = start();
        await act(async () => requests[0].fail(new Error('late failure')));
        advance(240_000);
        expect(requests[1].signal.aborted).toBe(false);
        expect(describeButton().disabled).toBe(true);
        expect(style().value).toBe('my style');
        expect(problem()).toBeNull();
        expect(clearTimeout).not.toHaveBeenCalledWith(retry.deadline);
        expect(clearInterval).not.toHaveBeenCalledWith(retry.counter);
        act(() => root.render(null));
        expect(requests[1].signal.aborted).toBe(true);
        expect(clearTimeout).toHaveBeenCalledWith(retry.deadline);
        expect(clearInterval).toHaveBeenCalledWith(retry.counter);
      } finally {
        timeouts.mockRestore();
        intervals.mockRestore();
        clearTimeout.mockRestore();
        clearInterval.mockRestore();
      }
    });

    it('keeps the draft for empty or invalid results, preserves HTTP reasons and accepts a retry', async () => {
      for (const response of [Response.json({ style: '' }), Response.json({ style: '  \n ' }),
        Response.json({}), Response.json({ style: 42 }), new Response('not JSON')]) {
        click(describeButton());
        await act(async () => requests.at(-1)!.reply(response));
        expect(problem()?.textContent).toContain('no usable style description');
        expect(style().value).toBe('my style');
        expect(describeButton().disabled).toBe(false);
      }
      click(describeButton());
      await act(async () => requests.at(-1)!.reply(Response.json({ error: 'decoder failed' }, { status: 500 })));
      expect(problem()?.textContent).toContain('Could not describe the style by ear');
      click(buttonNamed('Details')!);
      expect(problem()?.textContent).toContain('decoder failed');
      expect(style().value).toBe('my style');
      click(describeButton());
      await act(async () => requests.at(-1)!.reply(Response.json({ style: 'folk' })));
      expect(problem()).toBeNull();
      expect(style().value).toBe('folk');
      expect(buttonNamed('Stop waiting')).toBeUndefined();
    });
  });

  it('keeps the edited style while a newer description is pending', async () => {
    const song = { id: 'cover', title: 'Cover', lyrics: '' } as Song;
    act(() => root.render(panel({ request: { id: 1, kind: 'transcribe', song, melodyOnly: true } })));
    await flush();
    const replies: ((response: Response) => void)[] = [];
    const signals: AbortSignal[] = [];
    vi.mocked(fetch).mockImplementation(async (url, options) => {
      if (!String(url).split('?')[0].endsWith('/describe-style')) return Response.json({});
      signals.push(options!.signal!);
      return new Promise(resolve => replies.push(resolve));
    });
    const button = buttonNamed('describeByEar')!;
    const style = field('textarea[aria-label="styleCardTitle"]')!;
    click(button);
    type(style, 'my edited style');
    expect(signals[0].aborted).toBe(true);
    click(button);
    await act(async () => replies[0](Response.json({ style: 'stale result' })));
    expect(style.value).toBe('my edited style');
    expect(button.disabled).toBe(true);
    await act(async () => replies[1](Response.json({ style: 'new result' })));
    expect(style.value).toBe('new result');
    expect(button.disabled).toBe(false);
  });

  it('keeps the second score when the first recording finishes last', async () => {
    const first = { id: 'a', title: 'A', lyrics: '' } as Song;
    const second = { id: 'b', title: 'B', lyrics: '' } as Song;
    let finishFirst!: (score: string) => void;
    transcribe.mockImplementationOnce(() => new Promise<string>(resolve => { finishFirst = resolve; }));
    act(() => root.render(panel({ request: { id: 1, kind: 'transcribe', song: first, melodyOnly: true } })));
    await flush();
    const firstSignal = transcribe.mock.calls[0][2] as AbortSignal;
    transcribe.mockResolvedValueOnce('X:2\nK:D\nD');
    act(() => root.render(panel({ request: { id: 2, kind: 'transcribe', song: second, melodyOnly: true } })));
    await flush();
    expect(firstSignal.aborted).toBe(true);
    await act(async () => finishFirst('X:1\nK:C\nC'));
    expect([...host.querySelectorAll('textarea')].map(area => area.value)).toContain('X:2\nK:D\nD');
  });
});

describe('incoming lyrics requests', () => {
  const text = 'Recognised words\nOn another line';
  const lyricsField = () => field('textarea[data-create-field="lyrics"]')!;
  const sendLyrics = (id: number) => act(() => root.render(panel({ request: { id, kind: 'lyrics', text } })));

  it('inserts into an empty field, unfolds it, and focuses it without asking', async () => {
    localStorage.setItem('studio.createFolded', JSON.stringify(['lyrics']));
    act(() => root.render(panel({})));
    expect(lyricsField()).toBeNull();

    sendLyrics(1);

    await vi.waitFor(() => expect(lyricsField()?.value).toBe(text));
    expect(document.activeElement).toBe(lyricsField());
    expect(buttonNamed('Replace')).toBeUndefined();
  });

  it('leaves words and instrumental mode on Cancel, then turns instrumental off on Replace', async () => {
    act(() => root.render(panel({})));
    type(lyricsField(), 'old words');
    click(instrumentalSwitch()!);
    await flush();

    sendLyrics(1);
    expect(host.textContent).toContain('Replace the lyrics?');
    expect(lyricsField().value).toBe('old words');
    expect(instrumentalSwitch()?.getAttribute('aria-checked')).toBe('true');
    click(buttonNamed('cancel')!);
    expect(host.textContent).not.toContain('Replace the lyrics?');
    expect(lyricsField().value).toBe('old words');
    expect(instrumentalSwitch()?.getAttribute('aria-checked')).toBe('true');

    sendLyrics(2);
    click(buttonNamed('Replace')!);
    expect(lyricsField().value).toBe(text);
    expect(instrumentalSwitch()?.getAttribute('aria-checked')).toBe('false');
  });

  it('treats lyrics containing only section tags as empty', () => {
    act(() => root.render(panel({})));
    type(lyricsField(), '[Verse]\n\n[Chorus]');

    sendLyrics(1);

    expect(lyricsField().value).toBe(text);
    expect(buttonNamed('Replace')).toBeUndefined();
  });

  it.each([200, 503])('imports ACE-Step lyrics without a profile (HTTP %i)', async status => {
    vi.mocked(fetch).mockImplementation(async url => url === '/v1/music/native/acestep-cpp/profiles'
      ? Response.json({ engine: 'acestep-cpp', engine_installed: true, profiles: [] }, { status })
      : Response.json({}));
    const send = (id: number) => act(() => root.render(panel({ musicEngine: 'acestep-cpp', request: { id, kind: 'lyrics', text } })));

    send(1);
    await flush();
    expect(lyricsField().value).toBe(text);
    expect(buttonNamed('Replace')).toBeUndefined();

    type(lyricsField(), 'existing words');
    send(2);
    expect(lyricsField().value).toBe('existing words');
    click(buttonNamed('Replace')!);
    expect(lyricsField().value).toBe(text);
  });

  it('asks for a model when a successful profile lookup finds no selected profile', async () => {
    vi.mocked(fetch).mockImplementation(async url => url === '/v1/music/native/hotstep/profiles'
      ? Response.json({ engine: 'hotstep', engine_installed: true, profiles: [] })
      : Response.json({}));
    localStorage.setItem('studio.createDraft', JSON.stringify({ lyrics: 'existing words' }));
    const toast = vi.fn();
    window.addEventListener('yue:toast', toast);
    try {
      act(() => root.render(panel({ musicEngine: 'hotstep', request: { id: 1, kind: 'lyrics', text } })));
      await flush();

      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ detail: {
        type: 'info', message: 'Select a model profile that supports lyrics, then use the text again.',
      } }));
      expect(lyricsField().value).toBe('existing words');
      expect(buttonNamed('Replace')).toBeUndefined();
    } finally {
      window.removeEventListener('yue:toast', toast);
    }
  });

  it.each([
    {
      engine: 'hotstep' as const, path: '/v1/music/native/hotstep/profiles', profile: 'hotstep-ace-step-1.5',
      catalogue: { profiles: [{ id: 'hotstep-ace-step-1.5', label: 'ACE-Step', ready: true, missing: [], total_bytes: 1 }] },
    },
    {
      engine: 'audio.cpp' as const, path: '/v1/music/audio-cpp/models', profile: 'minimax_music3',
      catalogue: { models: [{ id: 'minimax_music3', profile_id: 'quality-q8', quantization: 'Q8_0', ready: true, missing: [] }] },
    },
  ])('keeps imported lyrics pending until the $engine profile lookup succeeds on retry', async ({ engine, path, profile, catalogue }) => {
    const loadProfiles = vi.fn()
      .mockReturnValueOnce(Response.json({}, { status: 503 }))
      .mockReturnValueOnce(Response.json({ engine, engine_installed: true, ...catalogue }));
    vi.mocked(fetch).mockImplementation(async url => url === path ? loadProfiles() : Response.json({}));
    localStorage.setItem('studio.nativeMusicProfiles', JSON.stringify({ selected: { [engine]: profile } }));
    localStorage.setItem('studio.createDraft', JSON.stringify({ lyrics: 'existing words' }));
    const toast = vi.fn();
    window.addEventListener('yue:toast', toast);
    try {
      act(() => root.render(panel({ musicEngine: engine, request: { id: 1, kind: 'lyrics', text } })));
      await flush();
      expect(lyricsField().value).toBe('existing words');
      expect(buttonNamed('Replace')).toBeUndefined();

      const retry = buttonNamed('Retry');
      expect(retry).toBeDefined();
      click(retry!);
      await flush();

      expect(loadProfiles).toHaveBeenCalledTimes(2);
      expect(toast).not.toHaveBeenCalled();
      expect(host.textContent).toContain('Replace the lyrics?');
      click(buttonNamed('Replace')!);
      expect(lyricsField().value).toBe(text);
    } finally {
      window.removeEventListener('yue:toast', toast);
    }
  });

  it('preserves the draft and asks for a singing model when the lyrics card is absent', async () => {
    const model = 'magenta_realtime_2';
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ engine: 'audio.cpp', models: [
      { id: model, name: 'Magenta RealTime 2', profile_id: 'small-f16', quantization: 'F16', ready: true, missing: [] },
    ] })));
    const song = { title: 'Saved instrumental', ditModel: 'audio.cpp', style: 'jazz piano', lyrics: 'old words',
      generationParams: { music_source: { kind: 'audio_cpp', model } } } as Song;
    act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 1 } })));
    await flush();
    expect(lyricsField()).toBeNull();

    const toast = vi.fn();
    window.addEventListener('yue:toast', toast, { once: true });
    try {
      act(() => root.render(panel({ musicEngine: 'audio.cpp', request: { id: 1, kind: 'lyrics', text } })));
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ detail: {
        type: 'info', message: 'The chosen model does not sing words - pick a model with lyrics and use the text again.',
      } }));
      expect(buttonNamed('Replace')).toBeUndefined();
      act(() => root.render(panel({ musicEngine: 'local' })));
      expect(lyricsField().value).toBe('old words');
    } finally {
      window.removeEventListener('yue:toast', toast);
    }
  });

  it('waits for the selected native profile before using imported lyrics', async () => {
    let answerProfiles!: (response: Response) => void;
    const profiles = new Promise<Response>(resolve => { answerProfiles = resolve; });
    vi.mocked(fetch).mockImplementation(async url =>
      url === '/v1/music/native/hotstep/profiles' ? profiles : Response.json({}));
    localStorage.setItem('studio.createDraft', JSON.stringify({ lyrics: 'existing words' }));
    const toast = vi.fn();
    window.addEventListener('yue:toast', toast);
    try {
      act(() => root.render(panel({ musicEngine: 'hotstep', request: { id: 1, kind: 'lyrics', text } })));
      await flush();
      expect(host.textContent).not.toContain('Replace the lyrics?');
      expect(toast).not.toHaveBeenCalled();

      await act(async () => answerProfiles(Response.json({
        engine: 'hotstep', engine_installed: true,
        profiles: [{ id: 'stable-audio-3-medium', label: 'Stable Audio 3 Medium', recommended: true, ready: true, missing: [] }],
      })));
      expect(lyricsField()).toBeNull();
      expect(host.textContent).not.toContain('Replace the lyrics?');
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ detail: expect.objectContaining({
        type: 'info', message: expect.stringContaining('The chosen model does not sing words'),
      }) }));
    } finally {
      window.removeEventListener('yue:toast', toast);
    }
  });

  it.each(['writeLyrics', 'formatLyrics'])('does not apply a late %s response after an import', async action => {
    assistantAvailable = true;
    let answer!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { answer = resolve; });
    const path = action === 'writeLyrics' ? '/v1/assistant/write/stream' : '/v1/assistant/sections';
    vi.mocked(fetch).mockImplementation(async url => url === path ? pending : Response.json({}));
    act(() => root.render(panel({})));
    type(lyricsField(), 'old words');

    click(host.querySelector(`button[title="${action}"]`)!);
    expect(fetch).toHaveBeenCalledWith(path, expect.objectContaining({ method: 'POST' }));
    sendLyrics(1);
    click(buttonNamed('Replace')!);
    expect(lyricsField().value).toBe(text);

    const words = { lyrics: 'late assistant words' };
    await act(async () => answer(action === 'writeLyrics'
      ? new Response(`data: ${JSON.stringify({ draft: words })}\n\n`)
      : Response.json(words)));
    expect(lyricsField().value).toBe(text);
  });
});

describe('tool result navigation', () => {
  const song = (id: string) => ({ id, title: id, caption: '', lyrics: '', created_at: '2026-01-01', audio_path: `${id}.wav` });
  const showSong = (songId: string) => act(() => {
    window.dispatchEvent(new CustomEvent('yue:show-song', { detail: { songId } }));
  });

  beforeEach(async () => {
    window.history.replaceState({}, '', '/');
    const queries = await vi.importActual<typeof import('../services/studioQueries')>('../services/studioQueries');
    vi.mocked(useLibrarySongs).mockImplementation(queries.useLibrarySongs);
  });

  afterEach(() => {
    act(() => root.render(null));
    vi.mocked(useLibrarySongs).mockReset();
    queryClient.clear();
  });

  const openStudio = async (reply: (url: string, options?: RequestInit) => Response | Promise<Response> | undefined) => {
    vi.mocked(fetch).mockImplementation(async (url, options) => {
      if (typeof url === 'string') {
        const response = reply(url, options);
        if (response) return response;
        if (url === '/v1/library/playlists') return Response.json([]);
        if (url === '/v1/music/jobs' || url === '/v1/music/jobs/ended') return Response.json([]);
        if (url === '/v1/mic') return Response.json({ recording: false });
        if (/^\/v1\/library\/songs\/[^/]+\/stems$/.test(url)) return Response.json({ stems: [] });
        if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
        if (url.startsWith('/v1/hub/state?')) return Response.json({ items: [], telemetry: { enabled: false, acknowledged: true } });
        if (url === '/setup/update') return Response.json({ plan: { show: false, updated: [], added: [] } });
      }
      return Response.json({});
    });
    const { default: App } = await import('../App');
    act(() => root.render(<AuthProvider><ResponsiveProvider><App /></ResponsiveProvider></AuthProvider>));
    await act(async () => vi.waitFor(() => expect(librarySongsNow()).toBeDefined()));
  };

  it('refreshes the shared songs list before revealing a result missing from it', async () => {
    const result = song('restored-track');
    const reads = vi.fn().mockReturnValueOnce(Response.json([])).mockReturnValueOnce(Response.json([result]));
    await openStudio(url => url === '/v1/library/songs' ? reads() : url.endsWith(`/${result.id}`) ? Response.json(result) : undefined);
    expect(librarySongsNow()).toEqual([]);
    const reveal = vi.fn(() => librarySongsNow()?.map(entry => entry.id));
    window.addEventListener('yue:library-reveal', reveal);
    try {
      showSong(result.id);
      await flush();
      expect(reads).toHaveBeenCalledTimes(2);
      expect(reveal.mock.results.map(reply => reply.value)).toEqual([[result.id]]);
      expect(host.querySelector(`[data-mcp-context="song ${result.id}: ${result.title}"]`)).not.toBeNull();
    } finally {
      window.removeEventListener('yue:library-reveal', reveal);
    }
  });

  it('opens the details without revealing a row when refreshing the songs list fails', async () => {
    const result = song('details-only-track');
    const reads = vi.fn().mockReturnValueOnce(Response.json([])).mockImplementation(() => new Response(null, { status: 503 }));
    await openStudio(url => url === '/v1/library/songs' ? reads() : url.endsWith(`/${result.id}`) ? Response.json(result) : undefined);
    const reveal = vi.fn();
    window.addEventListener('yue:library-reveal', reveal);
    try {
      showSong(result.id);
      await flush();
      expect([...host.querySelectorAll('h2')].some(heading => heading.textContent === result.title)).toBe(true);
      expect(host.textContent).toContain('Could not load the songs');
      expect(host.textContent).toContain('Native library request failed (503)');
      expect(host.textContent).not.toContain('Could not load the songs: Native library');
      expect(librarySongsNow()).toEqual([]);
      expect(reveal).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('yue:library-reveal', reveal);
    }
  });

  it('ignores an older lookup that answers after the newer song was selected', async () => {
    const older = song('older-track');
    const newer = song('newer-track');
    let answerOlder!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { answerOlder = resolve; });
    await openStudio(url => {
      if (url === '/v1/library/songs') return Response.json([older, newer]);
      if (url.endsWith(`/${older.id}`)) return pending;
      if (url.endsWith(`/${newer.id}`)) return Response.json(newer);
    });
    const reveal = vi.fn((event: Event) => (event as CustomEvent<{ songId: string }>).detail.songId);
    window.addEventListener('yue:library-reveal', reveal);
    try {
      showSong(older.id);
      showSong(newer.id);
      await vi.waitFor(async () => {
        await flush();
        expect(reveal).toHaveBeenCalledTimes(1);
      });
      await act(async () => answerOlder(Response.json(older)));
      expect(reveal.mock.results.map(reply => reply.value)).toEqual([newer.id]);
      expect(host.querySelector(`[data-mcp-context="song ${newer.id}: ${newer.title}"]`)?.classList.contains('bg-zinc-100')).toBe(true);
    } finally {
      window.removeEventListener('yue:library-reveal', reveal);
    }
  });

  it('returns to the transcript once after Create cancels replacement, then resumes normal tool selection', async () => {
    const other = song('other-track');
    const source = song('recognised-track');
    const transcript = 'Words from the recognised track';
    localStorage.setItem('studio.createDraft', JSON.stringify({ lyrics: 'existing words' }));
    await openStudio(url => {
      if (url === '/v1/library/songs') return Response.json([other, source]);
      if (url === '/v1/karaoke/status') return Response.json({ provider: 'parakeet' });
      if (url === '/v1/separation/status') return Response.json({ engine: 'roformer', model: { installed: true }, ready: true, stems: [] });
      if (url === '/v1/lyrics/recognise') return Response.json({ text: transcript, source: 'vocals' });
    });
    const navigate = (view: 'create' | 'tools') => act(() => { bridgeCommands.get('navigate')!({ view }); });
    const recogniseTool = () => [...host.querySelectorAll('nav button')].find(button => button.textContent?.includes('Recognise text'))!;
    act(() => window.dispatchEvent(new CustomEvent('yue:open-stems', { detail: { songId: other.id, tool: 'stems' } })));
    await flush();
    click(recogniseTool());
    pickSong('Track', source.title);
    await vi.waitFor(async () => {
      await flush();
      expect(buttonNamed('Recognise text')?.disabled).toBe(false);
    });
    click(buttonNamed('Recognise text')!);
    await flush();
    expect(field('textarea[readonly]')?.value).toBe(transcript);

    click(buttonNamed('Use as lyrics')!);
    expect(host.textContent).toContain('Replace the lyrics?');
    click(buttonNamed('cancel')!);
    expect(field('textarea[data-create-field="lyrics"]')?.value).toBe('existing words');
    navigate('tools');
    await flush();
    expect(field('textarea[readonly]')?.value).toBe(transcript);
    expect(fetch).toHaveBeenCalledWith('/v1/lyrics/recognise', expect.objectContaining({ body: JSON.stringify({ song_id: source.id }) }));

    navigate('create');
    navigate('tools');
    await flush();
    expect(host.querySelector('main[aria-label="stemsTitle"]')).not.toBeNull();
    expect(field('textarea[readonly]')).toBeNull();
  });

  it.each(['stems', 'midi'])('opens explicit %s for the chosen track instead of returning to the transcript', async tool => {
    const source = song('recognised-track');
    const other = song('other-track');
    await openStudio(url => {
      if (url === '/v1/library/songs') return Response.json([source, other]);
      if (url === '/v1/separation/status') return Response.json({ engine: 'roformer', model: { installed: true }, ready: true, stems: [] });
      if (url === '/v1/midi') return Response.json({ sizes: [] });
      if (url === `/v1/library/songs/${other.id}/midi`) return Response.json(null);
    });

    act(() => window.dispatchEvent(new CustomEvent('yue:use-lyrics', {
      detail: { songId: source.id, text: 'Words from the recognised track' },
    })));
    act(() => window.dispatchEvent(new CustomEvent('yue:open-stems', { detail: { songId: other.id, tool } })));
    await flush();

    expect(host.querySelector(`main[aria-label="${tool}Title"]`)).not.toBeNull();
    expect(listField('Track')?.value).toBe(other.title);
  });

  it('restores the source transcript when browser Back opens the Recognise route from Library', async () => {
    const other = song('other-track');
    const source = song('recognised-track');
    const transcript = 'Words from the recognised track';
    const recognise = vi.fn(() => Response.json({ text: transcript, source: 'vocals' }));
    await openStudio(url => {
      if (url === '/v1/library/songs') return Response.json([other, source]);
      if (url === '/v1/karaoke/status') return Response.json({ provider: 'parakeet' });
      if (url === '/v1/separation/status') return Response.json({ engine: 'roformer', model: { installed: true }, ready: true, stems: [] });
      if (url === '/v1/lyrics/recognise') return recognise();
    });

    act(() => window.dispatchEvent(new CustomEvent('yue:open-stems', { detail: { songId: other.id, tool: 'recognise' } })));
    await flush();
    pickSong('Track', source.title);
    await vi.waitFor(async () => {
      await flush();
      expect(buttonNamed('Recognise text')?.disabled).toBe(false);
    });
    click(buttonNamed('Recognise text')!);
    await flush();
    expect(field('textarea[readonly]')?.value).toBe(transcript);
    click(buttonNamed('Use as lyrics')!);
    expect(window.location.pathname).toBe('/tools/recognise');

    click(host.querySelector('button[title="library"]')!);
    expect(window.location.pathname).toBe('/library');
    await act(async () => {
      const popped = new Promise<void>(resolve => window.addEventListener('popstate', () => resolve(), { once: true }));
      window.history.back();
      await popped;
    });

    expect(window.location.pathname).toBe('/tools/recognise');
    expect(listField('Track')?.value).toBe(source.title);
    expect(field('textarea[readonly]')?.value).toBe(transcript);
    expect(recognise).toHaveBeenCalledTimes(1);
  });

  it('restores each Recognise entry on Back and Forward after using lyrics from a newer visit', async () => {
    const first = song('first-recognise-visit');
    const second = song('second-recognise-visit');
    await openStudio((url, options) => {
      if (url === '/v1/library/songs') return Response.json([first, second]);
      if (url === '/v1/karaoke/status') return Response.json({ provider: 'parakeet' });
      if (url === '/v1/separation/status') return Response.json({ engine: 'roformer', model: { installed: true }, ready: true, stems: [] });
      if (url === '/v1/lyrics/recognise') {
        return Response.json({ text: `Lyrics of ${JSON.parse(options!.body as string).song_id}`, source: 'vocals' });
      }
    });
    const openRecognise = () => click([...host.querySelectorAll('nav button')].find(button => button.textContent?.includes('Recognise text'))!);
    const recognise = async (source: typeof first) => {
      await act(async () => vi.waitFor(() => expect(buttonNamed('Recognise text')?.disabled).toBe(false)));
      click(buttonNamed('Recognise text')!);
      await flush();
      expect(field('textarea[readonly]')?.value).toBe(`Lyrics of ${source.id}`);
    };
    const traverse = (direction: 'back' | 'forward') => act(async () => {
      const popped = new Promise<void>(resolve => window.addEventListener('popstate', () => resolve(), { once: true }));
      window.history[direction]();
      await popped;
    });

    act(() => window.dispatchEvent(new CustomEvent('yue:open-stems', { detail: first.id })));
    await flush();
    openRecognise();
    await recognise(first);
    click(host.querySelector('button[title="library"]')!);
    click(host.querySelector('button[title="studioTools"]')!);
    await flush();
    openRecognise();
    pickSong('Track', second.title);
    await recognise(second);
    click(buttonNamed('Use as lyrics')!);

    await traverse('back');
    expect(window.location.pathname).toBe('/library');
    await traverse('back');
    expect(listField('Track')?.value).toBe(first.title);
    expect(field('textarea[readonly]')?.value).toBe(`Lyrics of ${first.id}`);
    await traverse('forward');
    await traverse('forward');
    expect(listField('Track')?.value).toBe(second.title);
    expect(field('textarea[readonly]')?.value).toBe(`Lyrics of ${second.id}`);
  });

  it('retains the active version and chosen speed when Repeat All loops a single queued track', async () => {
    localStorage.setItem('player.repeat', 'all');
    const original = {
      ...song('versioned-queue-track'), updated_at: '2026-01-01T12:00:00Z',
      metadata: { audio_versions: [{ id: 'processed', label: 'Processed take' }], active_version: 'original' },
    };
    const processed = { ...original, metadata: { ...original.metadata, active_version: 'processed' } };
    let active = original;
    const audio = new Audio();
    const load = vi.spyOn(audio, 'load').mockImplementation(() => undefined);
    const play = vi.spyOn(audio, 'play').mockResolvedValue(undefined);
    vi.stubGlobal('Audio', class { constructor() { return audio; } });
    await openStudio(url => {
      if (url === '/v1/library/songs') return Response.json([active]);
      if (url.endsWith(`/${original.id}/version`)) {
        active = processed;
        return Response.json(processed);
      }
      if (url.endsWith(`/${original.id}`)) return Response.json(active);
    });
    act(() => { bridgeCommands.get('player_play')!({ song_ids: [original.id] }); });
    showSong(original.id);
    await flush();
    click(buttonNamed('Processed take')!);
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    click(host.querySelector('button[aria-label="speedPitchTitle"]')!);
    click(buttonNamed('1.5x')!);
    expect(audio.playbackRate).toBe(1.5);

    play.mockClear();
    audio.currentTime = 10;
    act(() => audio.dispatchEvent(new Event('ended')));
    expect(load).toHaveBeenCalledTimes(2);
    expect(audio.playbackRate).toBe(1.5);
    expect(audio.currentTime).toBe(0);
    expect(play).toHaveBeenCalledOnce();
  });

  it.each(['all', 'one'].flatMap(repeat => [
    { repeat, outcome: 'rejected retry', status: 200 },
    { repeat, outcome: 'successful retry', status: 200 },
    { repeat, outcome: 'missing original', status: 404 },
  ]))('handles rejected queued restarts in repeat $repeat mode: $outcome', async ({ repeat, outcome, status }) => {
    localStorage.setItem('player.repeat', repeat);
    const track = song('restart-track');
    const audio = new Audio();
    const load = vi.spyOn(audio, 'load').mockImplementation(() => undefined);
    const play = vi.spyOn(audio, 'play').mockResolvedValue(undefined);
    vi.stubGlobal('Audio', class { constructor() { return audio; } });
    await openStudio((url, options) => {
      if (options?.method === 'HEAD') return new Response(null, { status });
      if (url === '/v1/library/songs') return Response.json([track]);
    });
    act(() => { bridgeCommands.get('player_play')!({ song_ids: [track.id] }); });
    expect(play).toHaveBeenCalledOnce();
    const source = audio.src;
    expect(new URL(source).pathname).toBe(`/v1/library/media/${track.id}`);
    const heads = () => vi.mocked(fetch).mock.calls.filter(([, options]) => options?.method === 'HEAD');

    const reportError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      play.mockRejectedValueOnce(new DOMException('Interrupted start', 'AbortError'));
      act(() => audio.dispatchEvent(new Event('ended')));
      await flush();
      expect(play).toHaveBeenCalledTimes(2);
      expect(bridgeCommands.get('player_state')!({})).toMatchObject({ playing: true });
      expect(reportError).not.toHaveBeenCalled();
      expect(heads()).toHaveLength(0);

      const failure = new DOMException('Unsupported audio', 'NotSupportedError');
      const retryFailure = new DOMException('Unsupported after reload', 'NotSupportedError');
      play.mockRejectedValueOnce(failure);
      if (outcome === 'rejected retry') play.mockRejectedValueOnce(retryFailure);
      act(() => audio.dispatchEvent(new Event('ended')));
      await flush();
      expect(heads()).toEqual([[source, expect.objectContaining({ method: 'HEAD', cache: 'no-store' })]]);
      expect(load).toHaveBeenCalledTimes(status === 404 ? 1 : 2);
      expect(play).toHaveBeenCalledTimes(status === 404 ? 3 : 4);
      if (outcome === 'successful retry') {
        expect(bridgeCommands.get('player_state')!({})).toMatchObject({ playing: true });
        expect(reportError).not.toHaveBeenCalled();
        return;
      }
      expect(bridgeCommands.get('player_state')!({})).toMatchObject({ playing: false });
      expect(reportError).toHaveBeenCalledOnce();
      expect(reportError).toHaveBeenCalledWith('Playback failed:', status === 404 ? failure : retryFailure);
    } finally {
      reportError.mockRestore();
    }
  });

  it('keeps the newer recognition when an older run finishes after its Tools screen unmounts', async () => {
    const source = song('recognition-race-track');
    let finishOlder!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finishOlder = resolve; });
    const recognise = vi.fn().mockReturnValueOnce(pending).mockReturnValueOnce(Response.json({ text: 'Newer words', source: 'vocals' }));
    await openStudio(url => {
      if (url === '/v1/library/songs') return Response.json([source]);
      if (url === '/v1/karaoke/status') return Response.json({ provider: 'parakeet' });
      if (url === '/v1/separation/status') return Response.json({ engine: 'roformer', model: { installed: true }, ready: true, stems: [] });
      if (url === '/v1/lyrics/recognise') return recognise();
    });
    const openRecognise = async () => {
      act(() => window.dispatchEvent(new CustomEvent('yue:open-stems', { detail: { songId: source.id, tool: 'recognise' } })));
      await vi.waitFor(async () => {
        await flush();
        expect(buttonNamed('Recognise text')?.disabled).toBe(false);
      });
    };
    const leaveTools = () => act(() => { bridgeCommands.get('navigate')!({ view: 'create' }); });
    await openRecognise();
    click(buttonNamed('Recognise text')!);
    leaveTools();
    await openRecognise();
    click(buttonNamed('Recognise text')!);
    await flush();
    expect(recognise).toHaveBeenCalledTimes(2);
    expect(field('textarea[readonly]')?.value).toBe('Newer words');

    await act(async () => finishOlder(Response.json({ text: 'Older words', source: 'vocals' })));
    leaveTools();
    await openRecognise();
    expect(field('textarea[readonly]')?.value).toBe('Newer words');
  });
});

describe('lyrics from a cover recording', () => {
  const sourceButton = () => host.querySelector<HTMLButtonElement>('button[title="recogniseFromSourceHint"]')!;
  const lyricsBox = () => field('textarea[aria-label="lyrics"]')!;
  const requests = () => vi.mocked(fetch).mock.calls
    .filter(([url]) => url === '/v1/lyrics/recognise')
    .map(([, options]) => JSON.parse(options!.body as string));
  const respond = (reply: (body: RequestInit) => Promise<Response>) =>
    vi.mocked(fetch).mockImplementation(async (url, options) =>
      url === '/v1/lyrics/recognise' ? reply(options!) : Response.json({}));
  const cover = async (id: number, songId = 'cover') => {
    const song = { id: songId, title: songId, lyrics: '' } as Song;
    act(() => root.render(panel({ request: { id, kind: 'transcribe', song, melodyOnly: true } })));
    await flush();
  };
  const confirm = () => click([...host.querySelectorAll('button')].find(
    button => button.textContent === 'recogniseFromSource' && button !== sourceButton(),
  )!);

  it('asks before replacing text, allows refusal, and reports a recogniser refusal', async () => {
    await cover(7);
    type(lyricsBox(), 'Words already in the form');
    respond(async () => Response.json({ error: 'karaoke.no-recogniser' }, { status: 409 }));
    click(sourceButton());
    expect(requests()).toEqual([]);
    click([...host.querySelectorAll('button')].find(button => button.textContent === 'cancel')!);
    expect(requests()).toEqual([]);
    expect(lyricsBox().value).toBe('Words already in the form');

    click(sourceButton());
    confirm();
    await flush();
    expect(requests()).toEqual([{ song_id: 'cover' }]);
    expect(lyricsBox().value).toBe('Words already in the form');
    expect(host.textContent).toContain('karaokeNoRecogniser');

    respond(async () => Response.json({ text: 'Words from the library recording', source: 'vocals' }));
    click(sourceButton());
    confirm();
    await flush();
    expect(lyricsBox().value).toBe('Words from the library recording');
    expect(host.textContent).not.toContain(toolResultStrings.en.heardFromMix);
  });

  it('says beside the button that the words were heard from the full mix, until another source is chosen', async () => {
    await cover(21, 'mixed');
    respond(async () => Response.json({ text: 'Words from the mix', source: 'mix' }));
    click(sourceButton());
    await flush();
    expect(lyricsBox().value).toBe('Words from the mix');
    expect(host.textContent).toContain(toolResultStrings.en.heardFromMix);

    await cover(22, 'another');
    expect(host.textContent).not.toContain(toolResultStrings.en.heardFromMix);
  });

  it('reports a recogniser answer that does not say what it heard the words from', async () => {
    await cover(23, 'nameless');
    respond(async () => Response.json({ text: 'Words of unknown origin' }));
    click(sourceButton());
    await flush();
    expect(lyricsBox().value).toBe('');
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('dismisses a pending replacement confirmation when the source changes', async () => {
    await cover(12, 'first');
    type(lyricsBox(), 'Words already in the form');
    click(sourceButton());
    expect(host.textContent).toContain('recogniseFromSourceReplace');

    await cover(13, 'second');
    expect(host.textContent).not.toContain('recogniseFromSourceReplace');
    expect(requests()).toEqual([]);
  });

  it('imports the chosen audio file into the library and recognises it instead of the previous track', async () => {
    await cover(8);
    vi.mocked(fetch).mockImplementation(async url => {
      if (url === '/v1/library/import') return Response.json({ id: 'imported', title: 'singing' });
      if (url === '/v1/lyrics/recognise') return Response.json({ text: 'Words from the file', source: 'vocals' });
      return Response.json({});
    });
    click(host.querySelector<HTMLButtonElement>('[role="radiogroup"] button[data-value="file"]')!);
    const file = new File(['RIFF'], 'singing.wav', { type: 'audio/wav' });
    const input = host.querySelector<HTMLInputElement>('input[type="file"][accept*=".wav"]')!;
    act(() => {
      Object.defineProperty(input, 'files', { value: [file], configurable: true });
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => url === '/v1/library/import')).toBe(true);
    click(sourceButton());
    await flush();
    expect(requests()).toEqual([{ song_id: 'imported' }]);
    expect(lyricsBox().value).toBe('Words from the file');
  });

  it('recognises a new source while the abandoned request finishes later', async () => {
    const replies: ((response: Response) => void)[] = [];
    respond(async () => new Promise(resolve => replies.push(resolve)));
    await cover(9, 'first');
    click(sourceButton());
    expect(sourceButton().disabled).toBe(true);

    await cover(10, 'second');
    expect(sourceButton().disabled).toBe(false);
    click(sourceButton());
    expect(requests()).toEqual([{ song_id: 'first' }, { song_id: 'second' }]);
    await act(async () => replies[0](Response.json({ error: 'karaoke.no-recogniser' }, { status: 409 })));
    expect(host.textContent).not.toContain('karaokeNoRecogniser');
    expect(sourceButton().disabled).toBe(true);
    await act(async () => replies[1](Response.json({ text: 'Second recording', source: 'vocals' })));
    expect(lyricsBox().value).toBe('Second recording');
  });

  it('keeps text edited while recognition is running', async () => {
    await cover(11);
    let finish!: (reply: Response) => void;
    respond(async () => new Promise(resolve => { finish = resolve; }));
    click(sourceButton());
    expect(requests()).toEqual([{ song_id: 'cover' }]);
    type(lyricsBox(), 'my newer lyrics');
    expect(sourceButton().disabled).toBe(false);
    await act(async () => finish(Response.json({ text: 'older recognition result', source: 'vocals' })));
    expect(lyricsBox().value).toBe('my newer lyrics');
    expect(sourceButton().disabled).toBe(false);
  });
});


describe('Reuse prompt (#216)', () => {
  const song = { id: 's', title: 'Song', style: 'pop', lyrics: '[verse]\nfirst words', generationParams: {} } as unknown as Song;

  it('keeps lyrics edited after a Reuse when Create is hidden and shown again; a new Reuse loads the song', async () => {
    act(() => root.render(panel({ initialData: { song, timestamp: 1 } })));
    await flush();
    const lyrics = () => [...host.querySelectorAll('textarea')].find(area => area.value.includes('words'));
    expect(lyrics()?.value).toContain('first words');
    type(lyrics()!, '[verse]\nedited words');
    act(() => root.render(panel({ initialData: { song, timestamp: 1 }, visible: false })));
    await flush();
    act(() => root.render(panel({ initialData: { song, timestamp: 1 } })));
    await flush();
    expect(lyrics()?.value).toContain('edited words');
    act(() => root.render(panel({ initialData: { song, timestamp: 2 } })));
    await flush();
    expect(lyrics()?.value).toContain('first words');
  });
});

describe('Describe by ear quality', () => {
  it('uses Fast for cover songs by default and switches to Detailed only when requested', async () => {
    const requests: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (resource: string, options?: RequestInit) => {
      const uri = String(resource);
      requests.push(uri);
      if (uri.includes('/describe-style/runtime')) {
        return new Response(JSON.stringify({
          device: 'GPU', reason: 'gpu', seconds: uri.includes('detailed') ? 60 : 20,
          model: 'moss-lm-q8_0.gguf', quality: uri.includes('detailed') ? 'detailed' : 'fast',
          installed: true, fast_model_installed: false,
        }), { status: 200 });
      }
      if (uri.includes('/describe-style')) {
        expect(options?.method).toBe('POST');
        return new Response(JSON.stringify({ style: 'heard style' }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }));
    const song = { id: 'song-1', title: 'A song', style: '', lyrics: '', audioUrl: '/media/song-1' } as unknown as Song;
    act(() => root.render(panel({ request: { id: 2, kind: 'midi', song } })));
    await flush();
    expect(host.querySelector('input[aria-label="describeByEarDetailed"]')).not.toBeNull();
    click(buttonNamed('describeByEar')!);
    await flush();
    expect(requests).toContain('/v1/library/songs/song-1/describe-style?quality=fast');

    click(host.querySelector('input[aria-label="describeByEarDetailed"]')!);
    await flush();
    click(buttonNamed('describeByEar')!);
    await flush();
    expect(requests).toContain('/v1/library/songs/song-1/describe-style?quality=detailed');
  });
});




describe('OpenRouter music creation', () => {
  const catalog = () => Response.json({ models: [
    { id: 'test/music', name: 'Music test model', capabilities: ['music_generation'], supported_parameters: ['seed'] },
    { id: 'test/asr', name: 'Speech-only test model', capabilities: ['speech_to_text'] },
  ] });
  const select = (label: string) => listField(label)!;
  const create = () => [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'create')!;

  it('submits the selected music model without local weights and preserves local settings when switching back', async () => {
    ready = false;
    configured = true;
    localStorage.setItem('studio.createSettings', JSON.stringify({ steps: '47' }));
    vi.mocked(fetch).mockImplementation(async url =>
      String(url) === '/v1/openrouter/catalog' ? catalog() : Response.json({}));
    const engineChange = vi.fn();
    act(() => root.render(panel({ musicEngine: 'local', onMusicEngineChange: engineChange })));
    await flush();
    expect(buttonNamed('Install local models')).toBeUndefined();
    expect(host.textContent).not.toContain('Speech-only test model');
    pickModel('Music test model');
    expect(engineChange).toHaveBeenCalledWith('openrouter');

    act(() => root.render(panel({ musicEngine: 'openrouter', onMusicEngineChange: engineChange })));
    await flush();
    expect(modelPill().textContent).toContain('Music test model');
    expect(localStorage.getItem('yue:openrouter-music-model')).toBe('test/music');
    type(field('textarea[aria-label="styleCardTitle"]')!, 'ambient soul, soft piano');
    click(create());
    expect(sent).toEqual([{ style: 'ambient soul, soft piano', lyrics: '', music_source: { kind: 'openrouter', model: 'test/music' } }]);

    ready = true;
    act(() => root.render(panel({ musicEngine: 'local', onMusicEngineChange: engineChange })));
    await flush();
    click(create());
    expect(sent[1]).toMatchObject({ music_source: { kind: 'local' }, style: 'ambient soul, soft piano', steps: 47 });
  });

  it('uses advertised OpenRouter controls and keeps separate drafts when switching models', async () => {
    configured = true;
    const modelA = { id: 'test/a', name: 'A', capabilities: ['music_generation'], supported_parameters: ['seed', 'temperature', 'response_format'] };
    const modelB = { id: 'test/b', name: 'B', capabilities: ['music_generation'], supported_parameters: ['top_p', 'max_tokens'] };
    vi.mocked(fetch).mockImplementation(async url =>
      String(url) === '/v1/openrouter/catalog' ? Response.json({ models: [modelA, modelB] }) : Response.json({}));
    act(() => root.render(panel({ musicEngine: 'openrouter', onMusicEngineChange: vi.fn() })));
    await flush();
    const option = (name: string) => field(`input[aria-label="lmProvider.${name}"]`);
    const value = (name: string) => (option(name) as HTMLInputElement).value;
    pickModel('A');
    await flush();
    type(option('seed')!, '0');
    type(option('temperature')!, '0.7');
    expect(option('topP')).toBeFalsy();
    expect(option('response_format')).toBeFalsy();

    pickModel('B');
    await flush();
    expect(option('seed')).toBeFalsy();
    type(option('topP')!, '0.8');
    type(option('maxTokens')!, '4096');
    pickModel('A');
    await flush();
    expect(value('seed')).toBe('0');
    expect(value('temperature')).toBe('0.7');
    type(field('textarea[aria-label="styleCardTitle"]')!, 'ambient soul');
    click(create());
    expect(sent[0]).toMatchObject({ music_source: { kind: 'openrouter', model: 'test/a' }, openrouter: { seed: 0, temperature: 0.7 } });
    expect(sent[0].openrouter).toEqual({ seed: 0, temperature: 0.7 });

    pickModel('B');
    await flush();
    expect(value('topP')).toBe('0.8');
    expect(value('maxTokens')).toBe('4096');
    type(option('topP')!, '1.5');
    expect(createHeld()).toBe(true);
    type(option('topP')!, '0.8');
    click(create());
    expect(sent[1].openrouter).toEqual({ top_p: 0.8, max_tokens: 4096 });
  });

  it('reuses the saved cloud model and requires a new choice when that model disappears', async () => {
    configured = true;
    vi.mocked(fetch).mockImplementation(async url =>
      String(url) === '/v1/openrouter/catalog' ? catalog() : Response.json({}));
    const song = { ditModel: 'openrouter', title: 'Take', style: 'piano', lyrics: 'verse',
      generationParams: { model: 'test/music' } } as Song;
    const show = (song: Song, timestamp: number) => act(() => root.render(panel({
      musicEngine: 'openrouter', initialData: { song, timestamp },
    })));
    show(song, 1);
    await flush();
    expect(select('OpenRouter music model').value).toBe('Music test model');
    expect(sent).toHaveLength(0);
    click(create());
    expect(sent[0]).toMatchObject({ style: 'piano', lyrics: 'verse', music_source: { model: 'test/music' } });
    show({ ...song, generationParams: { model: 'test/music', request: { openrouter: { seed: 81 } } } }, 2);
    await flush();
    expect((field('input[aria-label="lmProvider.seed"]') as HTMLInputElement).value).toBe('81');
    click(create());
    expect(sent[1].openrouter).toEqual({ seed: 81 });
    show({ ...song, generationParams: { model: 'retired/model' } }, 3);
    await flush();
    expect(select('OpenRouter music model').value).toBe('Select a model');
    expect(createHeld()).toBe(true);
  });

  it('reports missing credentials, catalogue errors and an empty refreshed catalogue', async () => {
    const engineChange = vi.fn();
    act(() => root.render(panel({ musicEngine: 'openrouter', onMusicEngineChange: engineChange })));
    await flush();
    expect(buttonNamed('Open cloud settings')).toBeDefined();
    expect(createHeld()).toBe(true);
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url) === '/v1/openrouter/catalog')).toBe(false);

    configured = true;
    vi.mocked(fetch).mockImplementation(async url =>
      String(url) === '/v1/openrouter/catalog' ? Response.json({ error: 'offline' }, { status: 503 }) : Response.json({ models: [] }));
    act(() => root.render(panel({ musicEngine: 'openrouter', onMusicEngineChange: engineChange })));
    await flush();
    expect(host.textContent).toContain('Could not load the OpenRouter music models');
    click(buttonNamed('Refresh models')!);
    await flush();
    expect(vi.mocked(fetch)).toHaveBeenCalledWith('/v1/openrouter/catalog/refresh', expect.objectContaining({ method: 'POST' }));
    expect(host.textContent).toContain('No OpenRouter music models are available.');
    expect(createHeld()).toBe(true);
  });
});

it.each([
  {
    id: 'minimax_h3', name: 'MiniMax-H3', profile_id: 'minimax_h3_q4_k', quantization: 'Q4_K',
    package_url: 'https://huggingface.co/audio-cpp/audio.cpp-gguf/tree/test/MiniMax-H3-Q4-GGUF',
    license_url: 'https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE',
    model_directory: 'audiocpp/models/MiniMax-H3-Q4-GGUF', file: 'dit.gguf', missing_bytes: 32_443_213_394, size: '30.22 GiB',
  },
  {
    id: 'magenta_realtime_2', name: 'Magenta RealTime 2', profile_id: 'small-f16', quantization: 'F16',
    package_url: 'https://huggingface.co/audio-cpp/Magenta-RealTime-2-GGUF/blob/16ebc99233e394fdb673ca1de94f1c81b560b5a0/magenta-rt2-small-f16.gguf',
    license_url: 'https://huggingface.co/google/magenta-realtime-2#terms-of-use',
    model_directory: 'audiocpp/models/magenta_realtime_2', file: 'magenta-rt2-small-f16.gguf', missing_bytes: 1_529_647_616, size: '1.42 GiB',
  },
  {
    id: 'midashenglm_gen', name: 'MiDashengLM-Gen', profile_id: 'q8_0', quantization: 'Q8_0',
    package_url: 'https://huggingface.co/audio-cpp/audio.cpp-gguf/blob/33120a4cfdf0d56786db934a03a093d4675de938/MiDashengLM-Gen-GGUF/midashenglm-gen-q8_0.gguf',
    license_url: 'https://huggingface.co/mispeech/midashenglm-gen#license',
    model_directory: 'audiocpp/models/midashenglm_gen', file: 'midashenglm-gen-q8_0.gguf', missing_bytes: 3_381_370_752, size: '3.15 GiB',
  },
])('offers to install $name and blocks Create with absent weights', async ({ file, size, ...model }) => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ engine: 'audio.cpp', models: [{
    ...model, ready: false, missing: [file], status: 'experimental', installable: true,
  }] })));
  const song = {
    title: 'Saved take', ditModel: 'audio.cpp', style: 'funk groove',
    generationParams: { music_source: { kind: 'audio_cpp', model: model.id } },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 1 } })));
  await flush();
  expect(host.textContent).toContain('Experimental');
  expect(host.textContent).not.toContain(file);
  expect(buttonNamed(`Download ${model.name} — ${(model.missing_bytes / 2 ** 30).toFixed(1)} GB`)).toBeDefined();
  expect(host.querySelector(`a[href="${model.package_url}"]`)).toBeNull();
  expect(host.querySelector(`a[href="${model.license_url}"]`)).toBeNull();
  expect(createHeld()).toBe(true);
  expect(sent).toHaveLength(0);
});

it('reuses the MiniMax-H3 prompt, duration, seed and format without a lyrics field', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ engine: 'audio.cpp', models: [
    { id: 'minimax_h3', name: 'MiniMax-H3', profile_id: 'minimax_h3_q4_k', quantization: 'Q4_K', ready: true, missing: [] },
  ] })));
  const song = {
    title: 'H3 take', ditModel: 'audio.cpp', style: 'funk groove', lyrics: 'Retained draft lyrics',
    generationParams: {
      music_source: { kind: 'audio_cpp', model: 'minimax_h3' },
      duration_seconds: 4, steps: 20, seed: 2026, guidance_scale: 1, output_format: 'wav32',
    },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 1 } })));
  await flush();
  expect(field('textarea[aria-label="lyrics"]')).toBeNull();
  expect(field('input[max="20"]')?.value).toBe('4');
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({
    music_source: { kind: 'audio_cpp', model: 'minimax_h3' },
    style: 'funk groove', lyrics: '', duration_seconds: 4, steps: 20, seed: 2026,
    cfg_scale: 1, output_format: 'wav32',
  });
});

it('reuses a Stable Audio 3 text prompt and its sampler and guidance controls', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ engine: 'audio.cpp', models: [
    { id: 'stable_audio', name: 'Stable Audio 3', profile_id: 'stable_audio_3_small_music_q8_0',
      quantization: 'Q8_0', ready: true, missing: [] },
  ] })));
  const stable_audio = { negative_prompt: 'vocals', sampler_mode: 'euler', apg_scale: 0.5, duration_padding_sec: 1 };
  const song = {
    title: 'Stable take', ditModel: 'audio.cpp', style: 'instrumental piano', lyrics: 'Previous draft',
    generationParams: {
      music_source: { kind: 'audio_cpp', model: 'stable_audio' },
      duration_seconds: 4, steps: 4, seed: 42, guidance_scale: 2, output_format: 'wav32', stable_audio,
    },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 1 } })));
  await flush();
  expect(field('textarea[aria-label="lyrics"]')).toBeNull();
  expect(listField('Sampler')?.value).toBe('Euler');
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({
    music_source: { kind: 'audio_cpp', model: 'stable_audio' },
    style: 'instrumental piano', lyrics: '', duration_seconds: 4, steps: 4, seed: 42,
    cfg_scale: 2, output_format: 'wav32', stable_audio,
  });
});

it('shows the MuLaCover weights and resampler steps independently', async () => {
  const package_url = 'https://huggingface.co/audio-cpp/audio.cpp-gguf/tree/32c1ce1fea57a513eb9386aa62408d47b1cf7ab2/MuLaCover-GGUF';
  const license_url = 'https://github.com/HeartMuLa/MuLaCover/blob/e27fa7fa0da7c9817879cc6210cc5693f9327946/MODEL_LICENSE';
  let weightsMissing = true;
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ engine: 'audio.cpp', models: [{
    id: 'mulacover', name: 'MuLaCover', profile_id: 'mulacover_q8_0', quantization: 'Q8_0', ready: false,
    missing: weightsMissing ? ['mulacover-q8_0.gguf', 'libsoxr'] : ['libsoxr'],
    missing_bytes: weightsMissing ? 8_220_378_496 : 0, installable: true,
    model_directory: 'audiocpp/models/MuLaCover-GGUF', package_url, license_url,
  }] })));
  const song = {
    title: 'Cover', lyrics: '', style: '', ditModel: 'audio.cpp',
    generationParams: { music_source: { kind: 'audio_cpp', model: 'mulacover' }, cover_of: 'original-track' },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 1 } })));
  await flush();
  expect(buttonNamed('Download MuLaCover — 7.7 GB')).toBeDefined();
  expect(host.querySelector(`a[href="${package_url}"]`)).toBeNull();
  expect(host.querySelector(`a[href="${license_url}"]`)).toBeNull();
  expect(buttonNamed('Install resampler')).toBeDefined();
  expect(createHeld()).toBe(true);

  weightsMissing = false;
  act(() => { window.dispatchEvent(new Event('focus')); });
  await flush();
  expect(buttonNamed('Install resampler')).toBeDefined();
  expect(createHeld()).toBe(true);
});

it('submits a MuLaCover library original and restores it for a new take', async () => {
  localStorage.removeItem('studio.createFolded');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ engine: 'audio.cpp', models: [
    { id: 'mulacover', name: 'MuLaCover', profile_id: 'mulacover_q8_0', quantization: 'Q8_0', ready: true, missing: [] },
  ] })));
  const song = {
    title: 'Cover take', ditModel: 'audio.cpp', style: 'warm piano', lyrics: '[verse] Morning',
    generationParams: {
      music_source: { kind: 'audio_cpp', model: 'mulacover' },
      cover_of: 'original-track', duration_seconds: 20, seed: 0, output_format: 'flac',
    },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 1 } })));
  await flush();
  const picker = host.querySelector<HTMLInputElement>('input[role="combobox"][aria-label="Original song"]');
  expect(picker?.value).toBe('No longer in the library');
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({
    music_source: { kind: 'audio_cpp', model: 'mulacover' }, cover_of: 'original-track',
    style: 'warm piano', lyrics: '[verse] Morning', duration_seconds: 20, seed: 0, output_format: 'flac',
  });
  const duration = field('[data-create-field="parameters"] input[type="number"]')!;
  expect(duration.value).toBe('20');
  type(duration, '40');
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ cover_of: 'original-track', duration_seconds: 40, seed: 0 });
  type(duration, '');
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ cover_of: 'original-track', seed: 0 });
  expect(sent.at(-1)).not.toHaveProperty('duration_seconds');
  expect(sent).toHaveLength(3);
});

describe('Auto max duration', () => {
  const autoButton = () => buttonNamed('maxDurationAuto');
  // an instrumental with No score goes straight to onGenerate, with no score to compose first
  const createOne = async () => {
    click(buttonNamed('cotOff')!);
    click(buttonNamed('createInstrumental')!);
    await flush();
  };
  const startInstrumental = async () => {
    act(() => root.render(panel({})));
    await flush();
    type(field('textarea')!, 'calm folk, acoustic guitar');
    click(instrumentalSwitch()!);
    await flush();
  };

  it('is where a new studio starts, and sends no ceiling: the song ends where the model ends it', async () => {
    await startInstrumental();
    expect(autoButton()?.getAttribute('aria-pressed')).toBe('true');
    await createOne();
    expect(sent).toHaveLength(1);
    expect(sent[0].duration_seconds).toBeUndefined();
  });

  it('switched off sends the seconds again and is kept for the next song', async () => {
    await startInstrumental();
    click(autoButton()!);
    await flush();
    expect(autoButton()?.getAttribute('aria-pressed')).toBe('false');
    await createOne();
    expect(sent[0].duration_seconds).toBe(130);
    expect(localStorage.getItem('studio.createDuration')).toBe('130');
    click(autoButton()!);
    await flush();
    expect(localStorage.getItem('studio.createDuration')).toBe('auto');
  });

  it('keeps seconds a user chose before Auto existed', async () => {
    localStorage.setItem('studio.createDuration', '240');
    await startInstrumental();
    expect(autoButton()?.getAttribute('aria-pressed')).toBe('false');
    await createOne();
    expect(sent[0].duration_seconds).toBe(240);
    click(autoButton()!);
    click(autoButton()!);
    await createOne();
    expect(sent[1].duration_seconds).toBe(240);
  });

  it('exposes the same optional YuE2 style advice in the form and its MCP readback', async () => {
    act(() => root.render(panel({})));
    await flush();
    const style = 'make it massive, without drums';
    act(() => { bridgeCommands.get('create_set')!({ fields: { style } }); });
    await flush();
    const read = () => bridgeCommands.get('create_get')!({}) as {
      fields: { style: string }; style_hints: { rule: string; hint: string }[]
    };
    expect(read().fields.style).toBe(style);
    expect(read().style_hints.some(item => item.rule === 'negative')).toBe(true);
    for (const item of read().style_hints) expect(host.textContent).toContain(item.hint);
    act(() => root.render(panel({ musicEngine: 'openrouter' })));
    await flush();
    expect(read().style_hints).toEqual([]);
  });

  it('explains a manual cap shorter than the score and leaves Auto unbounded', async () => {
    act(() => root.render(panel({})));
    await flush();
    const set = (fields: Record<string, unknown>) => bridgeCommands.get('create_set')!({ fields });
    const read = () => bridgeCommands.get('create_get')!({}) as { request: YueRequest };
    const abc = 'X:1\nM:4/4\nL:1/16\nQ:1/4=96\nV:Vocal\nV:Ins\nK:Em\nV:Vocal\nZ8|\nV:Ins\n' + 'z16|'.repeat(8);
    act(() => { set({ style: 'quiet acoustic folk', abc, cot: 'full', duration_seconds: 15 }); });
    await flush();
    expect(host.textContent).toContain('maxDurationScoreWarning');
    expect(read().request.duration_seconds).toBe(15);
    act(() => { set({ duration_seconds: 20 }); });
    expect(host.textContent).not.toContain('maxDurationScoreWarning');
    act(() => { set({ duration_seconds: 'auto' }); });
    expect(host.textContent).not.toContain('maxDurationScoreWarning');
    expect(read().request).not.toHaveProperty('duration_seconds');
  });

  it('blocks variation batches through the bridge while generation is paused', async () => {
    act(() => root.render(panel({ generationPaused: true })));
    await flush();
    act(() => { bridgeCommands.get('create_set')!({ fields: { style: 'rock', cot: 'full', abc: 'X:1\nK:C\nCDEF|' } }); });
    await flush();
    expect(() => bridgeCommands.get('create_submit')!({ variations: true })).toThrow('Variations require');
    expect(sent).toHaveLength(0);
  });

  it('sends the manual ceiling or omits it through the Create MCP bridge', async () => {
    act(() => root.render(panel({})));
    await flush();
    const command = (name: string, args: Record<string, unknown> = {}) => bridgeCommands.get(name)!(args);
    const read = () => command('create_get') as { fields: Record<string, unknown>; request: YueRequest };

    act(() => { command('create_set', { fields: { style: 'calm acoustic folk, gentle guitar instrumental', cot: 'off', duration_seconds: 10 } }); });
    expect(read().fields.duration_seconds).toBe('10');
    expect(read().request.duration_seconds).toBe(10);
    act(() => { command('create_submit'); });
    await flush();

    act(() => { command('create_set', { fields: { duration_seconds: 'auto' } }); });
    expect(read().fields.duration_seconds).toBe('auto');
    expect(read().request).not.toHaveProperty('duration_seconds');
    act(() => { command('create_submit'); });
    await flush();
    expect(sent).toHaveLength(2);
    expect(sent[0].duration_seconds).toBe(10);
    expect(sent[1]).not.toHaveProperty('duration_seconds');
  });
});

describe('Create file import problems', () => {
  const upload = async (kind: 'prompt' | 'score', contents: string) => {
    const input = host.querySelector<HTMLInputElement>(`input[type="file"][accept^="${kind === 'prompt' ? '.json' : '.abc'}"]`)!;
    const file = new File([contents], kind === 'prompt' ? 'prompt.json' : 'score.abc');
    Object.defineProperty(file, 'text', { value: async () => contents });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  };

  const styleLabel = 'Style only from file…';
  const uploadStyle = async (name: string, contents: string | Promise<string>) => {
    const input = host.querySelector<HTMLInputElement>(`input[type="file"][aria-label="${styleLabel}"]`)!;
    const file = new File([], name);
    Object.defineProperty(file, 'text', { value: async () => contents });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  };

  it.each(['json', 'yaml'])('imports only the %s style over a song with a score and singer', async extension => {
    librarySongs = [{
      id: 'clip-source', title: 'First take', audioUrl: '/test.wav', durationSeconds: 12,
      ditModel: 'yue2-cpp', nativeReplayAvailable: true,
    } as Song];
    act(() => root.render(panel({})));
    await flush();
    const song = { title: 'My song', lyrics: 'My words', abc: 'X:1\nK:C\nCDEF|', style: 'folk', steps: 32, cot: 'full' };
    await upload('prompt', JSON.stringify({ ...song, lm_seed: 17, seed: 42 }));
    const section = [...host.querySelectorAll('details')].find(el => el.textContent?.includes('Continue a YuE2 excerpt'))!;
    click(section.querySelector('summary')!);
    type(section.querySelector('input[maxlength="100"]')!, 'Singer');
    pickSong('YuE2 song with replay data', 'First take');
    click([...section.querySelectorAll('button')].find(button => button.textContent === 'save')!);
    const before = bridgeCommands.get('create_get')!({}) as { mode: string; fields: object; request: object };
    expect(before.fields).toMatchObject({ ...song, steps: '32' });
    expect(before.request).toMatchObject({ lm_seed: 17, seed: 42, artist_reference: { song_id: 'clip-source' } });
    expect(buttonNamed(styleLabel)).toBeUndefined();
    click(host.querySelector('button[title="examplePrompt"]')!);
    const input = field(`input[aria-label="${styleLabel}"]`)!;
    const opened = vi.fn();
    input.addEventListener('click', opened);
    click(buttonNamed(styleLabel)!);
    expect(opened).toHaveBeenCalledOnce();
    const preset = {
      style: ' Country cover, ', lyrics: 'Other words', title: 'Other title', abc: 'X:1\nK:D\nD',
      steps: 12, cot: 'off', lm_seed: 23, seed: 99, adapters: [{ id: 'other' }], artist_reference: { song_id: 'other' },
    };
    await uploadStyle(`preset.${extension}`, extension === 'json' ? JSON.stringify(preset)
      : Object.entries(preset).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join('\n'));
    expect(bridgeCommands.get('create_get')!({})).toMatchObject({
      mode: before.mode, fields: { ...before.fields, style: 'Country cover' },
      request: { ...before.request, style: 'Country cover' }, file_problem: null,
    });
    await upload('prompt', JSON.stringify(preset));
    expect(bridgeCommands.get('create_get')!({})).toMatchObject({
      fields: { title: preset.title, lyrics: preset.lyrics, abc: preset.abc, steps: '12' },
    });
  });

  it('rejects invalid styles and clears only its own file error on success', async () => {
    act(() => root.render(panel({})));
    await flush();
    const style = field('textarea[aria-label="styleCardTitle"]')!;
    type(style, 'folk');
    for (const contents of ['{', '{}', '{"style":42}', '{"style":" , "}']) {
      await uploadStyle('preset.json', contents);
      expect(host.textContent).toContain('promptFileInvalid');
      expect(style.value).toBe('folk');
      await uploadStyle('preset.json', '{"style":"folk"}');
      expect(host.textContent).not.toContain('promptFileInvalid');
    }
    await upload('score', 'not an ABC score');
    await uploadStyle('preset.json', '{"style":"country"}');
    expect(style.value).toBe('country');
    expect(host.textContent).toContain('scoreFileInvalid');
  });

  it('discards a pending style when a local MIDI cover is confirmed in cover mode', async () => {
    act(() => root.render(panel({})));
    await flush();
    click(buttonNamed('coverMode')!);
    await flush();
    type(field('textarea[aria-label="styleCardTitle"]')!, 'folk');
    await uploadStyle('broken.json', '{}');
    expect(host.textContent).toContain('promptFileInvalid');
    let finish!: (text: string) => void;
    await uploadStyle('slow.yaml', new Promise<string>(resolve => { finish = resolve; }));
    const input = host.querySelector<HTMLInputElement>('input[type="file"][accept$=",audio/midi,audio/x-midi"]')!;
    const file = new File(['midi'], 'replacement.mid');
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new ArrayBuffer(4) });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    click(buttonNamed(file.name)!);
    await act(async () => { finish('style: late'); });
    expect(bridgeCommands.get('create_get')!({})).toMatchObject({
      mode: 'cover', fields: { abc: 'X:1\nK:D\nDEFG|', style: 'folk' }, file_problem: null,
    });
  });

  it('clears an invalid style file warning when re-singing another song', async () => {
    act(() => root.render(panel({})));
    await flush();
    await uploadStyle('broken.json', '{}');
    expect(host.textContent).toContain('promptFileInvalid');
    const song = { id: 'other', title: 'Another song', style: 'folk', lyrics: 'Other words', ditModel: 'yue2-cpp' } as Song;
    act(() => root.render(panel({ request: { id: 1, kind: 'resing', song } })));
    await flush();
    expect(host.textContent).not.toContain('promptFileInvalid');
    expect(bridgeCommands.get('create_get')!({})).toMatchObject({ fields: { title: song.title }, file_problem: null });
  });

  it.each(['edit', 'prompt', 'engine', 'resing', 'score', 'abc', 'midi'])('ignores late style reads after a newer %s', async change => {
    act(() => root.render(panel({})));
    await flush();
    type(field('textarea[aria-label="styleCardTitle"]')!, 'folk');
    const replacesScore = change === 'score' || change === 'abc' || change === 'midi';
    if (replacesScore) {
      await uploadStyle('broken.json', '{}');
      expect(host.textContent).toContain('promptFileInvalid');
    }
    let finish!: (text: string) => void;
    await uploadStyle('slow.yaml', new Promise<string>(resolve => { finish = resolve; }));
    if (replacesScore) {
      const abc = 'X:1\nK:D\nDEFG|';
      if (change === 'score') {
        act(() => root.render(panel({ request: { id: 1, kind: 'score', abc, lyrics: 'one line' } })));
        await flush();
      } else if (change === 'abc') {
        await upload('score', abc);
      } else {
        const input = host.querySelector<HTMLInputElement>('input[type="file"][accept^=".mid"]:not([accept=".mid,.midi"])')!;
        Object.defineProperty(input, 'files', { value: [new File(['midi'], 'replacement.mid')], configurable: true });
        await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
        click(buttonNamed('Apply fixture MIDI')!);
      }
      expect(host.textContent).not.toContain('promptFileInvalid');
      expect(bridgeCommands.get('create_get')!({})).toMatchObject({
        mode: 'studio', fields: { abc, style: 'folk' }, file_problem: null,
      });
    }
    if (change === 'edit') type(field('textarea[aria-label="styleCardTitle"]')!, 'new');
    if (change === 'prompt') await upload('prompt', '{"style":"new"}');
    if (change === 'resing') {
      const song = { id: 'other', title: 'Another song', style: 'folk', lyrics: 'Other words', ditModel: 'yue2-cpp' } as Song;
      act(() => root.render(panel({ request: { id: 1, kind: 'resing', song } })));
      await flush();
      expect(bridgeCommands.get('create_get')!({})).toMatchObject({
        mode: 'studio', fields: { title: song.title, lyrics: song.lyrics, style: song.style },
      });
    }
    if (change === 'engine') {
      act(() => root.render(panel({ musicEngine: 'openrouter' })));
      await flush();
      expect(field(`input[aria-label="${styleLabel}"]`)).toBeNull();
      act(() => root.render(panel({})));
      await flush();
    }
    const style = field('textarea[aria-label="styleCardTitle"]')!;
    const before = style.value;
    await act(async () => { finish('style: late'); });
    expect(style.value).toBe(before);
  });

  it('unfolds the score card to show an invalid score', async () => {
    localStorage.setItem('studio.createFolded', JSON.stringify(['score']));
    act(() => root.render(panel({})));
    await flush();
    expect(host.querySelector('[aria-label="cotMode"]')).toBeNull();
    await upload('score', 'not an ABC score');
    expect(host.querySelector('[aria-label="cotMode"]')).not.toBeNull();
    expect(host.textContent).toContain('scoreFileInvalid');
  });

  it('reports an invalid prompt separately from a music pair error', async () => {
    const error = 'The music pair could not load';
    vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url === '/v1/music/pair'
      ? { revision: 1, stage: 'error', requested: { kind: 'local' }, elapsed_ms: 0, error }
      : {})));
    localStorage.setItem('studio.createFolded', JSON.stringify(['style']));
    act(() => root.render(panel({ musicEngine: 'local', onMusicEngineChange: vi.fn() })));
    await flush();
    expect(host.querySelector('[data-create-field="style"]')).toBeNull();
    await upload('prompt', '{');
    expect(host.querySelector('[data-create-field="style"]')).not.toBeNull();
    expect(host.textContent).toContain('promptFileInvalid');
    expect(bridgeCommands.get('create_get')!({})).toMatchObject({ error, file_problem: 'promptFileInvalid' });
  });

  it('keeps a prompt problem when the score is cleared', async () => {
    act(() => root.render(panel({})));
    await flush();
    await upload('score', 'X:1\nK:C\nC');
    await upload('prompt', '{');
    const menu = host.querySelector<HTMLButtonElement>('button[aria-label="scoreMore"]')!;
    click(menu);
    const clear = buttonNamed('clearScore')!;
    expect(clear.disabled).toBe(false);
    click(clear);
    expect(buttonNamed('scoreOwnMelodyMenu')).toBeDefined();
    expect(host.querySelector('button[aria-label="scoreMore"]')).toBeNull();
    expect(host.textContent).toContain('promptFileInvalid');
  });

  it('clears a prompt problem when reusing a native song', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      engine: 'audio.cpp', engine_installed: true,
      models: [{ id: 'ace_step', profile_id: 'ace-step-1.5-turbo-q8_0', quantization: 'Q8_0', ready: true, missing: [] }],
    })));
    const song = {
      title: 'ACE take', ditModel: 'audio.cpp', style: 'dry instrumental funk', lyrics: '[Instrumental]',
      generationParams: { music_source: { kind: 'audio_cpp', model: 'ace_step' }, duration_seconds: 10 },
    } as Song;
    act(() => root.render(panel({})));
    await flush();
    await upload('prompt', '{');
    expect(bridgeCommands.get('create_get')!({})).toMatchObject({ file_problem: 'promptFileInvalid' });
    act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 1 } })));
    await flush();
    expect(bridgeCommands.get('create_get')!({})).toMatchObject({ file_problem: null });
  });
});

it('reuses a packed audio.cpp ACE-Step take without activating native ACE controls', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    engine: 'audio.cpp', engine_installed: true,
    models: [{ id: 'ace_step', profile_id: 'ace-step-1.5-turbo-q8_0', quantization: 'Q8_0', ready: true, missing: [] }],
  })));
  const music_source = { kind: 'audio_cpp', model: 'ace_step' };
  const song = {
    title: 'ACE take', ditModel: 'audio.cpp', style: 'dry instrumental funk', lyrics: '[Instrumental]',
    generationParams: { music_source, duration_seconds: 10, seed: 42, steps: 8, cfg_scale: 1 },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 1 } })));
  await flush();
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ music_source, style: song.style, lyrics: song.lyrics,
    duration_seconds: 10, seed: 42, steps: 8 });
  expect(sent.at(-1)?.ace).toBeUndefined();
  // -1 means draw a fresh seed; -2 is outside the supported range.
  const invalid = { ...song, generationParams: { ...song.generationParams, duration_seconds: 301, seed: -2, steps: 101, cfg_scale: 0 } };
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song: invalid, timestamp: 2 } })));
  await flush();
  expect(host.querySelectorAll('input[type="number"][aria-invalid="true"]')).toHaveLength(4);
  expect(createHeld()).toBe(true);
});

it('edits and replays independent audio.cpp YuE2 sampling and lyric guidance, then clears them on another take', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    engine: 'audio.cpp', engine_installed: true,
    models: [{ id: 'yue2', ready: true, missing: [] }, { id: 'ace_step', ready: true, missing: [] }],
  })));
  const music_source = { kind: 'audio_cpp', model: 'yue2' };
  const load = async (timestamp: number, settings: Record<string, unknown>) => {
    const song = {
      title: 'Take ' + timestamp, ditModel: 'audio.cpp', style: 'piano', lyrics: '[Verse] Morning',
      generationParams: { music_source, cot: 'full', duration_seconds: 4, cfg_scale: 1.5, ...settings },
    } as Song;
    act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp } })));
    await flush();
  };
  const lyricCfg = () => field('[data-create-field="parameters"] input[min="0"][max="20"]');
  const sampling = (group: string, key: string) => [...host.querySelectorAll(`fieldset[aria-label="${group}"] label`)]
    .find(label => label.textContent === key)!.querySelector('input')!;
  const abc_sampling = { temperature: 0, top_p: 1, top_k: 1, repetition_penalty: 1.05, penalty_window: 1, min_tokens: 0, max_tokens: 4000 };
  const semantic_sampling = { temperature: 0.8, top_p: 0.9, top_k: 7, min_tokens: 80, max_tokens: 100 };
  await load(1, { abc_sampling, semantic_sampling, parameters: { lyrics_guidance_scale: 0 } });
  expect(lyricCfg()?.value).toBe('0');
  expect(sampling('Score variety', 'samplingTemperature').value).toBe('0');
  expect(sampling('Score variety', 'samplingMaxTokens').value).toBe('4000');
  expect(sampling('Performance', 'samplingTemperature').value).toBe('0.8');
  click(buttonNamed('create')!);
  expect(sent[0]).toMatchObject({ music_source, cfg_scale: 1.5, duration_seconds: 4, parameters: { lyrics_guidance_scale: 0 } });
  expect(sent[0].abc_sampling).toEqual(abc_sampling);
  expect(sent[0].semantic_sampling).toEqual(semantic_sampling);

  const performanceMax = sampling('Performance', 'samplingMaxTokens');
  const performanceMin = sampling('Performance', 'samplingMinTokens');
  type(performanceMax, '101');
  expect(performanceMax.getAttribute('aria-invalid')).toBe('true');
  expect(createHeld()).toBe(true);
  type(performanceMax, '');
  expect(performanceMax.placeholder).toBe('100');
  type(performanceMin, '101');
  expect(performanceMin.getAttribute('aria-invalid')).toBe('true');
  expect(createHeld()).toBe(true);
  type(performanceMin, '80');
  type(performanceMax, '100');
  expect(createHeld()).toBe(false);

  type(lyricCfg()!, '21');
  expect(createHeld()).toBe(true);
  type(lyricCfg()!, '');
  const max = sampling('Score variety', 'samplingMaxTokens');
  for (const invalid of ['-1', '1.5', '4294967296', 'abc']) {
    type(max, invalid);
    expect(max.getAttribute('aria-invalid')).toBe('true');
    expect(createHeld()).toBe(true);
  }
  type(max, '5000');
  type(sampling('Score variety', 'samplingMinTokens'), '5001');
  expect(createHeld()).toBe(true);
  type(sampling('Score variety', 'samplingMinTokens'), '5000');
  chooseOption('Score variety', 'Calm');
  expect(createHeld()).toBe(false);
  click(buttonNamed('create')!);
  expect(sent[1].abc_sampling).toMatchObject({ min_tokens: 5000, max_tokens: 5000 });
  expect(sent[1].abc_sampling?.temperature).toBeGreaterThan(0);
  expect(sent[1].semantic_sampling).toEqual(semantic_sampling);
  expect(sent[1]).not.toHaveProperty('parameters');

  await load(2, {});
  expect(lyricCfg()?.value).toBe('');
  expect(listField('Score variety')?.value).toBe('Model default');
  expect(listField('Performance')?.value).toBe('Model default');
  click(buttonNamed('create')!);
  expect(sent[2]).not.toHaveProperty('abc_sampling');
  expect(sent[2]).not.toHaveProperty('semantic_sampling');
  expect(sent[2]).not.toHaveProperty('parameters');
  type(lyricCfg()!, '0');
  type(sampling('Score variety', 'samplingTemperature'), '5');
  type(sampling('Performance', 'samplingTemperature'), '0');
  click(buttonNamed('create')!);
  expect(sent[3].parameters).toEqual({ lyrics_guidance_scale: 0 });
  expect(sent[3].abc_sampling).toEqual({ temperature: 5 });
  expect(sent[3].semantic_sampling).toEqual({ temperature: 0 });

  await load(3, { music_source: { kind: 'audio_cpp', model: 'ace_step' }, abc_sampling, parameters: { lyrics_guidance_scale: 3 } });
  expect(lyricCfg()).toBeNull();
  expect(listField('Score variety')).toBeNull();
  click(buttonNamed('create')!);
  expect(sent[4].music_source).toEqual({ kind: 'audio_cpp', model: 'ace_step' });
  expect(sent[4]).not.toHaveProperty('abc_sampling');
  expect(sent[4]).not.toHaveProperty('semantic_sampling');
  expect(sent[4]).not.toHaveProperty('parameters');

  await load(4, { duration_seconds: undefined, abc_sampling, semantic_sampling: { min_tokens: 751 } });
  expect(sampling('Performance', 'samplingMaxTokens').placeholder).toBe('750');
  expect(createHeld()).toBe(true);
  type(sampling('Performance', 'samplingMinTokens'), '750');
  expect(createHeld()).toBe(false);
  click(buttonNamed('create')!);
  expect(sent[5].semantic_sampling).toEqual({ min_tokens: 750 });
  expect(sent[5].abc_sampling).toEqual(abc_sampling);
  expect(sent[5]).not.toHaveProperty('duration_seconds');
});

it.each([{ cot: 'off' }, { semantic_tokens: '1,2,3' }])('continues audio.cpp YuE2 performance sampling for %o', async bypass => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    engine: 'audio.cpp', engine_installed: true, models: [{ id: 'yue2', ready: true, missing: [] }],
  })));
  const music_source = { kind: 'audio_cpp', model: 'yue2' };
  const song = {
    title: 'Take', ditModel: 'audio.cpp', style: 'piano', lyrics: 'Morning',
    generationParams: { music_source, abc_sampling: { top_k: 12 }, semantic_sampling: { top_k: 4 },
      parameters: { lyrics_guidance_scale: 2 }, ...bypass },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 1 } })));
  await flush();
  if ('semantic_tokens' in bypass) expect(listField('Score variety')).not.toBeNull();
  else expect(listField('Score variety')).toBeNull();
  click(buttonNamed('create')!);
  expect(sent[0]).toMatchObject({ music_source, ...bypass });
  if ('semantic_tokens' in bypass) expect(sent[0].abc_sampling).toEqual({ top_k: 12 });
  else expect(sent[0]).not.toHaveProperty('abc_sampling');
  expect(listField('Performance')).not.toBeNull();
  expect(sent[0].semantic_sampling).toEqual({ top_k: 4 });
  expect(sent[0].parameters).toEqual({ lyrics_guidance_scale: 2 });
});

it('keeps manual audio.cpp codes and mode across a failed catalogue refresh and restores prefix planning', async () => {
  let unavailable = false;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url !== '/v1/music/audio-cpp/models') return Response.json({});
    if (unavailable) return new Response(null, { status: 503 });
    return Response.json({ engine: 'audio.cpp', engine_installed: true, models: [{ id: 'yue2', ready: true, missing: [] }] });
  }));
  const music_source = { kind: 'audio_cpp', model: 'yue2' };
  const abc_sampling = { top_k: 12 };
  const song = { title: 'Take', ditModel: 'audio.cpp', style: 'piano', lyrics: 'Morning',
    generationParams: { music_source, cot: 'full', abc_sampling } } as Song;
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 1 } })));
  await flush();
  const codes = () => field('textarea[aria-label="semanticTokens"]');
  type(codes()!, '1,2');
  expect(listField('Score variety')).not.toBeNull();
  click(buttonNamed('Render full sequence')!);
  unavailable = true;
  act(() => { window.dispatchEvent(new Event('focus')); });
  await flush();
  expect(codes()).toBeNull();
  unavailable = false;
  act(() => { window.dispatchEvent(new Event('focus')); });
  await flush();
  expect(codes()?.value).toBe('1,2');
  click(buttonNamed('create')!);
  expect(sent[0]).toMatchObject({ semantic_tokens: '1,2', cot: 'off', parameters: { semantic_mode: 'complete' } });
  expect(sent[0]).not.toHaveProperty('abc_sampling');
  click(buttonNamed('Continue fragment')!);
  click(buttonNamed('create')!);
  expect(sent[1]).toMatchObject({ semantic_tokens: '1,2', cot: 'full', abc_sampling });
});

it('keeps the audio.cpp mode and codes edited during transcription through completion and undo', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/v1/music/audio-cpp/models'
    ? Response.json({ engine: 'audio.cpp', engine_installed: true, models: [{ id: 'yue2', ready: true, missing: [] }] })
    : Response.json({})));
  const music_source = { kind: 'audio_cpp', model: 'yue2' };
  const abc = 'X:1\nK:C\nCDEF|';
  const song = { title: 'Take', ditModel: 'audio.cpp', style: 'piano', lyrics: 'Morning',
    generationParams: { music_source, cot: 'full', abc } } as Song;
  const initialData = { song, timestamp: 1 };
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData })));
  await flush();
  click(buttonNamed('Render full sequence')!);
  let finish!: (score: string) => void;
  transcribe.mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
  const recording = { id: 'recording', title: 'Recording', lyrics: '' } as Song;
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData,
    request: { id: 1, kind: 'transcribe', song: recording, melodyOnly: true } })));
  await flush();
  click(buttonNamed('Continue fragment')!);
  const codes = () => field('textarea[aria-label="semanticTokens"]')!;
  type(codes(), '5,6');
  const replacement = 'X:2\nK:D\nDEFG|';
  await act(async () => finish(replacement));
  expect(codes().value).toBe('5,6');
  expect(field('textarea[aria-label="scoreCardTitle"]')?.value).toBe(replacement);
  click(buttonNamed('scoreUndo')!);
  expect(codes().value).toBe('5,6');
  click(buttonNamed('create')!);
  expect(sent[0]).toMatchObject({ music_source, abc, semantic_tokens: '5,6' });
  expect(sent[0]).not.toHaveProperty('parameters');
});

it('keeps a new audio.cpp prefix and its mode when undoing a score clear', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    engine: 'audio.cpp', engine_installed: true, models: [{ id: 'yue2', ready: true, missing: [] }],
  })));
  const music_source = { kind: 'audio_cpp', model: 'yue2' };
  const abc = 'X:1\nK:C\nCDEF|';
  const song = { title: 'Take', ditModel: 'audio.cpp', style: 'piano', lyrics: 'Morning',
    generationParams: { music_source, cot: 'full', abc } } as Song;
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 1 } })));
  await flush();
  click(buttonNamed('Render full sequence')!);
  click(host.querySelector('button[aria-label="scoreMore"]')!);
  click(buttonNamed('clearScore')!);
  click(buttonNamed('Continue fragment')!);
  type(field('textarea[aria-label="semanticTokens"]')!, '3,4');
  click(buttonNamed('scoreUndo')!);
  click(buttonNamed('create')!);
  expect(sent[0]).toMatchObject({ abc, cot: 'full', semantic_tokens: '3,4' });
  expect(sent[0]).not.toHaveProperty('parameters');
});

it('edits audio.cpp YuE2 prefixes and complete renders without changing the performance draft', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    engine: 'audio.cpp', engine_installed: true, models: [{ id: 'yue2', ready: true, missing: [] }],
  })));
  const music_source = { kind: 'audio_cpp', model: 'yue2' };
  const abc = 'X:1\nK:C\nCDEF|';
  const semantic_sampling = { top_k: 8 };
  const song = { title: 'Take', ditModel: 'audio.cpp', style: 'piano', lyrics: 'Morning',
    generationParams: { music_source, abc, cot: 'melody', duration_seconds: 1, semantic_sampling } } as Song;
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 1 } })));
  await flush();
  const codes = () => field('textarea[aria-label="semanticTokens"]')!;
  type(codes(), '0, 32767');
  click(buttonNamed('create')!);
  expect(sent[0]).toMatchObject({ abc, cot: 'melody', duration_seconds: 1, semantic_tokens: '0, 32767', semantic_sampling });
  expect(sent[0]).not.toHaveProperty('parameters');
  const longer = Array(26).fill('1').join(',');
  type(codes(), longer);
  expect(createHeld()).toBe(true);
  click(buttonNamed('Render full sequence')!);
  expect(codes().value).toBe(longer);
  click(buttonNamed('create')!);
  expect(sent[1]).toMatchObject({ cot: 'off', semantic_tokens: longer, duration_seconds: 1.04, parameters: { semantic_mode: 'complete' } });
  for (const key of ['abc', 'abc_sampling', 'semantic_sampling']) expect(sent[1]).not.toHaveProperty(key);
  type(codes(), '\uFEFF1');
  click(buttonNamed('create')!);
  expect(sent).toHaveLength(2);
  type(codes(), ' \u0085');
  click(buttonNamed('create')!);
  expect(sent[2]).toMatchObject({ abc, cot: 'melody', duration_seconds: 1, semantic_sampling });
  expect(sent[2]).not.toHaveProperty('semantic_tokens');
  expect(sent[2]).not.toHaveProperty('parameters');
  type(codes(), '3');
  expect(listField('Performance')).toBeNull();
  click(buttonNamed('Continue fragment')!);
  expect(codes().value).toBe('3');
  expect(listField('Performance')).not.toBeNull();
  click(buttonNamed('Render full sequence')!);
  click(host.querySelector('button[aria-label="resetCreateForm"]')!);
  expect(codes().value).toBe('');
  type(codes(), '4');
  expect(listField('Performance')).not.toBeNull();
});

it('only renders complete audio.cpp YuE2 codes when supplied, otherwise reuses an editable take', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    engine: 'audio.cpp', engine_installed: true, models: [{ id: 'yue2', ready: true, missing: [] }],
  })));
  const music_source = { kind: 'audio_cpp', model: 'yue2' };
  const parameters = { semantic_mode: 'complete', lyrics_guidance_scale: 0 };
  const song = {
    title: 'Take', ditModel: 'audio.cpp', style: 'piano', lyrics: 'Morning',
    generationParams: { music_source, cot: 'off', parameters, duration_seconds: 0.08 },
  } as Song;
  const supplied = { ...song, generationParams: { ...song.generationParams,
    semantic_tokens: '0,32767', abc_sampling: { top_k: 2 }, semantic_sampling: { top_k: 4 } } } as Song;
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song: supplied, timestamp: 1 } })));
  await flush();
  expect(listField('Score variety')).toBeNull();
  expect(listField('Performance')).toBeNull();
  click(buttonNamed('create')!);
  expect(sent[0]).toMatchObject({ music_source, cot: 'off', semantic_tokens: '0,32767', parameters, duration_seconds: 0.08 });
  expect(sent[0]).not.toHaveProperty('abc_sampling');
  expect(sent[0]).not.toHaveProperty('semantic_sampling');
  type(field('textarea[aria-label="semanticTokens"]')!, '1,2,3');
  click(buttonNamed('create')!);
  expect(sent[1]).toMatchObject({ semantic_tokens: '1,2,3', parameters, duration_seconds: 0.12 });

  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 2 } })));
  await flush();
  expect(listField('Performance')?.value).toBe('Model default');
  click(buttonNamed('create')!);
  expect(sent[2]).not.toHaveProperty('semantic_tokens');
  expect(sent[2]).not.toHaveProperty('duration_seconds');
  expect(sent[2].parameters).toEqual({ lyrics_guidance_scale: 0 });

  const oneSecond = { ...song, generationParams: { ...song.generationParams, duration_seconds: 1 } } as Song;
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song: oneSecond, timestamp: 3 } })));
  await flush();
  click(buttonNamed('create')!);
  expect(sent[3]).not.toHaveProperty('semantic_tokens');
  expect(sent[3].duration_seconds).toBe(1);
  expect(sent[3].parameters).toEqual({ lyrics_guidance_scale: 0 });
});

it('keeps audio.cpp YuE2 sampling on engine switches but clears it on reuse from HOT-Step', async () => {
  const audio = { kind: 'audio_cpp', model: 'yue2' };
  const hot = { kind: 'native', engine: 'hotstep', model: 'hotstep-yue2-q4-k-m' };
  let status = { instance_id: 'sampling', revision: 0, active: audio, requested: audio, stage: 'ready', elapsed_ms: 0 };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/v1/music/pair') {
      if (init?.method === 'POST') {
        const { music_source } = JSON.parse(String(init.body));
        status = { ...status, revision: status.revision + 1, active: music_source, requested: music_source };
      }
      return Response.json(status);
    }
    if (url === '/v1/music/audio-cpp/models') return Response.json({
      engine: 'audio.cpp', engine_installed: true, models: [{ id: audio.model, ready: true, missing: [] }],
    });
    if (url === '/v1/music/native/hotstep/profiles') return Response.json({
      engine: 'hotstep', engine_installed: true, profiles: [{ id: hot.model, ready: true, missing: [] }],
    });
    return Response.json({});
  }));
  const abc_sampling = { top_k: 5 };
  const semantic_sampling = { temperature: 0.75 };
  const first = { title: 'First', ditModel: 'audio.cpp', style: 'piano', lyrics: 'Morning',
    generationParams: { music_source: audio, cot: 'full', abc_sampling, semantic_sampling } } as Song;
  const second = { title: 'Second', ditModel: 'hotstep', style: 'pop', lyrics: 'Night',
    generationParams: { music_source: hot, cot: 'full' } } as Song;
  function Editor({ song, timestamp }: { song: Song; timestamp: number }) {
    const [engine, setEngine] = React.useState<PanelProps['musicEngine']>('audio.cpp');
    return panel({ musicEngine: engine, onMusicEngineChange: setEngine, initialData: { song, timestamp } });
  }
  act(() => root.render(<Editor song={first} timestamp={1} />));
  await flush();
  type(field('textarea[aria-label="semanticTokens"]')!, '1,2');
  click(buttonNamed('Render full sequence')!);
  chooseEngine('hotstep');
  await flush();
  expect(field('textarea[aria-label="semanticTokens"]')?.value).toBe('');
  type(field('textarea[aria-label="semanticTokens"]')!, '3,4');
  chooseEngine('audio.cpp');
  await flush();
  click(buttonNamed('create')!);
  expect(sent[0]).toMatchObject({ music_source: audio, abc_sampling, semantic_sampling });
  expect(sent[0]).not.toHaveProperty('semantic_tokens');
  chooseEngine('hotstep');
  await flush();
  act(() => root.render(<Editor song={second} timestamp={2} />));
  await flush();
  chooseEngine('audio.cpp');
  await flush();
  expect(listField('Score variety')?.value).toBe('Model default');
  expect(listField('Performance')?.value).toBe('Model default');
  click(buttonNamed('create')!);
  expect(sent[1]).toMatchObject({ music_source: audio, style: 'pop' });
  expect(sent[1]).not.toHaveProperty('abc_sampling');
  expect(sent[1]).not.toHaveProperty('semantic_sampling');
});

it('reuses a packed YuE2 audio.cpp take with its score and token bounds', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    engine: 'audio.cpp', engine_installed: true,
    models: [{ id: 'yue2', profile_id: 'yue2-3b-q8_0-nar-v9', quantization: 'Q8_0', ready: true, missing: [] }],
  })));
  const music_source = { kind: 'audio_cpp', model: 'yue2' };
  const abc = 'X:1\nL:1/8\nK:C\nCDEF|';
  const song = {
    title: 'YuE2 take', ditModel: 'audio.cpp', style: 'warm piano', lyrics: '[Verse] Morning',
    generationParams: { music_source, abc, cot: 'full', duration_seconds: 4, seed: 42, steps: 2,
      abc_sampling: { min_tokens: 200, max_tokens: 400 },
      semantic_sampling: { min_tokens: 100, max_tokens: 100 } },
  } as Song;
  const onMusicEngineChange = vi.fn();
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 1 } })));
  await flush();
  expect(buttonNamed('composeContinue')?.disabled).toBe(true);
  expect(host.textContent).toContain('scoreContinueLocalOnly');
  expect(listField('Score variety')).toBeNull();
  click(buttonNamed('create')!);
  expect(sent.at(-1)).not.toHaveProperty('abc_sampling');
  expect(sent.at(-1)).toMatchObject({ music_source, abc, cot: 'full', style: 'warm piano',
    lyrics: '[Verse] Morning', duration_seconds: 4, seed: 42, steps: 2,
    semantic_sampling: { min_tokens: 100, max_tokens: 100 } });
  act(() => root.render(panel({ musicEngine: 'audio.cpp', initialData: { song, timestamp: 1 }, onMusicEngineChange })));
  await flush();
  click(buttonNamed('scoreChooseYue')!);
  await flush();
  expect(onMusicEngineChange).toHaveBeenCalledWith('local');
});

it('restores a HOT-Step Stable Audio 3 take with its sampler and adapter without asking for a cover', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    engine: 'hotstep', engine_installed: true,
    profiles: [
      { id: 'heartmula-mulacover', label: 'MuLaCover · HOT-Step', ready: true, missing: [] },
      { id: 'stable-audio-3-medium', label: 'Stable Audio 3 Medium · HOT-Step', ready: true, missing: [], adapters: ['trained'] },
    ],
  })));
  const hotstep_sa3 = { sampler: 'euler', adapter: 'trained', adapter_scale: 0.75 };
  const song = {
    title: 'Stable take', ditModel: 'hotstep', style: 'instrumental piano', lyrics: 'Previous draft',
    generationParams: {
      music_source: { kind: 'native', engine: 'hotstep', model: 'stable-audio-3-medium' },
      duration_seconds: 4, steps: 8, seed: 42, cfg_scale: 1.5, output_format: 'wav32', hotstep_sa3,
    },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'hotstep', initialData: { song, timestamp: 1 } })));
  await flush();
  expect(field('textarea[aria-label="lyrics"]')).toBeNull();
  expect(host.textContent).not.toContain('Cover score');
  expect(listField('Sampler')?.value).toBe('Euler');
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({
    music_source: { kind: 'native', engine: 'hotstep', model: 'stable-audio-3-medium' },
    style: 'instrumental piano', lyrics: '', duration_seconds: 4, steps: 8, seed: 42, cfg_scale: 1.5,
    output_format: 'wav32', hotstep_sa3,
  });
  expect(sent.at(-1)?.cover_of).toBeUndefined();
});

it('restores HeartMuLa lyrics and its trained HOT-Step adapter without cover requirements', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    engine: 'hotstep', engine_installed: true,
    profiles: [{ id: 'heartmula-3b-q8_0', label: 'HeartMuLa 3B · HOT-Step', ready: true, missing: [], adapters: ['heartmula-run'] }],
  })));
  const hotstep_heartmula = { adapter: 'heartmula-run', adapter_scale: 0.75 };
  const song = {
    title: 'Heart take', ditModel: 'hotstep', style: 'pop,piano', lyrics: 'We rise with the morning light',
    generationParams: {
      music_source: { kind: 'native', engine: 'hotstep', model: 'heartmula-3b-q8_0' },
      duration_seconds: 4, seed: 42, cfg_scale: 1.5, hotstep_heartmula,
    },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'hotstep', initialData: { song, timestamp: 1 } })));
  await flush();
  expect(field('textarea[aria-label="lyrics"]')).not.toBeNull();
  expect(host.textContent).not.toContain('Cover score');
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({
    music_source: { kind: 'native', engine: 'hotstep', model: 'heartmula-3b-q8_0' },
    style: 'pop,piano', lyrics: 'We rise with the morning light', duration_seconds: 4, seed: 42, cfg_scale: 1.5,
    hotstep_heartmula,
  });
});

it('restores MiniMax Music3 through HOT-Step as a text and lyrics pair', async () => {
  const model = 'hotstep-minimax-music3';
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    engine: 'hotstep', engine_installed: true,
    profiles: [{ id: model, label: 'MiniMax Music3 · HOT-Step', ready: true, missing: [] }],
  })));
  const music_source = { kind: 'native', engine: 'hotstep', model };
  const song = {
    title: 'MiniMax take', ditModel: 'hotstep', style: 'folk', lyrics: '[Verse] Morning',
    generationParams: { music_source, duration_seconds: 3.2, seed: 42, steps: 2 },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'hotstep', initialData: { song, timestamp: 1 } })));
  await flush();
  expect(field('textarea[aria-label="lyrics"]')).not.toBeNull();
  expect(host.textContent).not.toContain('Cover score');
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ music_source, style: 'folk', lyrics: '[Verse] Morning',
    duration_seconds: 3.2, seed: 42, steps: 2 });
  expect(sent.at(-1)?.cover_of).toBeUndefined();
});

it('restores HOT-Step ACE-Step Turbo with text generation and its saved settings', async () => {
  const model = 'hotstep-ace-step-1.5';
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    engine: 'hotstep', engine_installed: true,
    profiles: [{ id: model, label: 'ACE-Step 1.5 Turbo · HOT-Step', ready: true, missing: [] }],
  })));
  const music_source = { kind: 'native', engine: 'hotstep', model };
  const song = {
    title: 'ACE take', ditModel: 'hotstep', style: 'instrumental funk', lyrics: '[Instrumental]',
    generationParams: { music_source, duration_seconds: 10, seed: 42, steps: 8 },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'hotstep', initialData: { song, timestamp: 1 } })));
  await flush();
  expect(field('textarea[aria-label="lyrics"]')).not.toBeNull();
  expect(host.textContent).not.toContain('Cover score');
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ music_source, style: 'instrumental funk', lyrics: '[Instrumental]',
    duration_seconds: 10, seed: 42, steps: 8 });
  expect(sent.at(-1)?.cover_of).toBeUndefined();
});

describe('Flash composition without playback', () => {
  const model = 'flash-compose';
  const abc = 'X:1\nK:C\nCDEF|';
  const stream = nightRecipe.fields[0];
  const score = { key: 'generate_score', type: 'boolean', default: true, label: { en: 'Generate score' } };
  const plugin = { key: 'flash_solver', type: 'select', group: 'flash_plugins', label: { en: 'Solver' },
    options: ['native', 'custom'], default: 'native' };

  async function renderFlash(engine: 'hotstep' | 'audio.cpp' | 'acemusic-cpp', options: {
    runtime?: string; ready?: boolean; savedScore?: string; plugins?: boolean; stream?: boolean;
    offlineConflict?: boolean;
  } = {}) {
    const audio = engine === 'audio.cpp';
    const recipe = { ...nightNative, family: 'ace_music', abc: audio,
      adapter_runtime: options.runtime ?? (audio ? undefined : 'flash-server'),
      fields: [...nightNative.fields, ...(options.stream === false ? [] : [stream]),
        { key: 'redo', type: 'boolean', default: true, label: { en: 'Redo' } },
        ...(options.offlineConflict ? [
          { key: 'stage_release', type: 'boolean', default: false, label: { en: 'Release' }, when: { stream: false } },
          { key: 'pipeline_overlap', type: 'select', default: 'off', options: ['off', 'on'],
            label: { en: 'Overlap' }, when: { stream: false } },
        ] : []),
        ...(audio ? [score] : options.plugins === false ? [] : [plugin])] };
    const profile = { id: model, recipe, ready: options.ready !== false, missing: [], adapters: ['soft'],
      flash_extra: audio ? { id: 'hoppou_v3', ready: true, missing_bytes: 0 } : undefined };
    const posts: { url: string; body: { model: string; stop_after: string; request: YueRequest } }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        return Response.json({ abc: 'X:2', semantic_codes: '3,4' });
      }
      return Response.json({ engine, engine_installed: true, [audio ? 'models' : 'profiles']: [profile] });
    }));
    const music_source = audio ? { kind: 'audio_cpp', model } : { kind: 'native', engine, model };
    const song = { title: 'Take', ditModel: engine, style: 'funk', lyrics: 'Sunrise',
      generationParams: { music_source, recipe, seed: 42, duration_seconds: 63, abc: options.savedScore,
        parameters: audio ? { hoppou_v3_scale: 0.4,
          ...(options.offlineConflict ? { stage_release: true, pipeline_overlap: 'on' } : {}),
        } : { adapter: 'soft', adapter_scale: 0.6, flash_solver: 'custom' } },
    } as Song;
    const onGenerateFlashStream = vi.fn();
    const render = (queueBusy: boolean) => act(() => root.render(panel({ musicEngine: engine, queueBusy,
      initialData: { song, timestamp: 1 }, onGenerateFlashStream })));
    render(false);
    await flush();
    return { posts, onGenerateFlashStream, render, music_source };
  }

  it.each([
    ['hotstep', { runtime: 'flash-corpus' }], ['hotstep', { plugins: false }],
    ['hotstep', { ready: false }], ['audio.cpp', { stream: false }], ['acemusic-cpp', {}],
  ] as const)('does not offer composition for unsupported or unavailable %s %j', async (engine, options) => {
    await renderFlash(engine, options);
    expect(buttonNamed('Get codes')).toBeUndefined();
    expect(buttonNamed('Score only')).toBeUndefined();
  });

  it('blocks composition on a paused engine even with a ready profile', async () => {
    enginePaused = true;
    const { posts, render } = await renderFlash('audio.cpp');
    expect(buttonNamed('Score only')!.disabled).toBe(true);
    expect(buttonNamed('Get codes')!.disabled).toBe(true);
    enginePaused = false;
    render(false);
    expect(buttonNamed('Get codes')!.disabled).toBe(false);
    expect(posts).toHaveLength(0);
  });

  it('validates hidden offline settings without blocking a valid streamed Create', async () => {
    const { posts, onGenerateFlashStream } = await renderFlash('audio.cpp', { offlineConflict: true });
    expect(buttonNamed('Score only')!.disabled).toBe(true);
    expect(buttonNamed('Get codes')!.disabled).toBe(true);
    click(buttonNamed('create')!);
    expect(onGenerateFlashStream).toHaveBeenCalledOnce();
    const { parameters } = onGenerateFlashStream.mock.calls[0][0];
    expect(parameters.stream).toBe(true);
    expect(parameters).not.toHaveProperty('stage_release');
    expect(parameters).not.toHaveProperty('pipeline_overlap');
    expect(posts).toHaveLength(0);
  });

  it('limits normalized Flash text by UTF-8 bytes and ignores muted lyrics', async () => {
    const { posts } = await renderFlash('hotstep');
    const style = field('textarea[data-create-field="style"]')!;
    const lyrics = field('textarea[data-create-field="lyrics"]')!;
    const caption = 'я'.repeat(2048);
    const verse = 'я'.repeat(8192);
    type(style, caption + 'a');
    expect(buttonNamed('Get codes')!.disabled).toBe(true);
    type(style, ' ' + caption + ', ');
    type(lyrics, ' ' + verse + ' ');
    expect(buttonNamed('Get codes')!.disabled).toBe(false);
    type(lyrics, verse + 'a');
    expect(buttonNamed('Get codes')!.disabled).toBe(true);
    click(instrumentalSwitch()!);
    click(buttonNamed('Get codes')!);
    await flush();
    expect(posts[0].body.request).toMatchObject({ style: caption, lyrics: '', instrumental_only: true });
  });

  it('uses the current HOT-Step draft offline without changing subsequent streamed Create', async () => {
    const { posts, render, music_source, onGenerateFlashStream } = await renderFlash('hotstep');
    expect(buttonNamed('Score only')).toBeUndefined();
    render(true);
    expect(buttonNamed('Get codes')!.disabled).toBe(true);
    render(false);
    const style = field('textarea[data-create-field="style"]')!;
    type(style, ' ');
    expect(buttonNamed('Get codes')!.disabled).toBe(true);
    type(style, '  new funk, ');
    click(instrumentalSwitch()!);
    expect(posts).toHaveLength(0);
    click(buttonNamed('Get codes')!);
    await flush();
    const parameters = { adapter: 'soft', adapter_scale: 0.6, flash_solver: 'custom', stream: false };
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ url: '/v1/music/recipes/hotstep/compose', body: { model, stop_after: 'semantic',
      request: { music_source, style: 'new funk', lyrics: '', instrumental_only: true, seed: 42, duration_seconds: 63 } } });
    expect(posts[0].body.request.parameters).toEqual(parameters);
    expect(sent).toHaveLength(0);
    expect(onGenerateFlashStream).not.toHaveBeenCalled();
    click(buttonNamed('create')!);
    expect(onGenerateFlashStream).toHaveBeenCalledExactlyOnceWith({
      ...posts[0].body.request, parameters: { ...parameters, stream: true, redo: true },
    });
  });

  const maxScore = 'K:C\nz|%a' + 'я'.repeat(16380);
  it.each([
    ['missing key', 'X:1\nCDEF|'],
    ['empty key', 'K: % C\nCDEF|'],
    ['incomplete bar', 'CDEF|\nK:C\nCDEF % |'],
    ['annotations only', 'K:C\nw: ABC|\n"Am"!accent!+C+[K:G]|'],
    ['opening marker', abc + '<abc>'],
    ['closing marker', abc + '</abc>'],
    ['control marker', abc + '<|'],
    ['null byte', abc + '\0'],
    ['oversized UTF-8', maxScore + 'a'],
  ])('blocks active Flash ABC with %s but ignores it when disabled', async (_, savedScore) => {
    const { posts } = await renderFlash('audio.cpp', { savedScore });
    expect(buttonNamed('Get codes')!.disabled).toBe(true);
    expect(buttonNamed('Score only')).toBeUndefined();
    click(buttonNamed('Get codes')!);
    expect(posts).toHaveLength(0);
    click(host.querySelector('[role="switch"][aria-label="Use the saved score (ABC)"]')!);
    expect(buttonNamed('Score only')!.disabled).toBe(false);
    click(buttonNamed('Get codes')!);
    await flush();
    expect(posts).toHaveLength(1);
    expect(posts[0].body.request).not.toHaveProperty('abc');
  });

  it('accepts a complete rest bar at the Flash ABC byte limit', async () => {
    const { posts } = await renderFlash('audio.cpp', { savedScore: maxScore });
    click(buttonNamed('Get codes')!);
    await flush();
    expect(posts[0].body.request.abc).toBe(maxScore);
  });

  it('uses only active saved ABC and allows audio.cpp score generation when enabled', async () => {
    const { posts, music_source, onGenerateFlashStream } = await renderFlash('audio.cpp', { savedScore: abc });
    expect(buttonNamed('Score only')).toBeUndefined();
    click(buttonNamed('Get codes')!);
    await flush();
    expect(posts[0]).toMatchObject({ url: '/v1/music/recipes/audio.cpp/compose', body: { model, stop_after: 'semantic',
      request: { music_source, abc, lyrics: 'Sunrise', parameters: { hoppou_v3_scale: 0.4, stream: false } } } });
    click(host.querySelector('[role="switch"][aria-label="Use the saved score (ABC)"]')!);
    click(buttonNamed('Score only')!);
    await flush();
    expect(posts[1].body).toMatchObject({ stop_after: 'abc', request: { parameters: { generate_score: true } } });
    expect(posts[1].body.request).not.toHaveProperty('abc');
    click(host.querySelector('[role="switch"][aria-label="Generate score"]')!);
    expect(buttonNamed('Score only')).toBeUndefined();
    expect(sent).toHaveLength(0);
    expect(onGenerateFlashStream).not.toHaveBeenCalled();
  });
});

describe('optional HOT-Step Flash hiss reduction', () => {
  const catalogue = '/v1/music/native/hotstep/profiles';
  const model = 'ace-flash';
  const install = `/v1/music/native/hotstep/${model}/install`;
  const writes: string[] = [];
  let nativeReads: number;
  let pendingInstall: Promise<Response> | undefined;
  let pendingCatalogue: Promise<void> | undefined;
  let state: 'missing' | 'failed' | 'installing' | 'ready';

  function renderFlash(id = model, timestamp = 1, props: PanelProps = {}) {
    const song = { title: 'Take', ditModel: 'hotstep', style: 'funk', lyrics: 'Sunrise',
      generationParams: { music_source: { kind: 'native', engine: 'hotstep', model: id }, parameters: { hissy_strength: 0.3 } },
    } as Song;
    act(() => root.render(panel({ musicEngine: 'hotstep', initialData: { song, timestamp }, ...props })));
  }

  beforeEach(() => {
    queryClient.clear();
    writes.length = 0;
    nativeReads = 0;
    pendingInstall = undefined;
    pendingCatalogue = undefined;
    state = 'missing';
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST' || init?.method === 'DELETE') {
        writes.push(`${init.method} ${url} ${init.body}`);
        if (init.method === 'POST' && pendingInstall) return pendingInstall;
        if (state === 'failed') return Response.json({ error: 'No space' }, { status: 409 });
        state = init.method === 'DELETE' ? 'missing' : 'ready';
        return Response.json({ ready: true });
      }
      if (url !== catalogue) return Response.json({});
      if (!new Headers(init?.headers).has('x-hub-skip')) nativeReads++;
      else if (pendingCatalogue) await pendingCatalogue;
      const installing = state === 'installing';
      const ready = state === 'ready';
      const recipe = { ...nightNative, family: 'ace_music', title: 'ACE Flash', abc: false, adapter_runtime: 'flash-corpus',
        fields: [...nightNative.fields, nightRecipe.fields[0], ...(ready ? [{ key: 'hissy_strength', type: 'number', control: 'slider',
          min: 0, max: 1, step: 0.1, default: 0, label: { en: 'Hiss strength' } }] : [])] };
      return Response.json({ engine: 'hotstep', engine_installed: true, profiles: [
        { id: model, recipe, ready: !installing, installing, missing: [], adapters: ['soft'], installable: true,
          install_path: install, hissyfilter: { ready, missing_bytes: ready ? 0 : 100000000 } },
        { id: 'legacy', recipe: { ...recipe, variant: 'Legacy' }, ready: true, missing: [], installable: true,
          install_path: '/v1/music/native/hotstep/legacy/install' },
      ] });
    }));
  });

  it('routes only the explicit streamed Create to Flash, not continuous repeats', async () => {
    const onGenerateFlashStream = vi.fn();
    renderFlash(model, 1, { onGenerateFlashStream, activeJobCount: 2 });
    await flush();
    click(host.querySelector('button[aria-label="More: create without stopping"]')!);
    click(document.querySelector('[role="switch"][aria-label="Create without stopping"]')!);
    click(buttonNamed('create')!);
    expect(onGenerateFlashStream).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      parameters: expect.objectContaining({ stream: true }), music_source: { kind: 'native', engine: 'hotstep', model },
    }));
    expect(sent).toHaveLength(0);
    renderFlash(model, 1, { onGenerateFlashStream, activeJobCount: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0].parameters?.stream).toBe(true);
    expect(onGenerateFlashStream).toHaveBeenCalledOnce();
  });

  it.each(['disabled', 'offline'])('uses ordinary Create when Flash is %s', async mode => {
    const onGenerateFlashStream = vi.fn();
    renderFlash(model, 1, { onGenerateFlashStream });
    await flush();
    if (mode === 'offline') chooseOption('Adapter', 'soft');
    else click(host.querySelector('[role="switch"][aria-label="Stream"]')!);
    click(buttonNamed('create')!);
    expect(sent).toHaveLength(1);
    expect(onGenerateFlashStream).not.toHaveBeenCalled();
  });

  it('does not claim streaming audio.cpp recipes from other families', async () => {
    nightCatalogues();
    const onGenerateFlashStream = vi.fn();
    act(() => root.render(panel({ musicEngine: 'audio.cpp', onGenerateFlashStream })));
    await flush();
    type(field('textarea[data-create-field="style"]')!, 'indie');
    click(buttonNamed('create')!);
    expect(sent).toHaveLength(1);
    expect(sent[0].parameters?.stream).toBe(true);
    expect(onGenerateFlashStream).not.toHaveBeenCalled();
  });

  it('generates without the filter, downloads it separately and uses the returned slider', async () => {
    renderFlash();
    await vi.waitFor(async () => { await flush(); expect(buttonNamed('Hiss reduction')).toBeDefined(); });
    click(buttonNamed('create')!);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty('parameters.hissy_strength');
    expect(sent[0].parameters?.stream).toBe(true);
    click(buttonNamed('Hiss reduction')!);
    const slider = 'input[type="range"][aria-label="Hiss strength"]';
    await vi.waitFor(async () => { await flush(); expect(field(slider)).toBeTruthy(); });
    expect(writes).toEqual([`POST ${install}?hissyfilter=true ${JSON.stringify({ model })}`]);
    expect(sent).toHaveLength(1);
    type(field(slider)!, '0.7');
    click(buttonNamed('create')!);
    expect(sent.at(-1)?.parameters).toMatchObject({ hissy_strength: 0.7 });
  });

  it('keeps generation available on rejection and hides the offer for LoRA and legacy profiles', async () => {
    state = 'failed';
    renderFlash();
    await vi.waitFor(async () => { await flush(); expect(buttonNamed('Hiss reduction')).toBeDefined(); });
    click(buttonNamed('Hiss reduction')!);
    await flush();
    expect(writes).toHaveLength(1);
    click(buttonNamed('create')!);
    expect(sent).toHaveLength(1);
    chooseOption('Adapter', 'soft');
    expect(buttonNamed('Hiss reduction')).toBeUndefined();
    renderFlash('legacy', 2);
    await flush();
    expect(buttonNamed('Hiss reduction')).toBeUndefined();
    click(buttonNamed('create')!);
    expect(sent.at(-1)?.music_source).toMatchObject({ model: 'legacy' });
  });

  it('keeps cancellation when LoRA is selected before the install request returns', async () => {
    let confirmInstall!: (response: Response) => void;
    pendingInstall = new Promise(resolve => { confirmInstall = resolve; });
    renderFlash();
    await vi.waitFor(async () => { await flush(); expect(buttonNamed('Hiss reduction')).toBeDefined(); });
    click(buttonNamed('Hiss reduction')!);
    chooseOption('Adapter', 'soft');
    expect(host.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
    state = 'installing';
    confirmInstall(Response.json({ installing: true }));
    await vi.waitFor(async () => { await flush(); expect(buttonNamed('cancelDownload')).toBeDefined(); });
    click(buttonNamed('cancelDownload')!);
    await vi.waitFor(async () => { await flush(); expect(buttonNamed('cancelDownload')).toBeUndefined(); });
    expect(writes).toEqual([
      `POST ${install}?hissyfilter=true ${JSON.stringify({ model })}`,
      `DELETE /v1/music/native/hotstep/install ${JSON.stringify({ model })}`,
    ]);
    expect(buttonNamed('Hiss reduction')).toBeUndefined();
  });

  it('blocks a duplicate install from stale idle data and allows cancellation after the catalogue catches up', async () => {
    state = 'installing';
    const queryKey = ['catalogue', catalogue];
    queryClient.setQueryData(queryKey, { models: [
      { id: model, ready: true, installing: false, hissyfilter: { ready: false, missing_bytes: 100000000 } },
    ] });
    let releaseCatalogue!: () => void;
    pendingCatalogue = new Promise<void>(resolve => { releaseCatalogue = resolve; });
    renderFlash();
    await vi.waitFor(async () => {
      await flush();
      expect(queryClient.getQueryState(queryKey)?.fetchStatus).toBe('fetching');
      expect(buttonNamed('Hiss reduction')?.disabled).toBe(true);
    });
    click(buttonNamed('Hiss reduction')!);
    expect(writes).toEqual([]);
    releaseCatalogue();
    await vi.waitFor(async () => { await flush(); expect(buttonNamed('cancelDownload')?.disabled).toBe(false); });
    click(buttonNamed('cancelDownload')!);
    await vi.waitFor(async () => { await flush(); expect(buttonNamed('Hiss reduction')?.disabled).toBe(false); });
    expect(writes).toEqual([`DELETE /v1/music/native/hotstep/install ${JSON.stringify({ model })}`]);
  });

  it('does not refresh an active profile from a stale idle catalogue while settings are folded', async () => {
    localStorage.setItem('studio.createFolded', JSON.stringify(['native-settings']));
    queryClient.setQueryData(['catalogue', catalogue], { models: [
      { id: model, ready: true, installing: false, hissyfilter: { ready: false, missing_bytes: 100000000 } },
    ] });
    state = 'installing';
    renderFlash();
    await flush();
    await flush();
    expect(host.querySelector('[data-create-field="parameters"]')).toBeNull();
    expect(nativeReads).toBe(1);
  });

  it.each(['ready', 'missing'] as const)('restores generation when a folded filter download ends: %s', async terminal => {
    state = 'installing';
    renderFlash();
    await vi.waitFor(async () => { await flush(); expect(buttonNamed('cancelDownload')).toBeDefined(); });
    const card = host.querySelector('[data-create-field="parameters"]')!.parentElement!.parentElement!;
    click(card.querySelector('button[aria-expanded="true"]')!);
    expect(host.querySelector('[data-create-field="parameters"]')).toBeNull();
    state = terminal;
    await vi.waitFor(async () => {
      await flush();
      expect(nativeReads).toBe(2);
      expect(buttonNamed('create')?.disabled).toBe(false);
      expect(createHeld()).toBe(false);
    }, { timeout: 3000 });
    expect(host.querySelector('[data-create-field="parameters"]')).toBeNull();
    click(buttonNamed('create')!);
    expect(sent).toHaveLength(1);
    if (terminal === 'ready') expect(sent[0].parameters).toMatchObject({ hissy_strength: 0.3 });
    else expect(sent[0]).not.toHaveProperty('parameters.hissy_strength');
  });

  it('shows one cancellation during a filter download even with LoRA and restores generation', async () => {
    state = 'installing';
    renderFlash();
    await vi.waitFor(async () => { await flush(); expect(buttonNamed('cancelDownload')).toBeDefined(); });
    chooseOption('Adapter', 'soft');
    expect(host.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
    click(buttonNamed('cancelDownload')!);
    await vi.waitFor(async () => { await flush(); expect(buttonNamed('cancelDownload')).toBeUndefined(); });
    expect(writes).toEqual([`DELETE /v1/music/native/hotstep/install ${JSON.stringify({ model })}`]);
    click(buttonNamed('create')!);
    expect(sent.at(-1)?.parameters).toMatchObject({ adapter: 'soft' });
  });
});

it('restores HOT-Step cover source and lead sheet from a saved take', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url === '/v1/music/native/hotstep/profiles' ? {
    engine: 'hotstep', engine_installed: true,
    profiles: [{ id: 'heartmula-mulacover', label: 'MuLaCover · HOT-Step · BF16', ready: true, missing: [] }],
  } : {})));
  const abc = 'X:1\nQ:1/4=120\nK:C\nV:Vocal\n|"C"C E G c|';
  const song = {
    title: 'HOT-Step cover', ditModel: 'hotstep', style: 'folk', lyrics: '[Verse] Morning',
    generationParams: {
      music_source: { kind: 'native', engine: 'hotstep', model: 'heartmula-mulacover' },
      cover_of: 'recording-original', abc, duration_seconds: 4, seed: 42, steps: 10, guidance_scale: 1.5, output_format: 'flac',
    },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'hotstep', initialData: { song, timestamp: 1 } })));
  await flush();
  const score = [...host.querySelectorAll('textarea')].find(field => field.closest('label')?.textContent?.includes('Cover score'));
  expect(score?.value).toBe(abc);
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({
    music_source: { kind: 'native', engine: 'hotstep', model: 'heartmula-mulacover' }, cover_of: 'recording-original',
    abc, duration_seconds: 4, steps: 10, seed: 42, cfg_scale: 1.5, output_format: 'flac',
  });
});

it('bypasses an invalid HOT-Step score only while codes are present and keeps newer codes on undo', async () => {
  const model = 'hotstep-yue2-q4-k-m';
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/v1/score/check') return Response.json({ problem: { code: 'no_voice_bars', fixable: false } });
    if (url === '/v1/music/native/hotstep/profiles') return Response.json({
      engine: 'hotstep', engine_installed: true,
      profiles: [{ id: model, label: 'YuE2 HOT-Step', ready: true, missing: [] }],
    });
    return Response.json({});
  }));
  const music_source = { kind: 'native', engine: 'hotstep', model };
  const abc = 'X:1\nK:C\n';
  const song = { title: 'Take', ditModel: 'hotstep', style: 'pop', lyrics: 'Morning',
    generationParams: { music_source, cot: 'full', abc } } as Song;
  act(() => root.render(panel({ musicEngine: 'hotstep', initialData: { song, timestamp: 1 } })));
  await flush();
  const codes = () => field('textarea[aria-label="semanticTokens"]')!;
  const checkBlocked = () => vi.waitFor(async () => {
    await flush();
    expect(host.textContent).toContain('scoreNoVoiceBars');
    expect(buttonNamed('create')!.disabled).toBe(true);
  }, { timeout: 3000 });
  await checkBlocked();
  type(codes(), '1,2');
  expect(buttonNamed('create')!.disabled).toBe(false);
  click(buttonNamed('scoreChangeMelody')!);
  expect(codes().value).toBe('');
  type(codes(), '3,4');
  click(buttonNamed('scoreUndo')!);
  click(buttonNamed('create')!);
  expect(sent[0]).toMatchObject({ semantic_tokens: '3,4', abc: abc.trim(), cot: 'full' });
  type(codes(), '');
  await checkBlocked();
});

it('validates pasted HOT-Step YuE2 codes with planning off and restores guidance when cleared', async () => {
  const model = 'hotstep-yue2-q4-k-m';
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    engine: 'hotstep', engine_installed: true,
    profiles: [{ id: model, label: 'YuE2 HOT-Step', ready: true, missing: [], lyrics_guidance: true }],
  })));
  const music_source = { kind: 'native', engine: 'hotstep', model };
  const song = { title: 'Take', ditModel: 'hotstep', style: 'pop', lyrics: 'Morning',
    generationParams: { music_source, cot: 'off', duration_seconds: 1, parameters: { cfg_lyrics: 3, plan_follow_tags: true } } } as Song;
  act(() => root.render(panel({ musicEngine: 'hotstep', initialData: { song, timestamp: 1 } })));
  await flush();
  const codes = () => field('textarea[aria-label="semanticTokens"]')!;
  for (const invalid of ['1 2 3', '-1', '32768', '1, ,3', '1,', Array(26).fill('0').join(',')]) {
    type(codes(), invalid);
    expect(codes().getAttribute('aria-invalid')).toBe('true');
    expect(createHeld()).toBe(true);
  }
  click(buttonNamed('create')!);
  expect(sent).toHaveLength(0);
  type(codes(), '0, \n32767');
  type(field('textarea[aria-label="styleCardTitle"]')!, '');
  expect(createHeld()).toBe(true);
  type(field('textarea[aria-label="styleCardTitle"]')!, 'pop');
  click(buttonNamed('create')!);
  expect(sent[0]).toMatchObject({ music_source, semantic_tokens: '0, \n32767', duration_seconds: 1, cot: 'off' });
  expect(sent[0]).not.toHaveProperty('parameters');
  for (const empty of ['  ', '']) {
    type(codes(), empty);
    click(buttonNamed('create')!);
    expect(sent.at(-1)).not.toHaveProperty('semantic_tokens');
    expect(sent.at(-1)?.parameters).toEqual({ cfg_lyrics: 3 });
  }
});

it.each([
  { mode: 'default', saved: false, bypass: {} },
  { mode: 'replay', saved: true, bypass: {} },
  { mode: 'off', saved: true, bypass: { cot: 'off' } },
  { mode: 'ABC', saved: true, bypass: { abc: 'X:1\nK:C\nCDEF|' } },
  { mode: 'tokens', saved: true, bypass: { semantic_tokens: '1,2,3' } },
])('sends HOT-Step YuE2 tag planning only when active: $mode', async ({ mode, saved, bypass }) => {
  const model = 'hotstep-yue2-q4-k-m';
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    engine: 'hotstep', engine_installed: true,
    profiles: [{ id: model, label: 'YuE2 HOT-Step', ready: true, missing: [], lyrics_guidance: true }],
  })));
  const music_source = { kind: 'native', engine: 'hotstep', model };
  const song = {
    title: 'Tagged take', ditModel: 'hotstep', style: 'piano pop', lyrics: '[Verse]\nHold the light\n[Chorus]\nShine',
    generationParams: { music_source, cot: 'full', ...bypass,
      abc_sampling: { temperature: 0.7 },
      parameters: { cfg_lyrics: 3, lyrics_guidance_scale: 1, ...(saved ? { plan_follow_tags: true } : {}) } },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'hotstep', initialData: { song, timestamp: 1 } })));
  await flush();
  const choice = () => document.querySelector<HTMLInputElement>('input[name="plan_follow_tags"]')!;
  expect(choice().checked).toBe(saved);
  expect(choice().disabled).toBe(Object.keys(bypass).length > 0);
  expect(listField('Score variety')).toBeNull();
  click(buttonNamed('create')!);
  expect(sent.at(-1)).not.toHaveProperty('abc_sampling');
  expect(sent.at(-1)).toMatchObject({ music_source, ...bypass });
  expect(sent.at(-1)?.parameters).toEqual(mode === 'tokens' ? undefined
    : mode === 'replay' ? { cfg_lyrics: 3, plan_follow_tags: true } : { cfg_lyrics: 3 });
  if (mode === 'default') {
    click(choice());
    click(buttonNamed('create')!);
    expect(sent.at(-1)?.parameters).toEqual({ cfg_lyrics: 3, plan_follow_tags: true });
    click(host.querySelector('button[aria-label="resetCreateForm"]')!);
    await flush();
    expect(choice().checked).toBe(false);
    type(field('textarea[aria-label="styleCardTitle"]')!, 'piano pop');
    type(field('textarea[aria-label="lyrics"]')!, '[Verse]\nNew words');
    const before = sent.length;
    click(buttonNamed('create')!);
    expect(sent).toHaveLength(before + 1);
    expect(sent.at(-1)?.music_source).toEqual(music_source);
    expect(sent.at(-1)?.parameters?.plan_follow_tags).toBeUndefined();
  }
});

it.each(['yue2-cpp', 'openrouter'] as const)('clears HOT-Step tag planning when reusing %s settings', async ditModel => {
  const model = 'hotstep-yue2-q4-k-m';
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    engine: 'hotstep', engine_installed: true,
    profiles: [{ id: model, label: 'YuE2 HOT-Step', ready: true, missing: [] }],
  })));
  const music_source = { kind: 'native', engine: 'hotstep', model };
  const song = { title: 'Tagged take', ditModel: 'hotstep', style: 'pop', lyrics: '[Verse]\nShine',
    generationParams: { music_source, cot: 'full' } } as Song;
  act(() => root.render(panel({ musicEngine: 'hotstep', initialData: { song, timestamp: 1 } })));
  await flush();
  const choice = () => host.querySelector<HTMLInputElement>('input[name="plan_follow_tags"]')!;
  click(choice());
  expect(choice().checked).toBe(true);
  const other = { ...song, ditModel, title: 'Other take', generationParams: { cot: 'full' } } as Song;
  act(() => root.render(panel({ musicEngine: 'hotstep', initialData: { song: other, timestamp: 2 } })));
  await flush();
  expect(choice().checked).toBe(false);
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ music_source });
  expect(sent.at(-1)?.parameters?.plan_follow_tags).toBeUndefined();
});

it('restores a HOT-Step YuE2 score with its own sampling and no cover source', async () => {
  const model = 'hotstep-yue2-q4-k-m';
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    engine: 'hotstep', engine_installed: true,
    profiles: [{ id: model, label: 'YuE2 · HOT-Step', ready: true, missing: [] }],
  })));
  const music_source = { kind: 'native', engine: 'hotstep', model };
  const abc = 'X:1\nK:C\nCDEF|';
  const song = {
    title: 'YuE2 take', ditModel: 'hotstep', style: 'piano pop', lyrics: 'Hold the light',
    generationParams: { music_source, abc, cot: 'melody', duration_seconds: 4, seed: 1221, steps: 2,
      semantic_sampling: { min_tokens: 100, max_tokens: 100 } },
  } as Song;
  act(() => root.render(panel({ musicEngine: 'hotstep', initialData: { song, timestamp: 1 } })));
  await flush();
  expect(field('textarea[aria-label="scoreCardTitle"]')?.value).toBe(abc);
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ music_source, abc, cot: 'melody', steps: 2, seed: 1221,
    semantic_sampling: { min_tokens: 100, max_tokens: 100 } });
  expect(sent.at(-1)?.cover_of).toBeUndefined();
});

it('switches a YuE2 model from its local runtime and back using the engine selector', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url === '/v1/music/audio-cpp/models' ? {
    engine: 'audio.cpp', engine_installed: true, models: [{ id: 'yue2', ready: true, missing: [] }],
  } : url === '/v1/music/native/hotstep/profiles' ? {
    engine: 'hotstep', engine_installed: true, profiles: [{ id: 'hotstep-yue2-q4-k-m', ready: true, missing: [] }],
  } : {})));
  function Editor() {
    const [route, choose] = React.useState<NonNullable<React.ComponentProps<typeof CreatePanel>['musicEngine']>>('local');
    return panel({ musicEngine: route, onMusicEngineChange: choose });
  }
  act(() => root.render(<Editor />));
  await flush();
  expect(engineValues()).toEqual(['local', 'audio.cpp', 'hotstep']);
  chooseEngine('hotstep');
  await flush();
  expect(chosenEngine()).toBe('hotstep');
  chooseEngine('audio.cpp');
  await flush();
  expect(chosenEngine()).toBe('audio.cpp');
  chooseEngine('local');
  await flush();
  expect(chosenEngine()).toBe('local');
});

const integratedPairs = [
  { family: 'local', engine: 'local', dit: 'yue2-cpp', source: { kind: 'local' } },
  { family: 'local', engine: 'audio.cpp', dit: 'audio.cpp', model: 'yue2', source: { kind: 'audio_cpp', model: 'yue2' } },
  { family: 'local', engine: 'hotstep', dit: 'hotstep', model: 'hotstep-yue2-q4-k-m', source: { kind: 'native', engine: 'hotstep', model: 'hotstep-yue2-q4-k-m' } },
  { family: 'acestep-cpp', engine: 'acestep-cpp', dit: 'acestep-cpp', model: 'original', source: { kind: 'native', engine: 'acestep-cpp', model: 'original' } },
  { family: 'acestep-cpp', engine: 'audio.cpp', dit: 'audio.cpp', model: 'ace_step', source: { kind: 'audio_cpp', model: 'ace_step' } },
  { family: 'acestep-cpp', engine: 'hotstep', dit: 'hotstep', model: 'hotstep-ace-step-1.5', source: { kind: 'native', engine: 'hotstep', model: 'hotstep-ace-step-1.5' } },
] as const;

it.each(integratedPairs)('integrated U3 Create and Reuse $family × $engine', async fixture => {
  const calls: Array<YueRequest['music_source']> = [];
  const titles = ['yue2', 'ace_step', 'hotstep-yue2-q4-k-m', 'hotstep-ace-step-1.5', 'original'];
  const profiles = Object.fromEntries(titles.map(id => [id, { id, label: id, ready: true, missing: [] }]));
  let status: Record<string, unknown> = { instance_id: 'u3', revision: 0, active: { kind: 'local' }, stage: 'idle', elapsed_ms: 0 };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/v1/music/pair') {
      if (init?.method === 'POST') {
        const { music_source } = JSON.parse(String(init.body));
        calls.push(music_source);
        status = { ...status, revision: calls.length, requested: music_source, active: music_source, stage: 'ready' };
      }
      return Response.json(status);
    }
    if (url === '/v1/music/audio-cpp/models') return Response.json({ engine: 'audio.cpp', engine_installed: true, models: [profiles.yue2, profiles.ace_step] });
    if (url === '/v1/music/native/hotstep/profiles') return Response.json({ engine: 'hotstep', engine_installed: true, profiles: [profiles['hotstep-yue2-q4-k-m'], profiles['hotstep-ace-step-1.5']] });
    if (url.includes('/profiles')) return Response.json({ engine: 'acestep-cpp', engine_installed: true, profiles: [profiles.original] });
    return Response.json({});
  }));
  type Engine = NonNullable<React.ComponentProps<typeof CreatePanel>['musicEngine']>;
  let restore: (value: Song) => void = () => {};
  function Editor() {
    const [engine, setEngine] = React.useState<Engine>('local');
    const [initialData, setInitialData] = React.useState<{song: Song; timestamp: number} | undefined>();
    restore = song => {
      setEngine(song.ditModel === 'yue2-cpp' ? 'local' : song.ditModel as Engine);
      setInitialData({ song, timestamp: Date.now() });
    };
    return panel({ musicEngine: engine, onMusicEngineChange: setEngine, initialData });
  }
  const selector = (label: string) => [...host.querySelectorAll('label')].find(node => node.textContent?.startsWith(label))!.querySelector('select')!;
  const choose = (label: string, value: string) => act(() => {
    const input = selector(label);
    input.value = value;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  act(() => root.render(<Editor />));
  await flush();
  if (fixture.family !== 'local') {
    pickModel('ACE-Step');
    await flush();
  }
  expect(engineValues()).toEqual(
    fixture.family === 'local' ? ['local','audio.cpp','hotstep'] : ['acestep-cpp','hotstep','audio.cpp'],
  );
  if (chosenEngine() !== fixture.engine) {
    chooseEngine(fixture.engine);
    await flush();
  }
  if (fixture.engine === 'acestep-cpp') {
    chooseSet('original');
    await flush();
  }
  type(field('textarea[aria-label="styleCardTitle"]')!, 'warm piano pop');
  type(field('textarea[aria-label="lyrics"]')!, 'The light is ours');
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ music_source: fixture.source, style: 'warm piano pop', lyrics: 'The light is ours' });
  chooseEngine(fixture.engine === 'hotstep' ? 'audio.cpp' : 'hotstep');
  await flush();
  const song = {
    title: 'Saved U3 fixture', style: 'quiet guitar', lyrics: 'Keep the original words', ditModel: fixture.dit,
    ...('model' in fixture ? { lmModel: fixture.model } : {}),
    generationParams: { music_source: fixture.source, duration_seconds: 12, steps: 13, seed: 314, cfg_scale: 3.5,
      ...(fixture.family === 'local' ? { abc: 'X:1\nK:C\nCDEF|', cot: 'melody' } : {}) },
  } as Song;
  act(() => restore(song));
  await flush();
  expect(chosenEngine()).toBe(fixture.engine);
  expect(calls.at(-1)).toEqual(fixture.source);
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ music_source: fixture.source, style: song.style,
    lyrics: song.lyrics, steps: 13, seed: 314,
    duration_seconds: 12,
    ...(fixture.family === 'local' ? { abc: 'X:1\nK:C\nCDEF|', cot: 'melody' } : {}),
  });
});

describe('the Create button', () => {
  it('can scroll the fields and the Create footer together in a short window', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/setup/update') return Response.json({ plan: { show: false, added: [], updated: [] } });
      if (url.startsWith('/v1/hub/state?')) return Response.json({ items: [], telemetry: { acknowledged: true } });
      if (['/v1/library/playlists', '/v1/music/jobs', '/v1/music/jobs/ended'].includes(url)) return Response.json([]);
      return Response.json({});
    }));
    const originalUrl = window.location.href;
    const originalState = window.history.state;
    window.history.replaceState(null, '', '/');
    try {
      await act(async () => root.render(<AuthProvider><ResponsiveProvider><App /></ResponsiveProvider></AuthProvider>));
      await flush();

      const main = host.querySelector('main')!;
      const button = main.querySelector('footer button[aria-keyshortcuts="Control+Enter Meta+Enter"]')!;
      const footer = button.closest('footer')!;
      const scrollport = footer.parentElement!;
      expect([...scrollport.classList]).toEqual(expect.arrayContaining([
        'min-h-0', 'flex-1', '[@media(max-height:720px)]:overflow-y-auto',
      ]));
      const fields = scrollport.firstElementChild!;
      expect(fields.querySelector('[data-create-field="style"]')).not.toBeNull();
      expect([...fields.classList]).toEqual(expect.arrayContaining([
        'min-h-0', 'overflow-y-auto',
        '[@media(max-height:720px)]:flex-[1_0_auto]', '[@media(max-height:720px)]:overflow-visible',
      ]));

      expect(scrollport.closest('.overflow-hidden, .overflow-y-hidden')).toBe(main);
      const shell = host.firstElementChild!;
      expect([...shell.classList]).toEqual(expect.arrayContaining(['absolute', 'inset-0', 'flex', 'flex-col']));
      for (let wrapper = scrollport.parentElement; wrapper && wrapper !== shell; wrapper = wrapper.parentElement) {
        expect([...wrapper.classList]).toEqual(expect.arrayContaining(['flex', 'min-h-0']));
        expect(wrapper.classList.contains('h-full')).toBe(false);
      }
    } finally {
      act(() => root.render(null));
      queryClient.clear();
      window.history.replaceState(originalState, '', originalUrl);
    }
  });

  it('takes the person to the style when nothing is written and starts nothing', async () => {
    act(() => root.render(panel({})));
    await flush();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    click(buttonNamed('create')!);
    expect(sent).toHaveLength(0);
    expect(host.querySelector('[data-create-field="style"] ~ [role="alert"], [role="alert"]')?.textContent).toContain('styleOrLyricsRequired');
    type(field('textarea[data-create-field="style"]')!, 'calm folk');
    expect([...host.querySelectorAll('[role="alert"]')].some(alert => alert.textContent?.includes('styleOrLyricsRequired'))).toBe(false);
    expect(document.activeElement?.getAttribute('data-create-field')).toBe('style');
  });

  it('opens a folded card to show the empty field in it', async () => {
    localStorage.setItem('studio.createFolded', JSON.stringify(['style']));
    act(() => root.render(panel({})));
    await flush();
    expect(host.querySelector('[data-create-field="style"]')).toBeNull();
    click(buttonNamed('create')!);
    expect(sent).toHaveLength(0);
    expect(document.activeElement?.getAttribute('data-create-field')).toBe('style');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('styleOrLyricsRequired');
    localStorage.removeItem('studio.createFolded');
  });

  it('starts a song with Ctrl+Enter from a field of the form, and not from a dialog', async () => {
    act(() => root.render(panel({})));
    await flush();
    const style = field('textarea[data-create-field="style"]')!;
    type(style, 'calm folk');
    act(() => { style.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })); });
    await flush();
    expect(sent).toHaveLength(1);
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const inside = document.createElement('input');
    dialog.append(inside);
    host.querySelector('section')!.append(dialog);
    act(() => { inside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })); });
    await flush();
    expect(sent).toHaveLength(1);
  });

  it('names the number of songs in the queue', async () => {
    act(() => root.render(panel({ activeJobCount: 2 })));
    await flush();
    expect(host.querySelector('[aria-label="In the queue: 2"]')).not.toBeNull();
    expect(host.textContent).not.toContain('■');
  });

  it('keeps the destination playlist in its own picker above the button', async () => {
    act(() => root.render(panel({})));
    await flush();
    const picker = [...host.querySelectorAll('footer button[aria-haspopup="menu"]')]
      .find(button => button.textContent?.includes('Into playlist'));
    expect(picker?.textContent).toContain('Don’t add');
  });
});

it('submits the exact listed YuE2 score and two resolved seeds twice without old audio codes', async () => {
  const abc = 'X:1\nK:C\nCDEF|';
  const song = mapNativeLibrarySong({
    id: 'legacy', title: 'Repeat', engine_id: 'yue2-cpp', caption: 'folk', lyrics: 'Original',
    created_at: '1', updated_at: '1', generation_settings: { seed: 0, lm_seed: '4294967295', abc },
    metadata: { seed: 4 }, replay_available: true,
  });
  act(() => root.render(panel({ initialData: { song, timestamp: 1 } })));
  await flush();
  for (let i = 0; i < 2; i++) {
    click(buttonNamed('create')!);
    await flush();
    expect(sent).toHaveLength(i + 1);
    expect(sent[i]).toMatchObject({ seed: 0, lm_seed: 4294967295, abc, lyrics: 'Original', style: 'folk' });
    expect(sent[i]).not.toHaveProperty('semantic_tokens');
  }
});

it('refuses an inexact seed before changing the MCP form or drawing a replacement', async () => {
  act(() => root.render(panel({})));
  await flush();
  const set = (fields: Record<string, unknown>) => bridgeCommands.get('create_set')!({ fields });
  const read = () => bridgeCommands.get('create_get')!({});
  act(() => { set({ style: 'folk', seed: 0, lm_seed: 42, randomize_seed: false }); });
  expect(() => set({ style: 'jazz', seed: '9007199254740993' })).toThrow('seed');
  expect(read()).toMatchObject({ request: { style: 'folk', seed: 0, lm_seed: 42 } });
  type(field('input[aria-label="lmSeedYue"]')!, '9007199254740993');
  expect(read()).toMatchObject({ ready: false, request: null, error: expect.stringContaining('lmSeedYue') });
  expect(() => bridgeCommands.get('create_submit')!({})).toThrow('lmSeedYue');
  click(buttonNamed('create')!);
  expect(sent).toHaveLength(0);
  type(field('input[aria-label="lmSeedYue"]')!, '9007199254740991');
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ seed: 0, lm_seed: Number.MAX_SAFE_INTEGER });
});

it('sends the YuE2 lyric timing choice before the first score and keeps it while scoring is off', async () => {
  act(() => root.render(panel({})));
  await flush();
  const set = (fields: Record<string, unknown>) => act(() => { bridgeCommands.get('create_set')!({ fields }); });
  set({ style: 'folk', lyrics: 'First words', cot: 'full' });
  click(buttonNamed('advanced')!);
  const timing = () => host.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Words follow the score"]')!;
  expect(timing().disabled).toBe(false);
  expect(timing().getAttribute('aria-checked')).toBe('true');
  click(timing());
  expect(bridgeCommands.get('create_get')!({})).toMatchObject({
    fields: { lyric_timing: false }, request: { lyric_timing: false },
  });
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ lyric_timing: false });
  expect(sent.at(-1)).not.toHaveProperty('abc');
  set({ cot: 'off' });
  expect(timing().disabled).toBe(true);
  expect(timing().getAttribute('aria-checked')).toBe('false');
  set({ cot: 'full' });
  expect(timing().disabled).toBe(false);
  expect(timing().getAttribute('aria-checked')).toBe('false');
  click(buttonNamed('resetToDefaults')!);
  expect(timing().getAttribute('aria-checked')).toBe('true');
});

it('keeps lyric timing across new prompts, remounts and legacy songs until explicitly changed or reset', async () => {
  act(() => root.render(panel({})));
  await flush();
  const read = () => bridgeCommands.get('create_get')!({}) as { request: YueRequest };
  act(() => { bridgeCommands.get('create_set')!({ fields: { lyric_timing: false } }); });
  click(host.querySelector('button[title="resetPrompt"]')!);
  expect(read().request.lyric_timing).toBe(false);
  act(() => root.render(null));
  act(() => root.render(panel({})));
  await flush();
  expect(read().request.lyric_timing).toBe(false);

  const reuse = async (timestamp: number, generationParams: Record<string, unknown>) => {
    const song = { id: 'timing', title: 'Timing', ditModel: 'yue2-cpp', style: 'folk', lyrics: 'Words', generationParams } as Song;
    act(() => root.render(panel({ initialData: { song, timestamp } })));
    await flush();
  };
  await reuse(1, {});
  expect(read().request.lyric_timing).toBe(false);
  await reuse(2, { lyric_timing: 'true' });
  expect(read().request.lyric_timing).toBe(false);
  await reuse(3, { lyric_timing: true });
  expect(read().request).not.toHaveProperty('lyric_timing');
  await reuse(4, { lyric_timing: false });
  expect(read().request.lyric_timing).toBe(false);
  click(host.querySelector('button[aria-label="resetCreateForm"]')!);
  expect(bridgeCommands.get('create_get')!({})).toMatchObject({ fields: { lyric_timing: true } });
  expect(read().request).not.toHaveProperty('lyric_timing');
});

it('keeps saved duration and current library text when reusing a YuE2 song', async () => {
  const song = { id: 'old', title: 'Old', ditModel: 'yue2-cpp', style: 'folk', lyrics: 'New words',
    generationParams: { seed: 42, duration_seconds: 147, style: 'old style', lyrics: 'Old words' } } as Song;
  act(() => root.render(panel({ initialData: { song, timestamp: 1 } })));
  await flush();
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ seed: 42, duration_seconds: 147, style: 'folk', lyrics: 'New words' });
});

it('makes the random seed choice visible and reuses either saved or fresh seeds', async () => {
  const song = { id: 'seed-test', title: 'Seed test', ditModel: 'yue2-cpp', style: 'folk', lyrics: '', generationParams: { seed: 0, lm_seed: 42, abc: 'X:1\nK:C\nCDEF|', cot: 'melody' } } as Song;
  act(() => root.render(panel({ initialData: { song, timestamp: 1, seedMode: 'same' } })));
  await flush();
  const random = () => host.querySelector('[role="switch"][aria-label="randomizeSeed"]');
  expect(random()?.getAttribute('aria-checked')).toBe('false');
  click(buttonNamed('create')!);
  expect(sent.at(-1)).toMatchObject({ seed: 0, lm_seed: 42 });
  act(() => root.render(panel({ initialData: { song, timestamp: 2, seedMode: 'random' } })));
  await flush();
  expect(random()?.getAttribute('aria-checked')).toBe('true');
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  try {
    click(buttonNamed('create')!);
    expect(sent.at(-1)).toMatchObject({ seed: 0x80000000, lm_seed: 0x80000000 });
    expect(sent.at(-1)).not.toHaveProperty('abc');
    expect(sent.at(-1)).not.toHaveProperty('semantic_tokens');
  } finally { vi.restoreAllMocks(); }
});
