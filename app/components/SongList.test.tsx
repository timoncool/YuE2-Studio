import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { I18nProvider } from '../context/I18nContext';
import { LANGUAGE_NAMES, translations } from '../i18n/translations';
import type { Song } from '../types';
import { SongList } from './SongList';

vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('./AlbumCover', () => ({ SongCover: () => null }));
vi.mock('./SongDropdownMenu', () => ({ SongDropdownMenu: () => null }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it.each([50, 1553, 5000])('keeps the playing and selected track on real library updates (%i songs)', count => {
  const previousLanguage = localStorage.getItem('language');
  const previousLang = document.documentElement.lang;
  const previousTitle = document.title;
  localStorage.setItem('language', 'en');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const play = vi.fn();
  const select = vi.fn();
  const noop = () => undefined;
  const active: Song = {
    id: 'library-id-42', title: 'Kept archive', lyrics: '', style: '', tags: [], coverUrl: '',
    duration: '1:00', createdAt: new Date(count + 1), audioUrl: '/v1/library/media/library-id-42',
    ditModel: 'imported-audio',
  };
  const songs: Song[] = [active, ...Array.from({ length: count - 1 }, (_, index) => ({
    ...active, id: `item-${index}`, title: index === 0 ? 'Kept alternate' : `Catalog song ${index}`,
    createdAt: new Date(index), audioUrl: `/v1/library/media/item-${index}`,
  }))];
  const pending: Song = {
    ...active, id: 'pending-job', title: 'Generating take', audioUrl: undefined, isGenerating: true,
    stage: 'stageGeneratingTrack', ditModel: 'yue2-cpp',
  };
  const failed: Song = { ...pending, id: 'failed-job', title: 'Partial batch remainder', isGenerating: false, stage: 'failed' };
  const inserted: Song = { ...active, id: 'new-first', title: 'Newest insert', createdAt: new Date(count + 2), audioUrl: '/new-first' };
  const edited: Song = { ...active, title: 'Kept edited title' };
  const liked = new Set([active.id]);
  if (count === 5000) vi.stubGlobal('ResizeObserver', undefined);
  const frames: FrameRequestCallback[] = [];
  const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => frames.push(callback));
  const flushFrame = () => frames.splice(0).forEach(callback => callback(0));
  const render = (entries: Song[], current: Song) => act(() => root.render(
    <I18nProvider>
      <SongList songs={entries} likedSongIds={liked} currentSong={current} selectedSong={current} isPlaying
        onPlay={play} onSelect={select} onToggleLike={noop} onAddToPlaylist={noop} onDeleteMany={noop}
        orderKey={`library-window-85C-${count}`} />
    </I18nProvider>,
  ));
  const rows = () => host.querySelectorAll('[data-mcp-context^="song "]');
  const row = (id: string) => host.querySelector<HTMLElement>(`[data-mcp-context^="song ${id}:"]`);
  const button = (label: string, scope: ParentNode = host) => [...scope.querySelectorAll<HTMLButtonElement>('button')]
    .find(item => item.textContent?.trim() === label)!;
  const checkbox = () => row(active.id)?.querySelector<HTMLButtonElement>('button[aria-label^="Deselect "]');
  const search = (value: string) => {
    const field = host.querySelector<HTMLInputElement>(`input[placeholder="${translations.en.searchYourSongs}"]`)!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const checkWindow = (expected: number) => {
    if (count === 50) expect(rows()).toHaveLength(expected);
    else {
      expect(rows().length).toBeGreaterThan(0);
      expect(rows().length).toBeLessThan(60);
      expect(host.querySelector('[data-library-row]')).not.toBeNull();
    }
  };

  try {
    render([pending, failed, ...songs], active);
    const scroll = host.querySelector<HTMLDivElement>('.overflow-y-auto')!;
    Object.defineProperty(scroll, 'clientHeight', { value: 800 });
    act(() => {
      scroll.dispatchEvent(new Event('scroll'));
      flushFrame();
    });
    checkWindow(count + 2);
    const playing = row(active.id)!;
    expect(playing.querySelector('button[aria-pressed="true"][aria-label*=": Kept archive"]')).not.toBeNull();
    act(() => playing.querySelector<HTMLButtonElement>('button[aria-label="Select Kept archive"]')!.click());

    render([pending, failed, inserted, ...songs], active);
    expect(row(inserted.id)).not.toBeNull();
    expect(row(active.id)).toBe(playing);
    expect(checkbox()?.getAttribute('aria-pressed')).toBe('true');
    checkWindow(count + 3);
    render([pending, failed, inserted, edited, ...songs.slice(1)], edited);
    expect(row(active.id)).toBe(playing);
    expect(playing.getAttribute('data-mcp-context')).toBe('song library-id-42: Kept edited title');
    expect(playing.querySelector('button[aria-pressed="true"][aria-label*=": Kept edited title"]')).not.toBeNull();
    expect(checkbox()?.getAttribute('aria-label')).toBe('Deselect Kept edited title');
    expect(row(pending.id)).not.toBeNull();
    expect(row(failed.id)).not.toBeNull();
    checkWindow(count + 3);
    if (count === 5000) {
      const windowedList = host.querySelector('[data-library-row]')!.parentElement!;
      const rect = vi.spyOn(windowedList, 'getBoundingClientRect')
        .mockImplementation(() => new DOMRect(0, -scroll.scrollTop, 0, 0));
      try {
        act(() => {
          scroll.scrollTop = (count + 3) * 96 - 800;
          window.dispatchEvent(new Event('resize'));
          flushFrame();
        });
        expect(row('item-0')).not.toBeNull();
        expect(row(active.id)).toBeNull();
        checkWindow(count + 3);
        act(() => {
          scroll.scrollTop = 0;
          scroll.dispatchEvent(new Event('scroll'));
          flushFrame();
        });
        expect(checkbox()?.getAttribute('aria-pressed')).toBe('true');
      } finally {
        rect.mockRestore();
      }
    }

    search('Catalog');
    checkWindow(count - 2);
    expect(row(active.id)).toBeNull();
    const filtered = songs.slice(2).reverse();
    const middle = Math.floor(filtered.length / 2);
    const anchor = filtered[middle];
    const catalogInsert = { ...inserted, title: 'Catalog new entry' };
    const catalogEdit = { ...anchor, title: 'Catalog revised entry' };
    const originalEntries = [pending, failed, inserted, edited, ...songs.slice(1)];
    const geometry = count > 50 ? vi.spyOn(host.querySelector('[data-library-row]')!.parentElement!, 'getBoundingClientRect')
      .mockImplementation(() => new DOMRect(0, -scroll.scrollTop, 0, 0)) : undefined;
    try {
      const move = (position: number) => act(() => {
        scroll.scrollTop = position;
        scroll.dispatchEvent(new Event('scroll'));
        flushFrame();
      });
      const position = middle * 96 + 9;
      if (geometry) move(position);
      const anchorNode = row(anchor.id)!;
      act(() => anchorNode.querySelector<HTMLButtonElement>('button[aria-label^="Select "]')!.click());
      render([catalogInsert, ...originalEntries.map(entry => entry.id === anchor.id ? catalogEdit : entry)], edited);
      expect(row(anchor.id)).toBe(anchorNode);
      expect(anchorNode.querySelector('button[aria-label="Deselect Catalog revised entry"]')?.getAttribute('aria-pressed')).toBe('true');
      expect(row(active.id)).toBeNull();
      if (geometry) {
        expect(scroll.scrollTop).toBe(position + 96);
        move(0);
      }
      checkWindow(count - 1);
      render(originalEntries, edited);
    } finally {
      geometry?.mockRestore();
    }
    search('Kept');
    expect(rows()).toHaveLength(2);
    expect(checkbox()?.getAttribute('aria-pressed')).toBe('true');
    act(() => button(translations.en.filters).click());
    act(() => button(translations.en.liked, host.querySelector('[role="menu"]')!).click());
    expect(rows()).toHaveLength(1);
    expect(row(active.id)).not.toBeNull();
    search('no-matching-song-here');
    expect(rows()).toHaveLength(0);
    act(() => button(translations.en.clearFilters).click());
    checkWindow(count + 3);
    expect(checkbox()?.getAttribute('aria-pressed')).toBe('true');
    expect(row(pending.id)).not.toBeNull();
    expect(row(failed.id)).not.toBeNull();
    expect(play).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();

    act(() => row(active.id)!.querySelector<HTMLButtonElement>('button[aria-pressed="true"][aria-label*=": Kept edited title"]')!.click());
    expect(play).toHaveBeenCalledExactlyOnceWith(edited, expect.arrayContaining([edited, inserted]));
    expect(play.mock.calls[0][0].audioUrl).toBe(active.audioUrl);
    expect(play.mock.calls[0][1]).toHaveLength(count + 1);
  } finally {
    act(() => root.unmount());
    host.remove();
    raf.mockRestore();
    vi.unstubAllGlobals();
    if (previousLanguage === null) localStorage.removeItem('language'); else localStorage.setItem('language', previousLanguage);
    document.documentElement.lang = previousLang;
    document.title = previousTitle;
  }
});

it.each(['paid_audio_pending', 'paid_audio_in_memory'] as const)('protects %s from bulk cleanup and keeps local recovery and WAV available', async failureCode => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const previous = localStorage.getItem('language');
  const lang = document.documentElement.lang;
  const title = document.title;
  localStorage.setItem('language', 'en');
  const paid: Song = { id: 'paid', jobId: 'openrouter-42', title: 'Recorded', lyrics: '', style: '', tags: [],
    coverUrl: '', duration: '1:00', createdAt: new Date(0), stage: 'failed', failureCode };
  const other: Song = { ...paid, id: 'other', jobId: 'other-job', failureCode: undefined };
  const action = vi.fn().mockResolvedValue(undefined);
  const remove = vi.fn();
  const reset = vi.fn();
  const noop = () => undefined;
  const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label)!;
  try {
    act(() => root.render(<I18nProvider>
      <SongList songs={[paid, other]} currentSong={null} selectedSong={null} likedSongIds={new Set()}
        isPlaying={false} onPlay={noop} onSelect={noop} onToggleLike={noop} onAddToPlaylist={noop}
        onDeleteMany={remove} onResetJob={reset} onPaidAction={action} />
    </I18nProvider>));
    await act(async () => { button('WAV ↓').click(); });
    await act(async () => { button('Save to library').click(); });
    expect(action.mock.calls).toEqual([['openrouter-42', 'wav'], ['openrouter-42', 'recover']]);
    act(() => button('Select').click());
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, cancelable: true })); });
    act(() => button('Delete (1)').click());
    expect(remove.mock.calls).toEqual([[[other]]]);
    expect(reset).not.toHaveBeenCalled();
    expect(action).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    if (previous === null) localStorage.removeItem('language'); else localStorage.setItem('language', previous);
    document.documentElement.lang = lang;
    document.title = title;
  }
});

