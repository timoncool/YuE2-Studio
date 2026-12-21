import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SongActionsProvider } from '../context/SongActionsContext';
import type { Song } from '../types';
import { recipeText } from '../i18n/musicRecipes';
import { FlashPlayback, FlashPreviewBar } from './FlashPreviewBar';

const queries = new QueryClient();

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key, songCount: String }) }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));

const { SongItem, SongList } = await import('./SongList');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const song = { id: 's1', title: 'Neon nights', style: 'synth-pop', lyrics: '', tags: [], duration: '1:00', audioUrl: '/a.flac', createdAt: new Date(0) } as unknown as Song;

it('offers only local actions and asks before discarding a paid WAV', async () => {
  const action = vi.fn(async () => {});
  const noop = () => {};
  act(() => root.render(<QueryClientProvider client={queries}>
    <SongItem song={{ ...song, stage: 'failed', failureCode: 'paid_audio_in_memory' }}
      isCurrent={false} isSelected={false} isSelectionMode={false} isChecked={false} isLiked={false}
      isPlaying={false} isOwner={false} onPlay={noop} onSelect={noop} onToggleSelect={noop} onToggleLike={noop}
      onAddToPlaylist={noop} onPaidAction={action} onResetJob={noop} />
  </QueryClientProvider>));
  expect(host.textContent).toContain('Only in memory');
  const click = async (label: string) => act(async () => {
    [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === label)!.click();
  });
  await click('WAV ↓');
  await click('Save to library');
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="delete"]')!.click());
  expect(action.mock.calls).toEqual([['wav'], ['recover']]);
  expect(document.body.textContent).toContain('Delete the unsaved audio?');
  await click('delete');
  expect(action.mock.calls).toEqual([['wav'], ['recover'], ['discard']]);
});

function item(isCurrent: boolean, isPlaying: boolean, onPlay: () => void, track = song, onSelect: () => void = () => undefined) {
  const noop = () => undefined;
  return (
    <QueryClientProvider client={queries}>
      <SongItem song={track} isCurrent={isCurrent} isSelected={false} isSelectionMode={false} isChecked={false} isLiked={false}
        isPlaying={isPlaying} isOwner={false} onPlay={onPlay} onSelect={onSelect} onToggleSelect={noop} onToggleLike={noop} onAddToPlaylist={noop} />
    </QueryClientProvider>
  );
}

it.each([
  ['Studio Song Pro', 'Studio Song Pro'],
  [undefined, 'provider/song-model'],
])('shows the recorded cloud model name with a fallback for older takes (%s)', (name, shown) => {
  act(() => root.render(item(false, false, vi.fn(), {
    ...song, ditModel: 'openrouter', generationParams: { model: 'provider/song-model', model_name: name },
  })));
  expect(host.textContent).toContain('OpenRouter');
  expect(host.textContent).toContain(shown);
  expect(host.querySelector('[title="provider/song-model"]')).not.toBeNull();
  expect(host.textContent).not.toContain('YuE2');
});

it.each([
  ['acestep-cpp', 'ACE-Step'],
  ['minimaxmusic-cpp', 'MiniMax Music 3'],
])('displays the original engine on a migrated %s take', (ditModel, label) => {
  act(() => root.render(item(false, false, vi.fn(), { ...song, ditModel, lmModel: 'balanced' })));
  expect(host.textContent).toContain(label);
  expect(host.textContent).not.toContain('YuE2');
});

const flashCard: Song = {
  ...song, ditModel: 'audio.cpp', audioUrl: undefined, isGenerating: true,
  stage: 'stageGeneratingTrack', streaming: true, jobId: 'night 7',
};

it('shares pause and resume with the Flash bar and keeps the bar after the card disappears', () => {
  const toggle = vi.fn();
  const stop = vi.fn();
  const onSelect = vi.fn();
  const onPlay = vi.fn();
  const render = (paused: boolean, showCard = true) => act(() => root.render(
    <FlashPlayback.Provider value={{ jobId: 'night 7', paused, toggle, stop }}>
      {showCard && item(false, false, onPlay, flashCard, onSelect)}
      <FlashPreviewBar />
    </FlashPlayback.Provider>
  ));
  const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  render(false);
  expect(host.querySelector('audio')).toBeNull();
  expect(host.querySelectorAll('button[aria-label="pause"]')).toHaveLength(2);
  const cover = host.querySelector<HTMLButtonElement>('button[aria-label="pause"][aria-pressed="true"]')!;
  act(() => cover.click());
  expect(toggle.mock.calls).toEqual([[]]);
  expect(onSelect).not.toHaveBeenCalled();
  expect(onPlay).not.toHaveBeenCalled();

  render(true);
  expect(button(recipeText.en.listen).getAttribute('aria-pressed')).toBe('false');
  expect(host.querySelector('audio')).toBeNull();
  expect(button('play').title).toBe('play');
  act(() => button('play').click());
  expect(toggle.mock.calls).toEqual([[], []]);

  render(false, false);
  expect(stop).not.toHaveBeenCalled();
  expect(host.textContent).toContain('ACE Music V1 Flash');
  expect(host.textContent).toContain(recipeText.en.listen);
  expect(button('pause').title).toBe('pause');
  act(() => button('pause').click());
  expect(toggle.mock.calls).toEqual([[], [], []]);
  act(() => button('close').click());
  expect(stop.mock.calls).toEqual([[]]);
  act(() => root.render(<FlashPreviewBar />));
  expect(host.firstChild).toBeNull();
});

