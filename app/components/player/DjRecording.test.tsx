import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DjMode } from './DjMode';
import { I18nProvider } from '../../context/I18nContext';
import { djStrings } from '../../i18n/dj';
import { apiUrl } from '../../services/apiBase';
import { readDjNativeStems } from '../../services/djSeparation';
import { djModeOn, queueDjLoad, rememberDjDecks, setDjModeOn, takeDjLoad } from '../../services/djMode';
import type { Song } from '../../types';

const recorder = vi.hoisted(() => ({ stop: vi.fn() }));
const deckSpies = vi.hoisted(() => [0, 1].map(() => ({ load: vi.fn(), seek: vi.fn(), toggle: vi.fn(), attachNativeStems: vi.fn() })));
const disposeMixer = vi.hoisted(() => vi.fn());
vi.mock('../../services/externalLinks', () => ({ isDesktop: () => true }));
vi.mock('../../services/djMixer', () => ({
  DjMixer: class {
    recording = false;
    decks = deckSpies.map(spies => {
      const state = {
        song: null as Song | null, playing: false, time: 0, duration: 60, rate: 1, level: 1, stems: [],
        eq: [0, 0, 0], filter: 0, echo: 0, hotCues: [], loopIn: 0, loopOut: 0,
      };
      return {
        state,
        meter: { frequencyBinCount: 0 },
        attachNativeStems: spies.attachNativeStems,
        load: (song: Song, library: Song[]) => {
          spies.load(song, library);
          state.song = song;
          state.time = 0;
          state.playing = false;
          this.changed();
        },
        seek: (seconds: number) => {
          spies.seek(seconds);
          state.time = seconds;
          this.changed();
        },
        toggle: () => {
          spies.toggle();
          state.playing = !state.playing;
          this.changed();
        },
      };
    });
    constructor(private changed: () => void) {}
    getCrossfade() { return 0.5; }
    async startRecording() { this.recording = true; this.changed(); }
    async stopRecording() { this.recording = false; this.changed(); return recorder.stop(); }
    dispose() { disposeMixer(); }
  },
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe('DJ deck requests', () => {
  const [deckA, deckB] = deckSpies;
  const currentSong: Song = {
    id: 'current', title: 'Current song', audioUrl: '/current.wav',
    lyrics: '', style: '', tags: [], coverUrl: '', duration: '1:00', createdAt: new Date(0),
  };
  const requestedSong: Song = { ...currentSong, id: 'requested', title: 'Requested song', audioUrl: '/requested.wav' };
  const nativeStem: Song = {
    ...currentSong,
    id: `${currentSong.id}#vocals`,
    title: `${currentSong.title} · vocals`,
    audioUrl: apiUrl(`/v1/library/songs/${currentSong.id}/stems/vocals`),
  };
  const view = (library: Song[], initialSong: Song | null = currentSong) => (
    <I18nProvider><DjMode library={library} playlists={[]} initialSong={initialSong} onClose={() => setDjModeOn(false)} /></I18nProvider>
  );
  let root: Root;
  let host: HTMLDivElement;
  const probeNativeStem = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  const loadFromInspector = async (side: 'A' | 'B') => {
    const button = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="DJ sideview"] button')]
      .find(element => element.textContent?.trim() === `LOAD ${side}`);
    expect(button).toBeDefined();
    await act(async () => button!.click());
  };
  const selectInBrowser = async (song: Song) => {
    const row = host.querySelector<HTMLElement>(`[role="group"][aria-label="${song.title}"]`);
    expect(row).not.toBeNull();
    await act(async () => row!.click());
  };
  const openFromMenu = async (song: Song, deck: 'A' | 'B', library: Song[], strict = false) => {
    await act(async () => {
      queueDjLoad(song.id, deck);
      setDjModeOn(true);
      root.render(strict ? <React.StrictMode>{view(library)}</React.StrictMode> : view(library));
    });
  };
  const closeToLibrary = async () => {
    const back = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === 'Back to Studio')!;
    await act(async () => back.click());
    expect(djModeOn()).toBe(false);
    await act(async () => root.render(null));
  };
  const playButton = (side: 'A' | 'B') => [...host.querySelectorAll<HTMLButtonElement>(`[aria-label="DJ deck ${side}"] button`)]
    .find(button => ['PLAY', 'PAUSE'].includes(button.textContent?.trim() ?? ''))!;

  beforeEach(() => {
    rememberDjDecks({});
    disposeMixer.mockClear();
    for (const deck of deckSpies) {
      deck.load.mockClear();
      deck.seek.mockClear();
      deck.toggle.mockClear();
      deck.attachNativeStems.mockReset().mockImplementation(async (songId: string, names: string[], force?: boolean) => {
        if (force && !(await readDjNativeStems(songId, names)).length) return 'stale';
        return 'attached';
      });
    }
    probeNativeStem.mockReset().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === nativeStem.audioUrl && init?.method === 'HEAD') return probeNativeStem(url, init);
      return Response.json({ stems: ['vocals'] });
    }));
    host = document.createElement('div');
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    setDjModeOn(false);
    rememberDjDecks({});
    takeDjLoad();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const completedRun = { song_id: currentSong.id, started_ms: 42, done: true, stems: ['strings', 'keys'] };
  const pollRun = (files: () => Promise<Response>) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const status = vi.fn(async () => Response.json({ run: completedRun }));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/v1/separation/status') return status();
      if (url === '/v1/library/songs/current/stems') return files();
      return Response.json({ stems: ['vocals'] });
    }));
    return status;
  };

  it.each([
    { first: 'initial', valid: false }, { first: 'forced', valid: false },
    { first: 'initial', valid: true }, { first: 'forced', valid: true },
  ])('uses initial disk stems only for stale runs ($first first, valid: $valid)', async ({ first, valid }) => {
    const initialNames = ['strings', 'vocals'];
    let finishInitial!: (response: Response) => void;
    let finishForced!: (response: Response) => void;
    const files = vi.fn()
      .mockReturnValueOnce(new Promise(resolve => { finishInitial = resolve; }))
      .mockReturnValueOnce(new Promise(resolve => { finishForced = resolve; }));
    const status = pollRun(files);
    await act(async () => root.render(view([currentSong])));
    expect(files).toHaveBeenCalledTimes(2);
    const initial = () => finishInitial(Response.json({ stems: initialNames }));
    const forced = () => finishForced(Response.json({ stems: valid ? completedRun.stems : initialNames, run: completedRun }));
    await act(async () => first === 'initial' ? initial() : forced());
    expect(deckA.attachNativeStems).toHaveBeenCalledTimes(1);
    await act(async () => first === 'initial' ? forced() : initial());
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(status).toHaveBeenCalledTimes(2);
    expect(deckA.attachNativeStems.mock.calls).toEqual([
      [currentSong.id, completedRun.stems, true, completedRun.started_ms],
      ...valid ? [] : [[currentSong.id, initialNames]],
    ]);
  });

  it.each(['initial first', 'forced first', 'initial failed', 'after retry'])(
    'keeps the forced retry while accepting available initial stems (%s)', async order => {
      let finishInitial!: (response: Response) => void;
      let failForced!: (error: Error) => void;
      const files = vi.fn()
        .mockReturnValueOnce(new Promise(resolve => { finishInitial = resolve; }))
        .mockReturnValueOnce(new Promise((_, reject) => { failForced = reject; }))
        .mockResolvedValueOnce(Response.json({ stems: completedRun.stems, run: completedRun }));
      pollRun(files);
      await act(async () => root.render(view([currentSong])));
      const disk = ['vocals', 'strings'];
      const initial = () => finishInitial(order === 'initial failed'
        ? Response.json({ error: 'Initial failure' }, { status: 500 })
        : Response.json({ stems: disk }));
      if (order === 'initial first') await act(async () => initial());
      await act(async () => failForced(new Error('Forced failure')));
      if (order === 'forced first' || order === 'initial failed') await act(async () => initial());

      const forced = [currentSong.id, completedRun.stems, true, completedRun.started_ms];
      const calls = [forced];
      if (order === 'initial first' || order === 'forced first') calls.push([currentSong.id, disk]);
      expect(deckA.attachNativeStems.mock.calls).toEqual(calls);
      const controls = host.querySelector('[data-testid="dj-stems-A"]')!;
      const details = controls.querySelector<HTMLButtonElement>('[role="alert"] button[aria-expanded="false"]')!;
      await act(async () => details.click());
      expect(controls.textContent).toContain('Forced failure');
      const retry = [...controls.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Retry')!;
      await act(async () => retry.click());
      if (order === 'after retry') await act(async () => initial());
      expect(controls.querySelector('[role="alert"]')).toBeNull();
      expect(deckA.attachNativeStems.mock.calls).toEqual([...calls, forced]);
      expect(files).toHaveBeenCalledTimes(3);
    },
  );

  it('retries only the failed deck with force and notifies the library once across both decks', async () => {
    const disk = () => Response.json({ stems: completedRun.stems, run: completedRun });
    const files = vi.fn(async () => disk())
      .mockResolvedValueOnce(disk())
      .mockResolvedValueOnce(disk())
      .mockRejectedValueOnce(new Error('Temporary read failure'));
    const status = pollRun(files);
    status.mockResolvedValueOnce(Response.json({ run: null }));
    const events = vi.spyOn(window, 'dispatchEvent');
    await act(async () => root.render(view([currentSong])));
    await act(async () => queueDjLoad(currentSong.id, 'B'));
    // Both initial reads precede the first completed status.
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    const controls = host.querySelector('[data-testid="dj-stems-A"]')!;
    const details = controls.querySelector<HTMLButtonElement>('[role="alert"] button[aria-expanded="false"]')!;
    await act(async () => details.click());
    expect(controls.textContent).toContain('Temporary read failure');
    const retry = [...controls.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Retry')!;
    await act(async () => retry.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(controls.querySelector('[role="alert"]')).toBeNull();
    const forced = [currentSong.id, completedRun.stems, true, completedRun.started_ms];
    expect(deckA.attachNativeStems.mock.calls).toEqual([[currentSong.id, completedRun.stems], forced, forced]);
    expect(deckB.attachNativeStems.mock.calls).toEqual([[currentSong.id, completedRun.stems], forced]);
    expect(events.mock.calls.filter(([event]) => event.type === 'yue:library-changed')).toHaveLength(1);
  });

  it.each(['success', 'failure'])('notifies once and ignores verification %s after switching tracks', async outcome => {
    const events = vi.spyOn(window, 'dispatchEvent');
    let resolve!: (response: Response) => void;
    let reject!: (error: Error) => void;
    const files = vi.fn().mockResolvedValueOnce(Response.json({ stems: ['strings'] }))
      .mockReturnValueOnce(new Promise((finish, fail) => { resolve = finish; reject = fail; }));
    pollRun(files);
    await act(async () => root.render(view([currentSong, requestedSong])));
    expect(files).toHaveBeenCalledTimes(2);
    await act(async () => queueDjLoad(requestedSong.id, 'A'));
    await act(async () => {
      if (outcome === 'success') resolve(Response.json({ stems: completedRun.stems, run: completedRun }));
      else reject(new Error('Obsolete verification'));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(events.mock.calls.filter(([event]) => event.type === 'yue:library-changed')).toHaveLength(1);
    expect(host.querySelector('[data-testid="dj-stems-A"] [role="alert"]')).toBeNull();
    expect(deckA.attachNativeStems).toHaveBeenLastCalledWith(requestedSong.id, ['vocals']);
  });

  it('loads the queued stem into B on both StrictMode setups without loading A', async () => {
    const stem: Song = {
      ...requestedSong,
      id: nativeStem.id,
      derived: { from: currentSong.id, fromTitle: currentSong.title, tool: 'stems', settings: { stem: 'vocals' } },
    };
    const library = [currentSong, stem];
    queueDjLoad(stem.id, 'B');
    await act(async () => root.render(<React.StrictMode>{view(library)}</React.StrictMode>));

    expect(deckA.load).not.toHaveBeenCalled();
    expect(deckB.load.mock.calls).toEqual([[stem, library], [stem, library]]);
    expect(deckB.attachNativeStems).not.toHaveBeenCalled();
    expect(takeDjLoad()).toBeUndefined();

    await loadFromInspector('A');

    expect(deckA.load).toHaveBeenCalledExactlyOnceWith(stem, library);
    expect(deckA.attachNativeStems).not.toHaveBeenCalled();
    expect(probeNativeStem).not.toHaveBeenCalled();
  });

  it('loads a persisted stem instead of the temporary inspector selection with the same ID', async () => {
    const initialLibrary = [currentSong];
    queueDjLoad(nativeStem.id, 'B');
    await act(async () => root.render(view(initialLibrary)));
    expect(deckB.load).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ audioUrl: nativeStem.audioUrl }), initialLibrary);

    const persistedStem: Song = {
      ...nativeStem,
      audioUrl: '/saved-vocals.wav',
      derived: { from: currentSong.id, fromTitle: currentSong.title, tool: 'stems', settings: { stem: 'vocals' } },
    };
    const library = [currentSong, persistedStem];
    await act(async () => root.render(view(library)));
    await loadFromInspector('A');

    expect(deckA.load).toHaveBeenCalledExactlyOnceWith(persistedStem, library);
    expect(deckB.load).toHaveBeenCalledTimes(1);
    expect(probeNativeStem).toHaveBeenCalledTimes(1);
  });

  it.each(['A', 'B'] as const)('loads the temporary native stem into %s on entry', async side => {
    const library = [currentSong];
    const [requestedDeck, otherDeck] = side === 'A' ? [deckA, deckB] : [deckB, deckA];
    queueDjLoad(nativeStem.id, side);
    await act(async () => root.render(view(library, nativeStem)));

    expect(requestedDeck.load.mock.calls).toEqual([[{
      ...nativeStem,
      derived: { from: currentSong.id, fromTitle: currentSong.title, tool: 'stems', settings: { stem: 'vocals' } },
    }, library]]);
    expect(requestedDeck.attachNativeStems).not.toHaveBeenCalled();
    expect(otherDeck.load).not.toHaveBeenCalled();
  });

  it('loads a temporary native stem while open after the player advances', async () => {
    const library = [currentSong, requestedSong];
    await act(async () => root.render(view(library)));
    await act(async () => root.render(view(library, nativeStem)));
    await act(async () => root.render(view(library, requestedSong)));
    await act(async () => queueDjLoad(nativeStem.id, 'B'));

    expect(deckA.load).toHaveBeenCalledTimes(1);
    expect(deckB.load).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: nativeStem.id, audioUrl: nativeStem.audioUrl }), library);
  });

  it('loads a request into A while open using the latest library', async () => {
    await act(async () => root.render(view([currentSong])));
    const library = [currentSong, requestedSong];
    await act(async () => root.render(view(library)));
    expect(deckA.load).toHaveBeenCalledTimes(1);

    await act(async () => queueDjLoad(requestedSong.id, 'A'));

    expect(deckA.load).toHaveBeenCalledTimes(2);
    expect(deckA.load).toHaveBeenLastCalledWith(requestedSong, library);
    expect(deckA.attachNativeStems).toHaveBeenLastCalledWith(requestedSong.id, ['vocals']);
    expect(deckB.load).not.toHaveBeenCalled();
    expect(takeDjLoad()).toBeUndefined();
  });

  it('shows a failed status check only after loading a deck and lets it retry', async () => {
    const status = vi.fn()
      .mockRejectedValueOnce(new Error('Status unavailable'))
      .mockResolvedValueOnce(Response.json({ run: null }));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/v1/separation/status') return status();
      return Response.json({ stems: [] });
    }));
    await act(async () => root.render(view([currentSong], null)));
    expect(status).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).not.toContain('Could not separate into tracks.');

    await act(async () => queueDjLoad(currentSong.id, 'B'));
    const alert = host.querySelector('[data-testid="dj-stems-B"] [role="alert"]')!;
    const retry = [...alert.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Retry')!;
    await act(async () => retry.click());
    expect(status).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it('points empty decks to the library button only while the library is hidden', async () => {
    await act(async () => root.render(view([], null)));
    const toggle = host.querySelector<HTMLButtonElement>('header button[aria-controls]')!;
    const decks = host.querySelectorAll('[data-testid="dj-deck-rack"] section');
    expect(decks).toHaveLength(2);
    const hint = 'Drop from your library below, or use LOAD A / B';
    const checkEmptyHeaders = (subtitle: string) => {
      decks.forEach((deck, index) => {
        const lines = deck.querySelectorAll(':scope > div:first-child > div > div');
        expect([...lines].map(line => line.textContent)).toEqual([djStrings.en.dragSong(index === 0 ? 'A' : 'B'), subtitle]);
        for (const line of lines) {
          expect(line.className).not.toContain('truncate');
          expect(line.hasAttribute('title')).toBe(false);
        }
      });
    };
    checkEmptyHeaders(hint);
    await act(async () => toggle.click());
    checkEmptyHeaders('MY LIBRARY');
    await act(async () => toggle.click());
    checkEmptyHeaders(hint);
  });

  it('hides and restores the library without losing the search, selection or deck session', async () => {
    vi.stubGlobal('innerWidth', 768);
    const library = [currentSong, requestedSong];
    await act(async () => root.render(view(library)));
    const toggle = host.querySelector<HTMLButtonElement>('header button[aria-controls]')!;
    const panel = host.querySelector<HTMLElement>(`#${toggle.getAttribute('aria-controls')}`)!;
    const folders = panel.querySelector('nav')!;
    const search = panel.querySelector<HTMLInputElement>('section input')!;
    const inspector = panel.querySelector('aside')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel.hidden).toBe(false);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'Requested');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(panel.querySelectorAll('[role="group"]')).toHaveLength(1);
    await selectInBrowser(requestedSong);
    const row = panel.querySelector('[role="group"]')!;
    const list = row.parentElement!;
    list.scrollTop = 42;
    const workspace = panel.closest<HTMLElement>('.overflow-y-auto')!;
    workspace.scrollTop = 850;

    await act(async () => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(panel.hidden).toBe(true);
    expect(panel.hasAttribute('inert')).toBe(true);
    expect(panel.classList.contains('grid')).toBe(false);
    expect(host.contains(panel)).toBe(true);
    // Simulate the browser clamping the outer scroll offset when the grid disappears.
    workspace.scrollTop = 120;

    await act(async () => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel.hidden).toBe(false);
    expect(panel.hasAttribute('inert')).toBe(false);
    expect(panel.classList.contains('grid')).toBe(true);
    expect(panel.querySelector('nav')).toBe(folders);
    expect(panel.querySelector('section input')).toBe(search);
    expect(search.value).toBe('Requested');
    expect(panel.querySelector('[role="group"]')).toBe(row);
    expect(list.scrollTop).toBe(42);
    expect(workspace.scrollTop).toBe(850);
    expect(panel.querySelector('aside')).toBe(inspector);
    expect(inspector.textContent).toContain(requestedSong.title);
    expect(deckA.load).toHaveBeenCalledExactlyOnceWith(currentSong, library);
    expect(deckB.load).not.toHaveBeenCalled();
    expect(disposeMixer).not.toHaveBeenCalled();
  });

  it('loads the current song into A on ordinary entry', async () => {
    const song = { ...currentSong, title: 'Extended live recording from the summer festival', style: 'Ambient techno with strings and layered vocals' };
    const library = [song];
    await act(async () => root.render(view(library, song)));

    expect(deckA.load.mock.calls).toEqual([[song, library]]);
    expect(deckB.load).not.toHaveBeenCalled();
    const lines = host.querySelectorAll<HTMLElement>('[aria-label="DJ deck A"] > div:first-child > div > div');
    expect([...lines].map(line => line.textContent)).toEqual([song.title, song.style]);
    for (const line of lines) {
      expect(line.classList.contains('lg:truncate')).toBe(true);
      expect(line.title).toBe(line.textContent);
    }
  });

  it.each(['A', 'B'] as const)('restores deck %s by ID and position when the other deck is sent from the library', async side => {
    const other = side === 'A' ? 'B' : 'A';
    const [priorDeck, requestedDeck] = side === 'A' ? [deckA, deckB] : [deckB, deckA];
    const firstLibrary = [currentSong, requestedSong];
    await openFromMenu(currentSong, side, firstLibrary);
    expect(priorDeck.load).toHaveBeenCalledExactlyOnceWith(currentSong, firstLibrary);
    expect(requestedDeck.load).not.toHaveBeenCalled();
    await act(async () => playButton(side).click());
    const seek = host.querySelector(`[aria-label="Seek deck ${side}"]`)!;
    await act(async () => seek.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    expect(priorDeck.seek).toHaveBeenCalledExactlyOnceWith(5);
    await closeToLibrary();
    expect(disposeMixer).toHaveBeenCalledTimes(1);

    const restored = { ...currentSong, title: 'Renamed in the library', audioUrl: '/new-current.wav' };
    const reorderedLibrary = [requestedSong, restored];
    const strict = side === 'A';
    await openFromMenu(requestedSong, other, reorderedLibrary, strict);

    const setups = strict ? 2 : 1;
    expect(priorDeck.load.mock.calls.slice(1)).toEqual(Array.from({ length: setups }, () => [restored, reorderedLibrary]));
    expect(requestedDeck.load.mock.calls).toEqual(Array.from({ length: setups }, () => [requestedSong, reorderedLibrary]));
    expect(priorDeck.seek.mock.calls).toEqual(Array.from({ length: setups + 1 }, () => [5]));
    expect(priorDeck.toggle).toHaveBeenCalledTimes(1); // only the user's click in the first visit
    expect(requestedDeck.toggle).not.toHaveBeenCalled();
    expect(playButton(side).textContent?.trim()).toBe('PLAY');
    expect(takeDjLoad()).toBeUndefined();
  });

  it.each(['song', 'saved stem'] as const)('does not restore a deleted %s from the last DJ visit', async kind => {
    const departed = kind === 'song' ? currentSong : {
      ...nativeStem, audioUrl: '/saved-stem.wav',
      derived: { from: currentSong.id, fromTitle: currentSong.title, tool: 'stems', settings: { stem: 'vocals' } },
    };
    const afterDelete = kind === 'song' ? [requestedSong] : [currentSong, requestedSong];
    await openFromMenu(departed, 'A', [...afterDelete, departed]);
    await closeToLibrary();
    await openFromMenu(requestedSong, 'B', afterDelete);

    expect(deckA.load).toHaveBeenCalledTimes(1);
    expect(deckB.load).toHaveBeenCalledExactlyOnceWith(requestedSong, afterDelete);
    expect(probeNativeStem).not.toHaveBeenCalled();
    expect(playButton('A').disabled).toBe(true);
  });

  it('remembers no track for a deck that only had a pending native stem check', async () => {
    const library = [currentSong, requestedSong];
    let finishProbe!: (response: Response) => void;
    probeNativeStem.mockReturnValueOnce(new Promise(resolve => { finishProbe = resolve; }));
    await openFromMenu(nativeStem, 'A', library);
    const signal = probeNativeStem.mock.calls[0][1].signal;
    expect(deckA.load).not.toHaveBeenCalled();
    await closeToLibrary();
    expect(signal?.aborted).toBe(true);

    await openFromMenu(requestedSong, 'B', library);
    await act(async () => finishProbe(new Response(null, { status: 200 })));
    expect(deckA.load).not.toHaveBeenCalled();
    expect(deckB.load).toHaveBeenCalledExactlyOnceWith(requestedSong, library);
    expect(probeNativeStem).toHaveBeenCalledTimes(1);
  });

  it('checks a previous temporary stem again and leaves its deck empty when the file is gone', async () => {
    const library = [currentSong, requestedSong];
    await openFromMenu(nativeStem, 'A', library);
    expect(deckA.load).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: nativeStem.id }), library);
    await closeToLibrary();
    probeNativeStem.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await openFromMenu(requestedSong, 'B', library);

    expect(probeNativeStem).toHaveBeenCalledTimes(2);
    expect(deckA.load).toHaveBeenCalledTimes(1);
    expect(deckB.load).toHaveBeenCalledExactlyOnceWith(requestedSong, library);
    expect(playButton('A').disabled).toBe(true);
  });

  it('does not let a late restored stem replace a new menu load on the same deck', async () => {
    const library = [currentSong, requestedSong];
    await openFromMenu(nativeStem, 'A', library);
    await closeToLibrary();
    let finishRestore!: (response: Response) => void;
    probeNativeStem.mockReturnValueOnce(new Promise(resolve => { finishRestore = resolve; }));
    await openFromMenu(requestedSong, 'B', library);
    const signal = probeNativeStem.mock.calls[1][1].signal;
    expect(deckA.load).toHaveBeenCalledTimes(1);

    await act(async () => queueDjLoad(currentSong.id, 'A'));
    await act(async () => finishRestore(new Response(null, { status: 200 })));

    expect(signal?.aborted).toBe(true);
    expect(deckA.load).toHaveBeenCalledTimes(2);
    expect(deckA.load).toHaveBeenLastCalledWith(currentSong, library);
    expect(deckB.load).toHaveBeenCalledExactlyOnceWith(requestedSong, library);
  });

  const openFromSidebar = async (library: Song[], initialSong = currentSong, strict = false) => {
    await act(async () => {
      setDjModeOn(true);
      const screen = view(library, initialSong);
      root.render(strict ? <React.StrictMode>{screen}</React.StrictMode> : screen);
    });
  };
  const advance = async (side: 'A' | 'B') => {
    const seek = host.querySelector(`[aria-label="Seek deck ${side}"]`)!;
    await act(async () => seek.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  };

  it('restores both paused decks across sidebar visits and replaces only the next requested deck', async () => {
    const next = { ...currentSong, id: 'next', title: 'Next', audioUrl: '/next.wav' };
    const library = [currentSong, requestedSong, next];
    await openFromMenu(currentSong, 'A', library);
    await advance('A');
    await closeToLibrary();
    await openFromMenu(requestedSong, 'B', library);
    await advance('B');
    await advance('B');
    await act(async () => playButton('B').click());
    await closeToLibrary();

    await openFromSidebar(library, next, true);
    expect(deckA.load.mock.calls.slice(2)).toEqual([[currentSong, library], [currentSong, library]]);
    expect(deckB.load.mock.calls.slice(1)).toEqual([[requestedSong, library], [requestedSong, library]]);
    expect(deckA.seek.mock.calls.slice(2)).toEqual([[5], [5]]);
    expect(deckB.seek.mock.calls.slice(2)).toEqual([[10], [10]]);
    expect(playButton('A').textContent?.trim()).toBe('PLAY');
    expect(playButton('B').textContent?.trim()).toBe('PLAY');
    expect(deckA.toggle).not.toHaveBeenCalled();
    expect(deckB.toggle).toHaveBeenCalledTimes(1);
    await advance('B');
    await closeToLibrary();

    await openFromSidebar(library, next);
    expect(deckA.load).toHaveBeenCalledTimes(5);
    expect(deckA.load).toHaveBeenLastCalledWith(currentSong, library);
    expect(deckB.load).toHaveBeenCalledTimes(4);
    expect(deckB.load).toHaveBeenLastCalledWith(requestedSong, library);
    expect(host.querySelector('[aria-label="Seek deck B"]')?.getAttribute('aria-valuenow')).toBe('15');
    await closeToLibrary();

    await openFromMenu(next, 'A', library);
    expect(deckA.load).toHaveBeenCalledTimes(6);
    expect(deckA.load).toHaveBeenLastCalledWith(next, library);
    expect(host.querySelector('[aria-label="Seek deck A"]')?.getAttribute('aria-valuenow')).toBe('0');
    expect(deckB.seek).toHaveBeenLastCalledWith(15);
    await act(async () => queueDjLoad(currentSong.id, 'A'));
    expect(deckA.load).toHaveBeenLastCalledWith(currentSong, library);
    expect(deckB.load).toHaveBeenCalledTimes(5);
  });

  it('keeps A empty when only B was loaded before sidebar entry', async () => {
    const library = [currentSong, requestedSong];
    await openFromMenu(requestedSong, 'B', library);
    await advance('B');
    await closeToLibrary();
    await openFromSidebar(library);
    expect(deckA.load).not.toHaveBeenCalled();
    expect(deckB.load.mock.calls).toEqual([[requestedSong, library], [requestedSong, library]]);
    expect(deckB.seek.mock.calls).toEqual([[5], [5]]);
  });

  it('remembers the initial track from a fresh sidebar visit for a later B request', async () => {
    const library = [currentSong, requestedSong];
    await openFromSidebar(library);
    expect(deckA.load).toHaveBeenCalledExactlyOnceWith(currentSong, library);
    await advance('A');
    await closeToLibrary();
    await openFromMenu(requestedSong, 'B', library);
    expect(deckA.load.mock.calls).toEqual([[currentSong, library], [currentSong, library]]);
    expect(deckA.seek.mock.calls).toEqual([[5], [5]]);
    expect(deckB.load).toHaveBeenCalledExactlyOnceWith(requestedSong, library);
  });

  it.each(['deleted', 'failed'])('does not substitute the current song for a %s sidebar snapshot', async state => {
    await openFromSidebar([currentSong, requestedSong]);
    await closeToLibrary();
    const library: Song[] = [requestedSong];
    if (state === 'failed') library.push({ ...currentSong, stage: 'failed' });
    await openFromSidebar(library, requestedSong);
    expect(deckA.load).toHaveBeenCalledTimes(1);
    expect(playButton('A').disabled).toBe(true);
    await closeToLibrary();
    await openFromSidebar(library, requestedSong);
    expect(deckA.load).toHaveBeenLastCalledWith(requestedSong, library);
  });

  it('restores the player’s temporary stem and position after a fresh sidebar entry', async () => {
    const library = [currentSong, requestedSong];
    await openFromSidebar(library, nativeStem);
    expect(deckA.load).toHaveBeenCalledExactlyOnceWith(nativeStem, library);
    expect(probeNativeStem).not.toHaveBeenCalled();
    await advance('A');
    await closeToLibrary();

    await openFromSidebar(library, requestedSong);
    expect(probeNativeStem).toHaveBeenCalledExactlyOnceWith(nativeStem.audioUrl, expect.objectContaining({ method: 'HEAD' }));
    expect(deckA.load).toHaveBeenCalledTimes(2);
    expect(deckA.load).toHaveBeenLastCalledWith(expect.objectContaining({ id: nativeStem.id, audioUrl: nativeStem.audioUrl }), library);
    expect(deckA.seek.mock.calls).toEqual([[5], [5]]);
    expect(playButton('A').textContent?.trim()).toBe('PLAY');
    expect(deckB.load).not.toHaveBeenCalled();
  });

  it('rechecks a temporary stem on each sidebar return without overriding a newer load', async () => {
    const library = [currentSong, requestedSong];
    await openFromMenu(nativeStem, 'A', library);
    await advance('A');
    await closeToLibrary();
    await openFromSidebar(library);
    expect(deckA.load).toHaveBeenCalledTimes(2);
    expect(deckA.load).toHaveBeenLastCalledWith(expect.objectContaining({ id: nativeStem.id }), library);
    expect(deckA.seek.mock.calls).toEqual([[5], [5]]);
    await closeToLibrary();

    let finish!: (response: Response) => void;
    probeNativeStem.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await openFromSidebar(library);
    expect(probeNativeStem).toHaveBeenCalledTimes(3);
    await act(async () => queueDjLoad(requestedSong.id, 'A'));
    await act(async () => finish(new Response(null, { status: 200 })));
    expect(deckA.load).toHaveBeenCalledTimes(3);
    expect(deckA.load).toHaveBeenLastCalledWith(requestedSong, library);
    expect(deckA.seek).toHaveBeenCalledTimes(2);
  });

  it.each([
    { state: 'disappeared', library: [currentSong] },
    { state: 'no longer playable', library: [currentSong, { ...requestedSong, stage: 'failed' }] },
  ])('reports the queued song is $state without changing either deck', async ({ library }) => {
    queueDjLoad(requestedSong.id, 'B');
    await act(async () => root.render(view(library)));

    expect(deckA.load).not.toHaveBeenCalled();
    expect(deckB.load).not.toHaveBeenCalled();
    expect(takeDjLoad()).toBeUndefined();
    expect(host.querySelector('[aria-label="DJ deck B"] [role="alert"]')?.textContent)
      .toContain('DJ deck B: This song is no longer available.');
  });

  it.each([
    { kind: 'ordinary song', track: currentSong },
    { kind: 'native stem', track: nativeStem },
  ])('leaves both decks alone when the current $kind has lost its library source', async ({ track }) => {
    queueDjLoad(track.id, 'B');
    await act(async () => root.render(view([requestedSong], track)));

    expect(deckA.load).not.toHaveBeenCalled();
    expect(deckB.load).not.toHaveBeenCalled();
    expect(host.querySelector('[aria-label="DJ deck B"] [role="alert"]')?.textContent)
      .toContain('DJ deck B: This song is no longer available.');
  });

  it('keeps the contents of deck B when a native stem source is trashed, then clears its alert on a successful load', async () => {
    const library = [currentSong, requestedSong];
    await act(async () => root.render(view(library)));
    await act(async () => queueDjLoad(requestedSong.id, 'B'));
    await act(async () => root.render(view([requestedSong], nativeStem)));
    await act(async () => queueDjLoad(nativeStem.id, 'B'));

    expect(deckA.load).toHaveBeenCalledExactlyOnceWith(currentSong, library);
    expect(deckB.load).toHaveBeenCalledExactlyOnceWith(requestedSong, library);
    expect(host.querySelector('[aria-label="DJ deck A"] [role="alert"]')).toBeNull();
    expect(host.querySelector('[aria-label="DJ deck B"] [role="alert"]')?.textContent)
      .toContain('DJ deck B: This song is no longer available.');

    await act(async () => queueDjLoad(requestedSong.id, 'B'));

    expect(deckB.load).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[aria-label="DJ deck B"] [role="alert"]')).toBeNull();
  });

  it('keeps the contents of deck B when the requested native stem file is missing', async () => {
    const library = [currentSong, requestedSong];
    await act(async () => root.render(view(library)));
    await act(async () => queueDjLoad(requestedSong.id, 'B'));
    probeNativeStem.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await act(async () => queueDjLoad(nativeStem.id, 'B'));

    expect(probeNativeStem).toHaveBeenCalledTimes(1);
    expect(deckB.load).toHaveBeenCalledExactlyOnceWith(requestedSong, library);
    expect(host.querySelector('[aria-label="DJ deck B"] [role="alert"]')?.textContent)
      .toContain('DJ deck B: This song is no longer available.');
  });

  it.each(['file', 'source', 'source during the probe'] as const)(
    'keeps deck B unchanged when the inspector reload loses the native stem %s and can retry',
    async missing => {
      const library = [currentSong, requestedSong];
      await act(async () => root.render(view(library)));
      await act(async () => queueDjLoad(requestedSong.id, 'B'));
      await act(async () => queueDjLoad(nativeStem.id, 'A'));
      const availableStem = expect.objectContaining({ id: nativeStem.id, audioUrl: nativeStem.audioUrl });
      expect(deckA.load).toHaveBeenLastCalledWith(availableStem, library);

      if (missing === 'file') {
        probeNativeStem.mockResolvedValueOnce(new Response(null, { status: 404 }));
        await loadFromInspector('B');
      } else if (missing === 'source') {
        await act(async () => root.render(view([requestedSong])));
        await loadFromInspector('B');
        expect(probeNativeStem).toHaveBeenCalledTimes(1);
      } else {
        let finishProbe!: (response: Response) => void;
        probeNativeStem.mockReturnValueOnce(new Promise(resolve => { finishProbe = resolve; }));
        await loadFromInspector('B');
        await act(async () => root.render(view([requestedSong])));
        await act(async () => finishProbe(new Response(null, { status: 200 })));
      }

      expect(deckB.load).toHaveBeenCalledExactlyOnceWith(requestedSong, library);
      expect(host.querySelector('[aria-label="DJ deck A"] [role="alert"]')).toBeNull();
      expect(host.querySelector('[aria-label="DJ deck B"] [role="alert"]')?.textContent)
        .toContain('DJ deck B: This song is no longer available.');

      await act(async () => root.render(view(library)));
      await loadFromInspector('B');

      expect(probeNativeStem).toHaveBeenCalledTimes(missing === 'source' ? 2 : 3);
      expect(probeNativeStem).toHaveBeenLastCalledWith(nativeStem.audioUrl, expect.objectContaining({ method: 'HEAD', cache: 'no-store' }));
      expect(deckA.load).toHaveBeenCalledTimes(2);
      expect(deckB.load).toHaveBeenCalledTimes(2);
      expect(deckB.load).toHaveBeenLastCalledWith(availableStem, library);
      expect(host.querySelector('[aria-label="DJ deck B"] [role="alert"]')).toBeNull();
    },
  );

  it('finishes a deferred inspector reload without replacing a newer browser selection', async () => {
    const library = [currentSong, requestedSong];
    await act(async () => root.render(view(library)));
    await act(async () => queueDjLoad(nativeStem.id, 'A'));
    let finishProbe!: (response: Response) => void;
    probeNativeStem.mockReturnValueOnce(new Promise(resolve => { finishProbe = resolve; }));
    await loadFromInspector('B');
    expect(deckB.load).not.toHaveBeenCalled();

    await selectInBrowser(requestedSong);
    const renamedSource = { ...currentSong, title: 'Renamed source' };
    const latestLibrary = [renamedSource, requestedSong];
    await act(async () => root.render(view(latestLibrary)));
    await act(async () => finishProbe(new Response(null, { status: 200 })));

    expect(deckB.load).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      id: nativeStem.id,
      audioUrl: nativeStem.audioUrl,
      derived: expect.objectContaining({ fromTitle: renamedSource.title }),
    }), latestLibrary);
    await loadFromInspector('A');

    expect(deckA.load).toHaveBeenCalledTimes(3);
    expect(deckA.load).toHaveBeenLastCalledWith(requestedSong, latestLibrary);
  });

  it('preserves the browser selection even after selecting away and back during a queued probe', async () => {
    const library = [currentSong, requestedSong];
    await act(async () => root.render(view(library)));
    let finishProbe!: (response: Response) => void;
    probeNativeStem.mockReturnValueOnce(new Promise(resolve => { finishProbe = resolve; }));
    await act(async () => queueDjLoad(nativeStem.id, 'B'));
    await selectInBrowser(requestedSong);
    await selectInBrowser(currentSong);
    await act(async () => finishProbe(new Response(null, { status: 200 })));

    expect(deckB.load).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: nativeStem.id }), library);
    await loadFromInspector('A');

    expect(deckA.load.mock.calls).toEqual([[currentSong, library], [currentSong, library]]);
  });

  it.each([
    { staleStatus: 404, newerSongId: requestedSong.id, newerAvailable: true },
    { staleStatus: 200, newerSongId: 'removed', newerAvailable: false },
  ])('ignores a native stem check ($staleStatus) superseded by a newer load on the same deck', async ({ staleStatus, newerSongId, newerAvailable }) => {
    const library = [currentSong, requestedSong];
    await act(async () => root.render(view(library)));
    await act(async () => queueDjLoad(requestedSong.id, 'B'));
    await act(async () => queueDjLoad(nativeStem.id, 'A'));
    let finishProbe!: (response: Response) => void;
    probeNativeStem.mockReturnValueOnce(new Promise(resolve => { finishProbe = resolve; }));
    await loadFromInspector('B');

    await act(async () => queueDjLoad(newerSongId, 'B'));
    await act(async () => finishProbe(new Response(null, { status: staleStatus })));

    expect(deckB.load.mock.calls).toEqual(newerAvailable
      ? [[requestedSong, library], [requestedSong, library]] : [[requestedSong, library]]);
    expect(Boolean(host.querySelector('[aria-label="DJ deck B"] [role="alert"]'))).toBe(!newerAvailable);
  });
});