it('shows Vevo2 elapsed time without inventing progress, resets on a new job and stops on cancel', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-15T00:46:00Z'));
  const interval = vi.spyOn(window, 'setInterval');
  const clearInterval = vi.spyOn(window, 'clearInterval');
  const host = document.createElement('div');
  const root = createRoot(host);
  const noop = () => undefined;
  const track: Song = {
    id: 'vevo', jobId: 'vevo-238', title: '238-second song', lyrics: 'Example', style: '', tags: [],
    coverUrl: '', duration: '3:58', createdAt: new Date('2026-12-15T00:00:00Z'), ditModel: 'audio.cpp',
    isGenerating: true, stage: 'stageGeneratingTrack', generationParams: { music_source: { kind: 'audio_cpp', model: 'vevo2' } },
  };
  const render = (song: Song) => act(() => root.render(<I18nProvider>
    <SongList songs={[song]} currentSong={null} selectedSong={null} likedSongIds={new Set()}
      isPlaying={false} onPlay={noop} onSelect={noop} onToggleLike={noop} onAddToPlaylist={noop} />
  </I18nProvider>));
  const timer = () => host.querySelector('time[datetime^="PT"]');
  try {
    render(track);
    expect(timer()?.textContent).toBe('46:00');
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(timer()?.textContent).toBe('46:01');
    const next = { ...track, jobId: 'next', createdAt: new Date() };
    render(next);
    expect(timer()?.textContent).toBe('0:00');
    const nextTimer = interval.mock.results.at(-1)?.value;
    render({ ...next, stage: 'stageStopping' });
    expect(timer()).toBeNull();
    expect(clearInterval).toHaveBeenCalledWith(nextTimer);
    render({ ...next, generationParams: { model: 'other-audio-cpp' } });
    expect(timer()).toBeNull();
    render(next);
    expect(timer()).not.toBeNull();
  } finally {
    const activeTimer = interval.mock.results.at(-1)?.value;
    act(() => root.unmount());
    expect(clearInterval).toHaveBeenCalledWith(activeTimer);
    interval.mockRestore();
    clearInterval.mockRestore();
    vi.useRealTimers();
  }
});

