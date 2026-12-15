import { describe, expect, it } from 'vitest';
import { coversOf, derivedBy, libraryFailure, restoredOf, shownSongs, stemForRestore, toolsSongOnOpen } from './toolsSong';

describe('restoredOf and derivedBy', () => {
  const songs = [
    { id: 'a', metadata: {} },
    { id: 'a-stem', metadata: { derived: { from: 'a', tool: 'stems' } } },
    { id: 'a-restored', metadata: { derived: { from: 'a', tool: 'restore' } } },
    { id: 'file-restored', metadata: { derived: { from_file: 'old', tool: 'restore' } } },
  ];

  it('finds the track a restoration of the song made, and none for another song', () => {
    expect(restoredOf(songs, 'a')).toBe('a-restored');
    expect(restoredOf(songs, 'b')).toBeNull();
    expect(restoredOf(songs, '')).toBeNull();
  });

  it('knows a restored track, a recording restored from a file among them', () => {
    expect(derivedBy(songs[2], 'restore')).toBe(true);
    expect(derivedBy(songs[3], 'restore')).toBe(true);
    expect(derivedBy(songs[1], 'restore')).toBe(false);
    expect(derivedBy(undefined, 'restore')).toBe(false);
  });
});

describe('stemForRestore', () => {
  const source = { id: 'src' };
  const stem = { id: 'stem', metadata: { derived: { tool: 'stems', from: 'src', settings: { stem: 'instrumental' } } } };
  const label = (key: string) => key === 'stem_instrumental' ? 'Instrumental' : key === 'stem_other' ? 'Other' : key;

  it('returns no warning data when the chosen track is not a stem', () => {
    expect(stemForRestore([source, stem], 'src', label)).toEqual({ stem: null, sourceId: null });
    expect(stemForRestore([source, stem], '', label)).toEqual({ stem: null, sourceId: null });
  });

  it('returns the translated name and the available original song', () => {
    expect(stemForRestore([source, stem], 'stem', label)).toEqual({ stem: 'Instrumental', sourceId: 'src' });
  });

  it('does not expose untranslated keys as stem names', () => {
    expect(stemForRestore([source, stem], 'stem', key => key)).toEqual({ stem: '', sourceId: 'src' });
  });

  it('uses the other stem label when the name is empty', () => {
    const unnamed = { id: 'stem', metadata: { derived: { tool: 'stems', from: 'src', settings: { stem: '' } } } };
    expect(stemForRestore([source, unnamed], 'stem', label)).toEqual({ stem: 'Other', sourceId: 'src' });
  });

  it('does not offer missing or already restored originals', () => {
    const restored = { id: 'src', metadata: { derived: { tool: 'restore', from: 'older' } } };
    expect(stemForRestore([stem], 'stem', label)).toEqual({ stem: 'Instrumental', sourceId: null });
    expect(stemForRestore([restored, stem], 'stem', label)).toEqual({ stem: 'Instrumental', sourceId: null });
  });

  it('follows older stems separated from stems to the original song', () => {
    const nested = { id: 'nested', metadata: { derived: { tool: 'stems', from: 'stem', settings: { stem: 'other' } } } };
    expect(stemForRestore([source, stem, nested], 'nested', label)).toEqual({ stem: 'Other', sourceId: 'src' });
    expect(stemForRestore([stem, nested], 'nested', label)).toEqual({ stem: 'Other', sourceId: null });
  });

  it('does not offer a song when the stem ancestry loops', () => {
    const loop = { id: 'src', metadata: { derived: { tool: 'stems', from: 'stem' } } };
    expect(stemForRestore([stem, loop], 'stem', label)).toEqual({ stem: 'Instrumental', sourceId: null });
  });
});

describe('libraryFailure', () => {
  it('says the status alone when the answer has no body', () => {
    expect(libraryFailure(502, '')).toBe('502');
    expect(libraryFailure(502, '  \n')).toBe('502');
  });

  it('adds what the library said', () => {
    expect(libraryFailure(500, 'database is locked')).toBe('500 database is locked');
  });
});

describe('shownSongs', () => {
  const list = ['a', 'b', 'c', 'd'].map(id => ({ id }));
  const ids = (songs: { id: string }[]) => songs.map(song => song.id);

  it('draws the first matches when the chosen song is among them', () => {
    expect(ids(shownSongs(list, 'b', 3))).toEqual(['a', 'b', 'c']);
  });

  it('puts a chosen song past the limit first', () => {
    expect(ids(shownSongs(list, 'd', 3))).toEqual(['d', 'a', 'b']);
  });

  it('leaves out a chosen song the search does not match', () => {
    expect(ids(shownSongs(list.slice(0, 2), 'd', 3))).toEqual(['a', 'b']);
  });
});

describe('toolsSongOnOpen', () => {
  const songs = ['a', 'b', 'c'];

  it('opens on the song a stems run is working on', () => {
    expect(toolsSongOnOpen(songs, [{ song_id: 'b', done: false }, null])).toBe('b');
  });

  it('opens on the song a MIDI run is working on', () => {
    expect(toolsSongOnOpen(songs, [null, { song_id: 'c', done: false }])).toBe('c');
  });

  it('takes the first song when every run has ended', () => {
    expect(toolsSongOnOpen(songs, [{ song_id: 'b', done: true }, { song_id: 'c', done: true }])).toBe('a');
  });

  it('passes over a run of a song no longer in the library', () => {
    expect(toolsSongOnOpen(songs, [{ song_id: 'gone', done: false }, { song_id: null, done: false }])).toBe('a');
  });

  it('is empty without songs', () => {
    expect(toolsSongOnOpen([], [{ song_id: 'b', done: false }])).toBe('');
  });
});

describe('coversOf', () => {
  it('lists the covers made of the song, newest first, and nothing else', () => {
    const songs = [
      { id: 'a', metadata: {}, created_at: '2026-01-01' },
      { id: 'old', metadata: { derived: { from: 'a', tool: 'cover' } }, created_at: '2026-01-02' },
      { id: 'new', metadata: { derived: { from: 'a', tool: 'cover' } }, created_at: '2026-01-05' },
      { id: 'stem', metadata: { derived: { from: 'a', tool: 'stems' } }, created_at: '2026-01-06' },
      { id: 'b-cover', metadata: { derived: { from: 'b', tool: 'cover' } }, created_at: '2026-01-07' },
    ];
    expect(coversOf(songs, 'a').map(song => song.id)).toEqual(['new', 'old']);
    expect(coversOf(songs, '')).toEqual([]);
  });
});