it('keeps a manual preview for a different job and releases it when playback matches', async () => {
  const toggle = vi.fn();
  const stop = vi.fn();
  const render = (jobId: string) => act(() => root.render(
    <FlashPlayback.Provider value={{ jobId, paused: false, toggle, stop }}>
      {item(false, false, vi.fn(), flashCard)}
    </FlashPlayback.Provider>
  ));
  render('another job');
  const audio = host.querySelector('audio')!;
  expect(audio.hasAttribute('src')).toBe(false);
  const play = vi.spyOn(audio, 'play').mockResolvedValue();
  vi.spyOn(audio, 'pause').mockImplementation(() => {});
  vi.spyOn(audio, 'load').mockImplementation(() => {});
  await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${recipeText.en.listen}"]`)!.click());
  expect(play).toHaveBeenCalledOnce();
  expect(audio.src).toContain('/v1/music/jobs/night%207/preview');
  render('night 7');
  expect(audio.hasAttribute('src')).toBe(false);
  expect(host.querySelector('audio')).toBeNull();
  expect(toggle).not.toHaveBeenCalled();
  expect(stop).not.toHaveBeenCalled();
});

it('opens the recipe preview only on Play and releases the HTTP audio source on completion', async () => {
  const onPlay = vi.fn();
  act(() => root.render(item(false, false, onPlay, {
    ...song, ditModel: 'audio.cpp', audioUrl: undefined, isGenerating: true, stage: 'stageGeneratingTrack',
    streaming: true, jobId: 'night 7',
    generationParams: { recipe: { title: 'Night Singer', variant: 'Q8', fields: [] } },
  })));
  const audio = host.querySelector('audio')!;
  expect(audio.getAttribute('src')).toBeNull();
  const play = vi.spyOn(audio, 'play').mockResolvedValue();
  const pause = vi.spyOn(audio, 'pause').mockImplementation(() => {});
  const load = vi.spyOn(audio, 'load').mockImplementation(() => {});
  expect(host.textContent).toContain('Night Singer');
  await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${recipeText.en.listen}"]`)!.click());
  expect(play).toHaveBeenCalledOnce();
  expect(audio.getAttribute('src')).toContain('/v1/music/jobs/night%207/preview');
  expect(onPlay).not.toHaveBeenCalled();
  act(() => root.render(item(false, false, onPlay)));
  expect(audio.hasAttribute('src')).toBe(false);
  expect(pause).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledOnce();
});

it('shows audio.cpp on a Music3 card while the song is being generated', () => {
  act(() => root.render(item(false, false, vi.fn(), {
    ...song, ditModel: 'audio.cpp', audioUrl: undefined, isGenerating: true, stage: 'stageGeneratingTrack',
  })));
  expect(host.textContent).toContain('audio.cpp');
  expect(host.textContent).not.toContain('YuE2');
});