it('subscribes to an active job only after Play and releases the preview when the job stops', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const play = vi.fn();
  const noop = () => undefined;
  const render = (stage: string) => {
    const song = { id: 'track', jobId: 'local-job', title: 'Preview', lyrics: '', style: '', tags: [],
      createdAt: new Date(), isGenerating: true, streaming: true, stage } as Song;
    act(() => root.render(<I18nProvider>
      <SongList songs={[song]} currentSong={null} selectedSong={null} likedSongIds={new Set()}
        isPlaying={false} onPlay={play} onSelect={noop} onToggleLike={noop} onAddToPlaylist={noop} />
    </I18nProvider>));
  };
  try {
    render('stageGeneratingTrack');
    const preview = host.querySelector('audio')!;
    expect(preview.hasAttribute('src')).toBe(false);
    const listen = vi.spyOn(preview, 'play').mockResolvedValue(undefined);
    const pause = vi.spyOn(preview, 'pause').mockImplementation(noop);
    vi.spyOn(preview, 'load').mockImplementation(noop);
    act(() => preview.parentElement!.querySelector('button')!.click());
    expect(listen).toHaveBeenCalledOnce();
    expect(play).not.toHaveBeenCalled();
    expect(preview.src).toContain('/v1/music/jobs/local-job/preview');
    render('stageStopping');
    expect(pause).toHaveBeenCalled();
    expect(preview.hasAttribute('src')).toBe(false);
  } finally {
    act(() => root.unmount());
    vi.restoreAllMocks();
  }
});

