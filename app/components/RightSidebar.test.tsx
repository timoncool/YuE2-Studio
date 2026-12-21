import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RightSidebar } from './RightSidebar';
import type { Song } from '../types';
import { mapNativeLibrarySong } from '../services/nativeLibrary';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => ({
  lyricsSection: 'LYRICS', noLyricsSaved: 'No lyrics saved', instrumental: 'Instrumental', copy: 'Copy',
  semanticTokens: 'Audio codes', cotOff: 'No score',
}[key] ?? key) }) }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('../context/SongActionsContext', () => ({ useSongActions: () => ({}) }));
vi.mock('../services/adapters', () => ({ useAdapterLibrary: () => ({ installed: [], slots: [] }), usesFromSettings: () => [], localized: () => '' }));
vi.mock('../services/studioQueries', () => ({ useKaraokeStatus: () => ({ data: { ready: false } }) }));
vi.mock('./SongDropdownMenu', () => ({ SongDropdownMenu: () => null }));
vi.mock('./KaraokeAction', () => ({ KaraokeAction: () => null }));
vi.mock('./AlbumCover', () => ({ SongCover: () => <div>Cover</div> }));
vi.mock('./ScoreView', () => ({ ScoreView: () => null }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
const writeText = vi.fn(async () => undefined);
const rate = vi.fn();

function renderSong(lyrics: string, details: Partial<Song> = {}) {
  const song: Song = { id: 'song', title: 'A vocal recording', lyrics, style: '', coverUrl: '', duration: '1:00', createdAt: new Date(), isPublic: false, tags: [], ...details };
  act(() => root.render(<RightSidebar song={song} isLiked={song.liked} onUnlike={() => undefined} onRate={rate} />));
}

function mount(lyrics: string, details: Partial<Song> = {}) {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  renderSong(lyrics, details);
}

function lyricsSection(): HTMLElement {
  return Array.from(host.querySelectorAll('button[aria-expanded]')).find(node => node.textContent === 'LYRICS')!.parentElement!.parentElement!;
}

function copyButton(section: HTMLElement): HTMLButtonElement {
  return Array.from(section.querySelectorAll<HTMLButtonElement>('button')).find(node => node.textContent?.includes('Copy'))!;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.clearAllMocks();
});

it.each([
  { ditModel: 'acestep-cpp', expected: 'ACE-Step' },
  { ditModel: 'openrouter', expected: 'OpenRouter' },
  { ditModel: 'imported-audio', expected: 'importedAudio' },
  { ditModel: 'acestep-cpp', creator: 'Mira', expected: 'Mira' },
  { ditModel: 'yue2-cpp', expected: 'YuE2' },
])('shows $expected in the song header without generation settings', ({ expected, ...details }) => {
  mount('', details);
  expect(host.querySelector('header span')?.textContent).toBe(expected);
});

it('shows the recorded recipe and actual parameters rather than YuE2 and the latest defaults', () => {
  const saved = mapNativeLibrarySong({
    id: 'flash', title: 'Flash', caption: '', lyrics: '', audio_path: 'song.wav', created_at: '1',
    engine_id: 'hotstep', profile_id: 'hotstep-flash-q8_0',
    generation_settings: {
      steps: 15,
      recipe: { title: 'ACE Music V1 Flash', variant: 'Q8_0', groups: { lm: { en: 'LM' } }, fields: [
        { key: 'steps', type: 'integer', label: { en: 'DiT steps' } },
        { key: 'stream', type: 'boolean', label: { en: 'Streaming' } },
        { key: 'temperature', group: 'lm', type: 'number', label: { en: 'Temperature' } },
        { key: 'depth', type: 'integer', label: { en: 'Depth' }, default: 3 },
        { key: 'extra', type: 'integer', label: { en: 'Extra' }, default: 7 },
      ] },
      parameters: { depth: 2, steps: 15, stream: false, temperature: 0 },
    },
  });
  mount('', saved);
  expect(host.querySelector('header span')?.textContent).toBe('ACE Music V1 Flash · HOT-Step');
  const params = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]'))
    .find(node => node.textContent === 'songParamsBlock')!;
  if (params.getAttribute('aria-expanded') === 'false') act(() => params.click());
  const text = params.parentElement!.parentElement!.textContent;
  expect(text).toContain('ACE Music V1 Flash · Q8_0 · HOT-Step');
  expect(text).toContain('Depth2');
  expect(text).toContain('StreamingNo');
  expect(text).toContain('LM · Temperature0');
  expect(text).toContain('DiT steps15');
  expect(text).not.toContain('flowSteps');
  expect(text).not.toContain('OpenRouter');
  expect(text).not.toContain('Extra7');
  expect(text).not.toContain('YuE2');
});