it.each([false, true])('labels the first song menu group Library (queue offered: %s)', queueOffered => {
  const queue = queueOffered ? vi.fn() : undefined;
  act(() => root.render(
    <SongActionsProvider value={{ queue, addToAlbum: vi.fn() }}>
      {item(false, false, vi.fn(), { ...song, audioUrl: undefined })}
    </SongActionsProvider>,
  ));
  act(() => host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"][aria-label="moreActions"]')!.click());

  const firstGroup = document.querySelector('[role="menu"] > [role="group"]')!;
  expect(firstGroup.getAttribute('aria-label')).toBe('library');
  const buttons = [...firstGroup.querySelectorAll('button')];
  expect(buttons.map(button => button.textContent)).toEqual(queueOffered
    ? ['playNextMenu', 'addToQueueMenu', 'addToPlaylist', 'addToAlbum', 'download']
    : ['addToPlaylist', 'addToAlbum', 'download']);
});

it('groups video with Export and karaoke and its failure with Notes', async () => {
  const exportVideo = vi.fn();
  queries.setQueryData(['karaoke-status'], { ready: true });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/v1/karaoke/status') return Response.json({ ready: true });
    if (url === '/v1/library/songs/s1/karaoke') return Response.json({ error: 'karaoke.no-match' }, { status: 422 });
    return new Response('{}', { status: 404 });
  }));
  await act(async () => root.render(
    <SongActionsProvider value={{ exportVideo }}>
      {item(false, false, vi.fn(), { ...song, lyrics: 'Neon nights' })}
    </SongActionsProvider>,
  ));
  act(() => host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"][aria-label="moreActions"]')!.click());

  const menu = document.querySelector('[role="menu"]')!;
  const exports = menu.querySelector('[role="group"][aria-label="exportMenu"]')!;
  const notes = menu.querySelector('[role="group"][aria-label="Notes"]')!;
  const exportButtons = [...exports.querySelectorAll('button')];
  expect(exportButtons.map(button => button.textContent)).toEqual(['exportMenu', 'videoExport']);
  const noteButtons = [...notes.querySelectorAll('button')];
  expect(noteButtons.map(button => button.textContent)).toEqual([
    'midiMenu', 'Score: transcribemelody', 'Score: transcribefull', 'karaokeMake',
  ]);
  await act(async () => noteButtons[3].click());
  expect(notes.querySelector('[role="alert"]')?.textContent).toContain('karaokeNoMatch');
  act(() => exportButtons[1].click());
  expect(exportVideo).toHaveBeenCalledWith(expect.objectContaining({ id: song.id }));
});