it.each(['failed', 'cancelled'] as const)('only allows bulk selection of %s jobs when both cleanup handlers are available', stage => {
  const previousLanguage = localStorage.getItem('language');
  const previousDocumentLanguage = document.documentElement.lang;
  const previousTitle = document.title;
  localStorage.setItem('language', 'en');
  const host = document.createElement('div');
  const root = createRoot(host);
  const song: Song = {
    id: 'recorded', title: 'Recorded', lyrics: '', style: '', tags: [], coverUrl: '',
    duration: '1:00', createdAt: new Date(0), audioUrl: '/recorded.flac',
  };
  const ended: Song = { ...song, id: 'ended', jobId: 'ended-job', title: 'Ended', audioUrl: undefined, stage };
  const active: Song = {
    ...ended, id: 'active', jobId: 'active-job', title: 'Active', isGenerating: true, stage: 'stageGeneratingTrack',
  };
  const songs = [song, ended, active];
  const noop = () => undefined;
  const deleteMany = vi.fn();
  const addManyToPlaylist = vi.fn();
  const resetJob = vi.fn();
  const render = (onDeleteMany?: (songs: Song[]) => void) => act(() => root.render(
    <I18nProvider>
      <SongList songs={songs} currentSong={null} selectedSong={null} likedSongIds={new Set()}
        isPlaying={false} onPlay={noop} onSelect={noop} onToggleLike={noop} onAddToPlaylist={noop}
        onAddManyToPlaylist={addManyToPlaylist} onDeleteMany={onDeleteMany} onResetJob={resetJob} />
    </I18nProvider>,
  ));
  const row = (track: Song) => host.querySelector<HTMLElement>(`[data-mcp-context="song ${track.id}: ${track.title}"]`)!;
  const checkbox = (track: Song) => row(track).querySelector<HTMLButtonElement>('button[aria-pressed][aria-label*="elect "]')!;
  const toolbarButton = (label: RegExp) => [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => label.test(button.textContent?.trim() ?? ''));
  const playlist = () => toolbarButton(/^Add to Playlist$/i);
  const selectAll = () => act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, cancelable: true }));
  });

  try {
    render();
    act(() => toolbarButton(/^Select$/i)!.click());
    expect(checkbox(ended).disabled).toBe(true);
    act(() => {
      checkbox(ended).click();
      row(ended).click();
    });
    expect(checkbox(ended).getAttribute('aria-pressed')).toBe('false');
    selectAll();
    expect(checkbox(song).getAttribute('aria-pressed')).toBe('true');
    expect(checkbox(ended).getAttribute('aria-pressed')).toBe('false');
    expect(playlist()?.disabled).toBe(false);
    act(() => playlist()!.click());
    expect(addManyToPlaylist).toHaveBeenLastCalledWith([song]);
    act(() => row(ended).querySelector<HTMLButtonElement>('button[title][aria-label]')!.click());
    expect(resetJob).toHaveBeenCalledWith('ended-job');

    render(deleteMany);
    expect(checkbox(ended).disabled).toBe(false);
    expect(checkbox(active).disabled).toBe(true);
    act(() => row(ended).click());
    expect(checkbox(ended).getAttribute('aria-pressed')).toBe('true');
    selectAll();
    expect(checkbox(active).getAttribute('aria-pressed')).toBe('false');
    expect(playlist()).toBeUndefined();
    act(() => toolbarButton(/^Delete \(2\)$/i)!.click());
    expect(deleteMany).toHaveBeenCalledWith(expect.arrayContaining([song, ended]));
    expect(deleteMany.mock.calls[0][0]).toHaveLength(2);

    render();
    expect(checkbox(ended).disabled).toBe(true);
    expect(checkbox(ended).getAttribute('aria-pressed')).toBe('false');
    expect(playlist()?.disabled).toBe(false);
    act(() => playlist()!.click());
    expect(addManyToPlaylist).toHaveBeenCalledTimes(2);
    expect(addManyToPlaylist).toHaveBeenLastCalledWith([song]);
  } finally {
    act(() => root.unmount());
    if (previousLanguage === null) localStorage.removeItem('language');
    else localStorage.setItem('language', previousLanguage);
    document.documentElement.lang = previousDocumentLanguage;
    document.title = previousTitle;
  }
});

