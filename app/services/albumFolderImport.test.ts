// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { groupAlbumFolders, importAlbumFolders } from './albumFolderImport';
import { createNativePlaylist } from './nativeLibrary';

vi.mock('./nativeLibrary', () => ({ createNativePlaylist: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function audio(path: string) {
  const file = new File(['audio'], path.split(/[\\/]/).at(-1)!);
  Object.defineProperty(file, 'webkitRelativePath', { value: path });
  return file;
}

describe('album folder imports', () => {
  it('groups albums by folder, skips non-audio, and sorts track numbers naturally', () => {
    const albums = groupAlbumFolders([audio('Music/Artist/Album A/10.mp3'), audio('Music/Artist/Album B/01.flac'), audio('Music/Artist/Album A/2.MP3'), audio('Music/Artist/Album A/cover.jpg')]);
    expect(albums.map(a => [a.name, a.files.map(f => f.name)])).toEqual([['Album A', ['2.MP3', '10.mp3']], ['Album B', ['01.flac']]]);
  });
  it('combines disc subfolders into a single album and keeps their order', () => {
    const albums = groupAlbumFolders([audio('Album/CD 2/01.wav'), audio('Album/CD 1/02.wav')]);
    expect(albums).toHaveLength(1);
    expect(albums[0].name).toBe('Album');
    expect(albums[0].files.map(f => f.webkitRelativePath)).toEqual(['Album/CD 1/02.wav', 'Album/CD 2/01.wav']);
  });
  it('orders mixed disc labels numerically after root tracks and keeps albums separate', () => {
    const paths = [
      'Music/Album/Disk-10/1.wav',
      'Music/Album/CD 02/10.wav',
      'Music\\Album\\Disc_1\\10.wav',
      'Music/Album/10.wav',
      'Music/Another Album/CD-1/1.wav',
      'Music/Album/Disk2/2.wav',
      'Music/Album/CD 02/2.wav',
      'Music\\Album\\Disc_1\\2.wav',
      'Music/Album/2.wav',
      'Music/Album/Disc_1/cover.png',
    ];
    const files = paths.map(audio);
    const albums = groupAlbumFolders(files);
    expect(albums.map(album => album.name)).toEqual(['Album', 'Another Album']);
    expect(albums[0].files.map(file => file.webkitRelativePath)).toEqual([8, 3, 7, 2, 6, 5, 1, 0].map(index => paths[index]));
    expect(albums[0].files[2]).toBe(files[7]);
    expect(albums[1].files).toEqual([files[4]]);
  });
  it('keeps successful tracks when a later upload fails and the user then cancels', async () => {
    const create = vi.mocked(createNativePlaylist);
    const fetch = vi.fn(async (_: string, init: RequestInit) => {
      const file = (init.body as FormData).get('audio') as File;
      return file.name === 'bad.wav'
        ? Response.json({ error: 'Bad file' }, { status: 400 })
        : Response.json({ id: 'recording-1' });
    });
    vi.stubGlobal('fetch', fetch);
    const groups = groupAlbumFolders([audio('A/CD1/1.wav'), audio('A/CD1/bad.wav'), audio('A/CD2/2.wav'), audio('B/1.wav')]);
    let cancelled = false;
    const result = await importAlbumFolders(groups, () => cancelled, (done, total) => {
      expect(total).toBe(4);
      if (done === 2) cancelled = true;
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/v1/library/import'), expect.objectContaining({ method: 'POST' }));
    expect(create).toHaveBeenCalledExactlyOnceWith('A', '', ['recording-1'], 'album');
    expect(result).toEqual({ tracks: 1, albums: 1, errors: ['A / bad.wav: Bad file'], cancelled: true });
  });
  it('handles the selected folder itself as an album', () => {
    expect(groupAlbumFolders([audio('My Album/track.ogg')])[0].name).toBe('My Album');
  });
  it('returns no albums for unsupported files', () => {
    expect(groupAlbumFolders([audio('Music/notes.txt')])).toEqual([]);
  });
});