it('holds the original recording through cancellation and a failed write, then saves it on retry', async () => {
  const blob = new Blob(['recorded mix'], { type: 'audio/webm;codecs=opus' });
  recorder.stop.mockClear();
  recorder.stop.mockReturnValue(blob);
  const choose = vi.fn()
    .mockResolvedValueOnce(Response.json({ cancelled: true }))
    .mockResolvedValueOnce(Response.json({ id: 'first', path: 'D:/first.webm' }))
    .mockResolvedValueOnce(Response.json({ id: 'retry', path: 'D:/retry.webm' }));
  const write = vi.fn()
    .mockResolvedValueOnce(Response.json({ error: 'Disk is full' }, { status: 500 }))
    .mockResolvedValueOnce(Response.json({ path: 'D:/retry.webm', written: blob.size }));
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/v1/files/save')) return choose(init);
    if (url.includes('/v1/files/save/')) return write(url, init.body);
    return Response.json({});
  }));
  const onClose = vi.fn();
  const host = document.createElement('div');
  const root = createRoot(host);
  const button = (label: string) => Array.from(host.querySelectorAll('button'))
    .find(element => element.textContent?.trim() === label);
  const click = async (label: string) => {
    const element = button(label);
    expect(element).toBeDefined();
    await act(async () => element?.click());
  };
  try {
    await act(async () => root.render(<I18nProvider><DjMode library={[]} playlists={[]} initialSong={null} onClose={onClose} /></I18nProvider>));
    await click('Record mix');
    await click('Back to Studio');
    await click('Save and exit');
    expect(recorder.stop).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    await click('Keep mixing');
    await click('Save recording');
    expect(host.querySelector('[role=alert]')?.textContent).toContain('could not be saved');
    expect(onClose).not.toHaveBeenCalled();
    await click('Back to Studio');
    await click('Save and exit');
    expect(recorder.stop).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[0][1]).toBe(blob);
    expect(write.mock.calls[1][1]).toBe(blob);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(button('Record mix')).toBeDefined();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([
  { action: 'Back to Studio', fail: false },
  { action: 'Escape', fail: true },
])('lets $action discard after a cancelled or failed save', async ({ action, fail }) => {
  const blob = new Blob(['pending mix'], { type: 'audio/webm;codecs=opus' });
  recorder.stop.mockClear();
  recorder.stop.mockReturnValue(blob);
  const choose = vi.fn(async () => fail
    ? Response.json({ id: 'busy', path: 'D:/pending.webm' })
    : Response.json({ cancelled: true }));
  const write = vi.fn(async () => Response.json({ error: 'Disk is full' }, { status: 500 }));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/v1/files/save')) return choose();
    if (url.includes('/v1/files/save/')) return write();
    return Response.json({});
  }));
  const onClose = vi.fn();
  const host = document.createElement('div');
  const root = createRoot(host);
  const click = async (label: string) => {
    const target = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === label);
    expect(target).toBeDefined();
    await act(async () => target?.click());
  };
  const escape = async () => {
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  };
  const requestExit = () => action === 'Escape' ? escape() : click(action);
  try {
    await act(async () => root.render(<I18nProvider><DjMode library={[]} playlists={[]} initialSong={null} onClose={onClose} /></I18nProvider>));
    await click('Record mix');
    await click('Stop & save recording');
    await requestExit();
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await escape();
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await requestExit();
    await click('Discard and exit');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(choose).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(fail ? 1 : 0);
    expect(recorder.stop).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