describe('the play control of a song row (YuE2 Studio #171)', () => {
  it('is a button named by the song, pressed while it plays, that starts the song from the keyboard', () => {
    const onPlay = vi.fn();
    act(() => root.render(item(false, false, onPlay)));
    const button = host.querySelector<HTMLButtonElement>('button[aria-label="play: Neon nights"]');
    expect(button).not.toBeNull();
    expect(button!.type).toBe('button');
    expect(button!.getAttribute('aria-pressed')).toBe('false');
    act(() => { button!.click(); });
    expect(onPlay).toHaveBeenCalledTimes(1);

    act(() => root.render(item(true, true, onPlay)));
    const playing = host.querySelector<HTMLButtonElement>('button[aria-label="pause: Neon nights"]');
    expect(playing?.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('the heart of a song row and the rating in the song menu (YuE2 Studio #609)', () => {
  const noop = () => undefined;
  function row(track: Song, liked: boolean, onToggleLike = noop, actions = {}) {
    return (
      <QueryClientProvider client={queries}>
        <SongActionsProvider value={actions}>
          <SongItem song={track} isCurrent={false} isSelected={false} isSelectionMode={false} isChecked={false} isLiked={liked}
            isPlaying={false} isOwner={false} onPlay={noop} onSelect={noop} onToggleSelect={noop} onToggleLike={onToggleLike} onAddToPlaylist={noop} />
        </SongActionsProvider>
      </QueryClientProvider>
    );
  }
  const heart = () => host.querySelector<HTMLButtonElement>('button[aria-label^="like"]')!;
  const menuItem = (text: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(entry => entry.textContent === text)!;

  it('likes with one click, shows no counter and opens the levels only once liked', () => {
    const onToggleLike = vi.fn();
    const rateSong = vi.fn();
    const unlikeSongs = vi.fn();
    act(() => root.render(row({ ...song, likeCount: 777 }, false, onToggleLike, { rateSong, unlikeSongs })));
    expect(host.textContent).not.toContain('777');
    act(() => heart().click());
    expect(onToggleLike).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="menu"]')).toBeNull();

    act(() => root.render(row({ ...song, rating: 4 }, true, onToggleLike, { rateSong, unlikeSongs })));
    expect(heart().getAttribute('aria-label')).toBe('like · ratingLevel');
    expect(heart().textContent).toBe('4');
    act(() => heart().click());
    const levels = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(levels.map(level => level.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false', 'true', 'false']);
    act(() => levels[1].click());
    expect(rateSong).toHaveBeenCalledWith('s1', 2);
    expect(document.querySelector('[role="menu"]')).toBeNull();

    act(() => heart().click());
    act(() => menuItem('ratingRemoveLike').click());
    expect(unlikeSongs).toHaveBeenCalledWith(['s1']);
  });

  it('shows no heart on a file brought in beside the songs', () => {
    act(() => root.render(row({ ...song, id: 'upload_1' }, false)));
    expect(host.querySelector('button[aria-label^="like"]')).toBeNull();
  });

  it('offers the levels in the song menu with the current one checked, and takes the like back from there', () => {
    const rateSong = vi.fn();
    const unlikeSongs = vi.fn();
    act(() => root.render(row({ ...song, rating: 2 }, true, noop, { rateSong, unlikeSongs })));
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="moreActions"]')!.click());
    const group = document.querySelector('[role="menu"] > [role="group"][aria-label="ratingGroup"]')!;
    const levels = [...group.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(levels.map(level => level.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false', 'false', 'false']);
    act(() => levels[1].click());
    expect(rateSong).toHaveBeenCalledWith('s1', null);
    expect(document.querySelector('[role="menu"]')).toBeNull();

    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="moreActions"]')!.click());
    act(() => menuItem('ratingRemoveLike').click());
    expect(unlikeSongs).toHaveBeenCalledWith(['s1']);
  });

  it('opens the comparison and loads a deck from the song menu', async () => {
    const compare = vi.fn();
    window.addEventListener('yue:compare', compare);
    const { onDjLoad, takeDjLoad } = await import('../services/djMode');
    const loaded = vi.fn();
    const stop = onDjLoad(loaded);
    try {
      act(() => root.render(row(song, false)));
      const open = () => act(() => host.querySelector<HTMLButtonElement>('button[aria-label="moreActions"]')!.click());
      open();
      act(() => menuItem('compareWith').click());
      expect((compare.mock.calls[0][0] as CustomEvent).detail.a.id).toBe('s1');
      open();
      act(() => menuItem('compareDjDeckB').click());
      expect(takeDjLoad()).toEqual({ songId: 's1', deck: 'B' });
      expect(loaded).toHaveBeenCalledTimes(1);
    } finally {
      stop();
      window.removeEventListener('yue:compare', compare);
    }
  });

  it('holds the compare and deck items back, with the reason, while the song is still being made', () => {
    act(() => root.render(row({ ...song, audioUrl: undefined }, false)));
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="moreActions"]')!.click());
    const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .filter(entry => ['compareWith', 'compareDjDeckA', 'compareDjDeckB'].some(name => entry.textContent?.startsWith(name)));
    expect(items).toHaveLength(3);
    for (const entry of items) {
      expect(entry.disabled).toBe(true);
      expect(entry.textContent).toContain('compareSongGenerating');
    }
  });
});

describe('Suno-style multi-selection never steals the song details click', () => {
  it('opens details from a row but only selects from its checkbox', () => {
    const onSelect = vi.fn();
    const onToggleSelect = vi.fn();
    const noop = () => undefined;
    act(() => root.render(
      <QueryClientProvider client={queries}>
        <SongItem song={song} isCurrent={false} isSelected={false} isSelectionMode={true}
          isChecked={false} isLiked={false} isPlaying={false} isOwner={false}
          onPlay={noop} onSelect={onSelect} onToggleSelect={onToggleSelect}
          onToggleLike={noop} onAddToPlaylist={noop} />
      </QueryClientProvider>
    ));
    const row = host.querySelector<HTMLElement>('[data-mcp-context^="song "]');
    expect(row).not.toBeNull();
    act(() => row!.click());
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onToggleSelect).not.toHaveBeenCalled();

    const checkbox = host.querySelector<HTMLButtonElement>('button[aria-label="Select Neon nights"]');
    expect(checkbox).not.toBeNull();
    act(() => checkbox!.click());
    expect(onToggleSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});


describe('bulk collection selection', () => {
  it('sends all selected songs to the album action without invoking the playlist action', () => {
    const second = { ...song, id: 's2', title: 'Second song' };
    const songs = [song, second];
    const onAddManyToAlbum = vi.fn();
    const onAddManyToPlaylist = vi.fn();
    const noop = () => undefined;
    act(() => root.render(
      <QueryClientProvider client={queries}>
        <SongList songs={songs} currentSong={null} selectedSong={null} likedSongIds={new Set()}
          isPlaying={false} onPlay={noop} onSelect={noop} onToggleLike={noop} onAddToPlaylist={noop}
          onAddManyToPlaylist={onAddManyToPlaylist} onAddManyToAlbum={onAddManyToAlbum} />
      </QueryClientProvider>
    ));
    const button = (label: string) => Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(el => el.textContent?.trim() === label)!;
    expect(button('addToAlbum')).toBeUndefined();
    act(() => button('select').click());
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Select Neon nights"]')!.click());
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Select Second song"]')!.click());
    act(() => button('addToAlbum').click());
    expect(onAddManyToAlbum).toHaveBeenCalledTimes(1);
    expect(onAddManyToAlbum.mock.calls[0][0].map((entry: Song) => entry.id).sort()).toEqual(['s1', 's2']);
    expect(onAddManyToPlaylist).not.toHaveBeenCalled();
    act(() => button('addToPlaylist').click());
    expect(onAddManyToPlaylist).toHaveBeenCalledWith(onAddManyToAlbum.mock.calls[0][0]);
  });
});
