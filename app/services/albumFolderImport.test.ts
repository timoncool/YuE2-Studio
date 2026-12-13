// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { groupAlbumFolders } from './albumFolderImport';

function audio(path: string) {
  const file = new File(['audio'], path.split('/').at(-1)!);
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
  it('handles the selected folder itself as an album', () => {
    expect(groupAlbumFolders([audio('My Album/track.ogg')])[0].name).toBe('My Album');
  });
  it('returns no albums for unsupported files', () => {
    expect(groupAlbumFolders([audio('Music/notes.txt')])).toEqual([]);
  });
});