describe('saved HOT-Step Flash plan', () => {
  function recording(plan: unknown, id = 'flash', engine = 'hotstep', family = 'ace_music') {
    return mapNativeLibrarySong({
      id, title: 'Flash', caption: '', lyrics: '', audio_path: 'song.wav', created_at: '1',
      engine_id: engine, profile_id: 'flash-q8_0',
      generation_settings: { recipe: { title: 'Flash', family, fields: [] }, plan },
    });
  }

  function openParams() {
    const toggle = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]'))
      .find(button => button.textContent === 'songParamsBlock')!;
    if (toggle.getAttribute('aria-expanded') === 'false') act(() => toggle.click());
  }

  const copyCodes = () => Array.from(host.querySelectorAll('button'))
    .find(button => button.textContent?.includes('Copy music codes'));

  it.each(['length', 'context'])('shows the %s limit and counts recoveries without codes or raw warnings', end => {
    mount('', recording({ music_end: end, warnings: ['private/path', 'private/path'] }));
    openParams();
    expect(host.textContent).toContain(`Generation stopped at the ${end} limit.`);
    expect(host.textContent).toContain('Loop recoveries: 2');
    expect(host.textContent).not.toContain('private/path');
    expect(copyCodes()).toBeUndefined();
  });

  it.each([1, 25, 26, 7500, 7501, 15000])('copies all %i codes and reports the required duration', async count => {
    const codes = Array.from({ length: count }, (_, index) => index % 2 ? 32767 : 0);
    mount('', recording({ music_codes: codes, music_end: 'eos', warnings: [] }));
    openParams();
    expect(copyCodes()?.textContent).toContain(`(${count})`);
    expect(host.textContent).not.toContain('0,32767');
    expect(host.textContent).not.toContain('Generation stopped');
    expect(host.textContent).not.toContain('Loop recoveries');
    if (count > 7500) {
      expect(host.textContent).toContain('The full sequence exceeds the 300 s maximum in YuE2 (HOT-Step).');
      expect(host.textContent).not.toContain('Set at least');
      expect(host.textContent).not.toContain('paste into');
    } else {
      expect(host.textContent).toContain(`paste into “Audio codes” (25/s). Set at least ${Math.ceil(count / 25)} s and select “No score”.`);
      expect(host.textContent).not.toContain('300 s maximum');
    }
    await act(async () => copyCodes()!.click());
    expect(writeText).toHaveBeenCalledExactlyOnceWith(codes.join(','));
    expect(host.querySelector('[role="status"]')?.textContent).toBe('copied');
  });

  it('rejects malformed codes without suppressing a recorded limit', () => {
    mount('', recording(undefined));
    openParams();
    expect(copyCodes()).toBeUndefined();
    for (const music_codes of [[], '1,2', [0, '1'], [null], [false], [-1], [1.5], [32768], Array(15001).fill(1)]) {
      renderSong('', recording({ music_codes, music_end: 'length', warnings: [42] }));
      expect(copyCodes()).toBeUndefined();
      expect(host.textContent).toContain('length limit');
      expect(host.textContent).not.toContain('Loop recoveries');
    }
  });

  it('ignores other engines, families and non-object plans', () => {
    const plan = { music_codes: [42], music_end: 'context', warnings: ['loop'] };
    mount('', recording(plan, 'other', 'audio.cpp'));
    openParams();
    for (const song of [recording(plan, 'other', 'audio.cpp'), recording(plan, 'old', 'hotstep', 'other'), recording([plan]), recording(null)]) {
      renderSong('', song);
      expect(copyCodes()).toBeUndefined();
      expect(host.textContent).not.toContain('context limit');
      expect(host.textContent).not.toContain('Loop recoveries');
    }
  });

  it('shows clipboard denial and isolates delayed results across selections', async () => {
    mount('', recording({ music_codes: [1] }));
    openParams();
    writeText.mockRejectedValueOnce(new Error('denied'));
    await act(async () => copyCodes()!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not copy music codes');
    renderSong('', recording({ music_codes: [2] }, 'second'));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    let finish!: () => void;
    writeText.mockImplementationOnce(() => new Promise<undefined>(resolve => { finish = () => resolve(undefined); }));
    act(() => copyCodes()!.click());
    renderSong('', recording({ music_codes: [3] }, 'third'));
    await act(async () => finish());
    expect(host.querySelector('[role="status"]')).toBeNull();
    await act(async () => copyCodes()!.click());
    expect(writeText).toHaveBeenLastCalledWith('3');
  });
});

it('shows the requested and actual durations of an older MiDasheng recording', () => {
  const saved = mapNativeLibrarySong({
    id: 'old-midas', title: 'Old MiDasheng recording', caption: 'Rain and piano', lyrics: '',
    audio_path: 'old.wav', created_at: '1', engine_id: 'audio.cpp', profile_id: 'q8_0',
    metadata: { duration_seconds: 1 },
    generation_settings: { music_source: { kind: 'audio_cpp', model: 'midashenglm_gen' }, duration_seconds: 5 },
  });
  mount('', saved);
  const params = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]'))
    .find(node => node.textContent === 'songParamsBlock');
  expect(params).toBeDefined();
  if (params!.getAttribute('aria-expanded') === 'false') act(() => params!.click());
  const rows = params!.parentElement!.parentElement!.textContent;
  expect(rows).toContain('Requested duration limit5 sec');
  expect(rows).toContain('Audio duration1 sec');
});