it('keeps playback and bulk selection on the full library while mounting only a window', () => {
  const previousLanguage = localStorage.getItem('language');
  const previousDocumentLanguage = document.documentElement.lang;
  const previousTitle = document.title;
  localStorage.setItem('language', 'en');
  const host = document.createElement('div');
  const root = createRoot(host);
  const play = vi.fn();
  const addMany = vi.fn();
  const noop = () => undefined;
  const songs: Song[] = Array.from({ length: 1553 }, (_, index) => ({
    id: `track-${index}`, title: `Track ${index}`, lyrics: '', style: '', tags: [], coverUrl: '',
    duration: '1:00', createdAt: new Date(index), audioUrl: `/track-${index}.flac`,
  }));
  const render = (entries: Song[], embedded = false) => act(() => root.render(
    <I18nProvider>
      <SongList songs={entries} currentSong={null} selectedSong={null} likedSongIds={new Set()}
        isPlaying={false} embedded={embedded} onPlay={play} onSelect={noop} onToggleLike={noop}
        onAddToPlaylist={noop} onAddManyToPlaylist={addMany} />
    </I18nProvider>,
  ));
  const rows = () => host.querySelectorAll('[data-mcp-context^="song "]');
  const button = (label: RegExp) => [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find(element => label.test(element.textContent?.trim() ?? ''))!;

  try {
    render(songs);
    expect(rows().length).toBeGreaterThan(0);
    expect(rows().length).toBeLessThan(60);
    act(() => rows()[0].querySelector<HTMLButtonElement>('button[aria-label*=": Track "]')!.click());
    expect(new Set(play.mock.calls[0][1])).toEqual(new Set(songs));

    act(() => button(/^Select$/i).click());
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true })); });
    act(() => button(/^Add to Playlist$/i).click());
    expect(new Set(addMany.mock.calls[0][0])).toEqual(new Set(songs));

    render(songs.slice(0, 2));
    expect(rows()).toHaveLength(2);
    render(songs.slice(0, 50));
    expect(rows()).toHaveLength(50);
    expect(host.querySelector('[data-library-row]')).toBeNull();
    render(songs.slice(0, 201), true);
    expect(rows()).toHaveLength(201);
    expect(host.querySelector('[data-library-row]')).toBeNull();
  } finally {
    act(() => root.unmount());
    if (previousLanguage === null) localStorage.removeItem('language');
    else localStorage.setItem('language', previousLanguage);
    document.documentElement.lang = previousDocumentLanguage;
    document.title = previousTitle;
  }
});

