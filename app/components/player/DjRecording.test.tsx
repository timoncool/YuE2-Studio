import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DjMode } from './DjMode';
import { I18nProvider } from '../../context/I18nContext';
import { apiUrl } from '../../services/apiBase';
import { queueDjLoad, takeDjLoad } from '../../services/djMode';
import type { Song } from '../../types';

const recorder = vi.hoisted(() => ({ stop: vi.fn() }));
const deckSpies = vi.hoisted(() => [0, 1].map(() => ({ load: vi.fn(), attachNativeStems: vi.fn() })));
vi.mock('../../services/externalLinks', () => ({ isDesktop: () => true }));
vi.mock('../../services/djMixer', () => ({
  DjMixer: class {
    recording = false;
    decks = deckSpies.map(spies => ({
      ...spies,
      meter: { frequencyBinCount: 0 },
      state: {
        song: null, time: 0, duration: 0, rate: 1, level: 1,
        eq: [0, 0, 0], filter: 0, echo: 0, hotCues: [], loopIn: 0, loopOut: 0,
      },
    }));
    constructor(private changed: () => void) {}
    getCrossfade() { return 0.5; }
    async startRecording() { this.recording = true; this.changed(); }
    async stopRecording() { this.recording = false; this.changed(); return recorder.stop(); }
    dispose() {}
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
  const view = (library: Song[], initialSong = currentSong) => (
    <I18nProvider><DjMode library={library} playlists={[]} initialSong={initialSong} onClose={() => {}} /></I18nProvider>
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

  beforeEach(() => {
    for (const deck of deckSpies) {
      deck.load.mockClear();
      deck.attachNativeStems.mockClear();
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
    takeDjLoad();
    vi.unstubAllGlobals();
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

  it('loads the current song into A on ordinary entry', async () => {
    const library = [currentSong];
    await act(async () => root.render(view(library)));

    expect(deckA.load.mock.calls).toEqual([[currentSong, library]]);
    expect(deckB.load).not.toHaveBeenCalled();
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