it.each([
  { isGenerating: true },
  { stage: 'cancelled' },
  { stage: 'failed' },
  { id: 'upload_42' },
  { id: '' },
  { id: '  ' },
  { failureCode: 'paid_audio_pending' },
  { failureCode: 'paid_audio_in_memory' },
])('removes the rating menu for %j and rates only the saved replacement', card => {
  const heart = () => host.querySelector<HTMLButtonElement>('button[aria-label^="like"]');
  mount('', { liked: true });
  act(() => heart()!.click());
  expect(document.querySelector('[role="menu"]')).not.toBeNull();

  renderSong('', { liked: true, ...card });
  expect(heart()).toBeNull();
  expect(document.querySelector('[role="menu"]')).toBeNull();

  renderSong('', { id: 'saved_42', liked: true, madeByJob: '42' });
  expect(heart()?.getAttribute('aria-expanded')).toBe('false');
  act(() => heart()!.click());
  act(() => document.querySelector<HTMLButtonElement>('[role="menuitemradio"]')!.click());
  expect(rate).toHaveBeenCalledExactlyOnceWith('saved_42', expect.any(Number));
});

describe('song ID in details', () => {
  it('shows and copies the exact saved ID rather than a media URL or title', async () => {
    const id = 'track/дубль-42';
    mount('', { id });
    expect(host.querySelector('code')?.textContent).toBe(id);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Copy song ID"]')!.click());
    expect(writeText).toHaveBeenCalledExactlyOnceWith(id);
    expect(host.querySelector('[role="status"]')?.textContent).toBe('copied');
  });

  it('leaves the ID selectable when clipboard access is denied', async () => {
    mount('', { id: 'saved-12' });
    writeText.mockRejectedValueOnce(new Error('denied'));
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Copy song ID"]')!.click());
    expect(host.querySelector('code')?.textContent).toBe('saved-12');
    expect(host.textContent).toContain('Select the ID and copy it manually.');
  });

  it('does not offer a temporary generation ID', () => {
    mount('', { isGenerating: true });
    expect(host.querySelector('[aria-label="Copy song ID"]')).toBeNull();
  });

  it('copies the new selection after a track switch without retaining the old ID', async () => {
    mount('', { id: 'former' });
    renderSong('', { id: 'точный-ID/42' });
    expect(host.querySelector('code')?.textContent).toBe('точный-ID/42');
    expect(host.textContent).not.toContain('former');
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Copy song ID"]')!.click());
    expect(writeText).toHaveBeenCalledExactlyOnceWith('точный-ID/42');
  });
});

describe('song details lyrics', () => {
  it.each(['', '  \n '])('shows unknown saved text without classifying the recording as instrumental: %j', lyrics => {
    mount(lyrics);
    const section = lyricsSection();
    expect(section.textContent).toContain('No lyrics saved');
    expect(section.textContent).not.toContain('Instrumental');
    expect(copyButton(section).disabled).toBe(true);
  });

  it('shows and copies supplied multiline lyrics unchanged', async () => {
    const lyrics = '[Verse]\n Words with spaces  \nSecond line';
    mount(lyrics);
    const section = lyricsSection();
    expect(section.textContent).toContain(lyrics);
    expect(section.textContent).not.toContain('No lyrics saved');
    expect(copyButton(section).disabled).toBe(false);
    await act(async () => copyButton(section).click());
    expect(writeText).toHaveBeenCalledWith(lyrics);
  });

  it('shows saved words rather than LRC timings and clears them when the next recording has no lyrics', () => {
    mount('Saved first recording', { lrcContent: '[00:03.00]Timed text' });
    expect(lyricsSection().textContent).toContain('Saved first recording');
    expect(lyricsSection().textContent).not.toContain('[00:03.00]');
    renderSong('', { id: 'instrumental' });
    expect(lyricsSection().textContent).toContain('No lyrics saved');
    expect(lyricsSection().textContent).not.toContain('Saved first recording');
    expect(copyButton(lyricsSection()).disabled).toBe(true);
  });
});

it('closes on Escape, but not while a field is being edited', () => {
  const closed = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const song: Song = { id: 'song', title: 'Title', lyrics: '', style: '', coverUrl: '', duration: '1:00', createdAt: new Date(), isPublic: false, tags: [] };
  act(() => root.render(<RightSidebar song={song} onClose={closed} onUnlike={() => undefined} onRate={() => undefined} />));
  const field = document.createElement('input');
  host.append(field);
  act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(closed).not.toHaveBeenCalled();
  act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(closed).toHaveBeenCalledOnce();
});