it.each(Object.keys(LANGUAGE_NAMES))('keeps Q8 unchanged and uses localized own labels in %s', language => {
  const previousLanguage = localStorage.getItem('language');
  const previousDocumentLanguage = document.documentElement.lang;
  const previousTitle = document.title;
  localStorage.setItem('language', language);
  const host = document.createElement('div');
  const root = createRoot(host);
  const ownSong: Song = {
    id: 'own-song',
    title: 'Custom song',
    lyrics: '',
    style: '',
    coverUrl: '',
    tags: [],
    duration: '1:00',
    createdAt: new Date(0),
    ditModel: 'local',
    lmModel: 'own',
  };
  const q8Song: Song = { ...ownSong, id: 'q8-song', title: 'Quantized song', lmModel: 'quality-q8' };
  const noop = () => undefined;

  try {
    act(() => root.render(
      <I18nProvider>
        <SongList songs={[ownSong, q8Song]} currentSong={null} selectedSong={null} likedSongIds={new Set()}
          isPlaying={false} onPlay={noop} onSelect={noop} onToggleLike={noop} onAddToPlaylist={noop} />
      </I18nProvider>,
    ));

    expect(host.querySelector('span[title*="LM: quality-q8"]')?.textContent).toBe('Q8');
    const ownBadge = host.querySelector('span[title*="LM: own"]');
    if (language === 'ru') expect(ownBadge?.textContent).toBe('Своя');
    if (language === 'en') expect(ownBadge?.textContent).toBe('Own');
  } finally {
    act(() => root.unmount());
    if (previousLanguage === null) localStorage.removeItem('language');
    else localStorage.setItem('language', previousLanguage);
    document.documentElement.lang = previousDocumentLanguage;
    document.title = previousTitle;
  }
});
