import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Playlist, Song } from '../types';
import { PlaylistDetail } from './PlaylistDetail';
import { getNativePlaylist, updateNativePlaylist } from '../services/nativeLibrary';

const song: Song = {
    id: 'collection-song',
    title: 'A song to edit',
    lyrics: '',
    style: 'doo-wop',
    coverUrl: '',
    duration: '3:33',
    createdAt: new Date('2026-11-16T12:00:00Z'),
    audioUrl: '/test-song.mp3',
    tags: [],
};
const collection: Playlist = {
    id: 'collection',
    name: 'The Collection',
    kind: 'playlist',
    songIds: [song.id],
};

vi.mock('../context/I18nContext', () => ({
    useI18n: () => ({ t: (key: string) => key, songCount: (count: number) => String(count), language: 'en' }),
}));
vi.mock('../context/SongActionsContext', () => ({ useSongActions: () => ({}), ownsSong: () => true, SongActionsProvider: ({ children }: React.PropsWithChildren) => children }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'local-studio' } }) }));
vi.mock('./SongList', () => ({
    DENSITY_KEY: 'studio.library.density',
    readDensity: () => localStorage.getItem('studio.library.density') === 'compact' ? 'compact' : 'comfortable',
    SongItem: ({ song, onSelect, onPlay, compact, onToggleLike, onOpenCoverRegen, onSongUpdate, onRemoveFromCollection }: {
        song: Song; onSelect: () => void; onPlay: () => void; compact: boolean;
        onToggleLike: () => void; onOpenCoverRegen: () => void; onSongUpdate: (song: Song) => void;
        onRemoveFromCollection: () => void;
    }) => <div data-testid={compact ? 'compact-song' : 'comfortable-song'}>
        <button onClick={onSelect}>{song.title}</button>
        <button onClick={onPlay}>Play song</button>
        <button onClick={onToggleLike}>Like</button>
        <button onClick={onOpenCoverRegen}>Change cover</button>
        <button onClick={() => onSongUpdate(song)}>Rename</button>
        <button onClick={onRemoveFromCollection}>Remove from collection</button>
    </div>,
}));
vi.mock('../services/studioQueries', () => ({
    libraryChanged: vi.fn(),
    useLibraryTrashedSongs: () => ({ data: { songs: [], days: 30 }, isPending: false, isSuccess: true, isError: false }),
    useLibraryPlaylists: () => ({ data: [collection], isPending: false }),
    useLibrarySongs: () => ({ data: [song], isPending: false }),
    updateLibraryPlaylists: vi.fn(),
}));
vi.mock('../services/nativeLibrary', () => ({
    getNativePlaylist: vi.fn(),
    parseDuration: () => 213,
    updateNativePlaylist: vi.fn(),
    deleteNativePlaylist: vi.fn(),
    restoreTrashedSong: vi.fn(async () => undefined),
}));
vi.mock('./AlbumCover', () => ({ SongCover: () => <div>Song cover</div> }));
vi.mock('./PlaylistEditor', () => ({
    PlaylistCover: () => <div>Collection cover</div>,
    PlaylistEditModal: () => null,
    PlaylistMenu: () => null,
    playlistLength: () => '3 minutes',
    playlistSongs: (playlist: Playlist, songs: Song[]) => songs.filter(item => playlist.songIds?.includes(item.id)),
    collectionSongAvailability: (playlist: Playlist, songs: Song[]) => ({
        active: songs.filter(item => playlist.songIds?.includes(item.id)),
        inBin: [],
        missingIds: [],
    }),
    reorderVisibleCollectionSongs: vi.fn(),
}));
vi.mock('./SongDropdownMenu', () => ({ SongDropdownMenu: () => null }));
vi.mock('./PlaylistTakeComparison', () => ({ PlaylistTakeComparison: () => null }));
vi.mock('./ConfirmDialog', () => ({ ConfirmDialog: () => null }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
    localStorage.removeItem('studio.library.density');
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
});

describe('collection song details', () => {
    it('pauses and resumes the current song without replacing the queue', () => {
        const toggle = vi.fn();
        const play = vi.fn();
        host = document.body.appendChild(document.createElement('div'));
        root = createRoot(host);
        for (const playing of [true, false]) {
            act(() => root?.render(<PlaylistDetail playlistId={collection.id} onBack={vi.fn()}
                onPlaySong={play} onTogglePlayback={toggle} onSelect={vi.fn()} onCreateHere={vi.fn()}
                onReuseHere={vi.fn()} onOpenLibraryTake={vi.fn()} currentSong={song}
                isPlaying={playing} notify={vi.fn()} onError={vi.fn()} />));
            const button = host.querySelector<HTMLButtonElement>(playing ? 'button[aria-label="pause"]' : 'button[aria-label="play"]');
            act(() => button!.click());
        }
        expect(toggle).toHaveBeenCalledTimes(2);
        expect(play).not.toHaveBeenCalled();
    });
    it.each(['playlist', 'album'] as const)('undo in a %s preserves subsequent edits', async kind => {
        collection.kind = kind;
        const latest = { ...collection, name: 'Renamed', songIds: ['added-later'] };
        vi.mocked(getNativePlaylist).mockResolvedValue(latest);
        vi.mocked(updateNativePlaylist).mockImplementation(async (_, entry, songIds) => ({ ...entry, songIds }));
        const notify = vi.fn();
        host = document.createElement('div');
        document.body.append(host);
        root = createRoot(host);
        act(() => root?.render(<PlaylistDetail playlistId={collection.id} onBack={vi.fn()}
            onPlaySong={vi.fn()} onSelect={vi.fn()} onCreateHere={vi.fn()} onReuseHere={vi.fn()}
            onOpenLibraryTake={vi.fn()} currentSong={null} isPlaying={false} notify={notify} onError={vi.fn()} />));
        const remove = Array.from(host.querySelectorAll('button')).find(b => b.textContent === 'Remove from collection');
        await act(async () => { remove!.click(); });
        expect(updateNativePlaylist).toHaveBeenLastCalledWith(collection.id, collection, []);
        await act(async () => { await notify.mock.calls[0][2].onClick(); });
        expect(updateNativePlaylist).toHaveBeenLastCalledWith(collection.id, latest, [song.id, 'added-later']);
    });

    it.each(['playlist', 'album'] as const)('opens song details from a %s without playing it', kind => {
        collection.kind = kind;
        const onSelect = vi.fn();
        const onPlaySong = vi.fn();
        const onToggleLike = vi.fn();
        const onOpenCoverRegen = vi.fn();
        const onSongUpdate = vi.fn();
        host = document.createElement('div');
        document.body.append(host);
        root = createRoot(host);
        act(() => root?.render(
            <PlaylistDetail
                playlistId={collection.id}
                onBack={vi.fn()}
                onPlaySong={onPlaySong}
                onSelect={onSelect}
                onCreateHere={vi.fn()}
                onReuseHere={vi.fn()}
                onOpenLibraryTake={vi.fn()}
                onToggleLike={onToggleLike}
                onOpenCoverRegen={onOpenCoverRegen}
                onSongUpdate={onSongUpdate}
                currentSong={null}
                isPlaying={false}
                notify={vi.fn()}
                onError={vi.fn()}
            />,
        ));

        const row = host.querySelector<HTMLLIElement>('li[data-mcp-context^="song "]');
        expect(row).not.toBeNull();
        const details = Array.from(row?.querySelectorAll('button') ?? []).find(button => button.textContent === song.title);
        act(() => details?.click());
        expect(onSelect).toHaveBeenCalledWith(song);
        expect(onPlaySong).not.toHaveBeenCalled();

        const play = Array.from(row?.querySelectorAll('button') ?? []).find(button => button.textContent === 'Play song');
        act(() => play?.click());
        expect(onPlaySong).toHaveBeenCalledWith(song, [song]);
        const like = Array.from(row?.querySelectorAll('button') ?? []).find(button => button.textContent === 'Like');
        const cover = Array.from(row?.querySelectorAll('button') ?? []).find(button => button.textContent === 'Change cover');
        const rename = Array.from(row?.querySelectorAll('button') ?? []).find(button => button.textContent === 'Rename');
        act(() => { like?.click(); cover?.click(); rename?.click(); });
        expect(onToggleLike).toHaveBeenCalledWith(song.id);
        expect(onOpenCoverRegen).toHaveBeenCalledWith(song);
        expect(onSongUpdate).toHaveBeenCalledWith(song);

        const density = host.querySelector<HTMLButtonElement>('button[aria-pressed="false"][title="listCompact"]');
        expect(density).not.toBeNull();
        expect(host.querySelector('[data-testid="comfortable-song"]')).not.toBeNull();
        act(() => density?.click());
        expect(host.querySelector('[data-testid="compact-song"]')).not.toBeNull();
        expect(localStorage.getItem('studio.library.density')).toBe('compact');
    });
});
