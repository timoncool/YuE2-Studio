import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthProvider } from '../context/AuthContext';
import { apiUrl } from '../services/apiBase';
import { LibraryView } from './LibraryView';
import { TrackZipImport } from './TrackZipImport';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ language: 'en', songCount: String, t: (key: string) => key }),
}));
vi.mock('../services/studioQueries', async original => ({
  ...(await original<typeof import('../services/studioQueries')>()),
  useLibrarySongs: () => ({ data: [], isSuccess: true }),
  useLibraryTrashedSongs: () => ({}),
}));
vi.mock('./LegacyLibraryPreview', () => ({ LegacyLibraryPreview: () => null }));
vi.mock('./kit/SoundSource', () => ({ SoundSource: () => null }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const request = vi.fn<typeof fetch>();
const imported = vi.fn();
const file = new File(['zip'], 'songs.zip');
const sha256 = 'a'.repeat(64);
const items = ['First', 'Second', 'Third'].map((title, index) => ({
  index, title, caption: '<b>Jazz</b>', lyrics: 'Verse', extension: 'wav', bytes: 4096, song_id: String(index),
}));
const preview = { sha256, items };

beforeEach(() => {
  request.mockReset();
  imported.mockReset();
  vi.stubGlobal('fetch', request);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<TrackZipImport onImported={imported} />));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  sessionStorage.removeItem('studio.library.tab');
  sessionStorage.removeItem('studio.browse.library.tab');
});

function button(label: string) {
  const match = [...host.querySelectorAll('button')].find(node => node.textContent === label);
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

async function choose(archive = file, selector = 'input[accept=".zip"]') {
  const input = host.querySelector<HTMLInputElement>(selector)!;
  const transfer = new DataTransfer();
  transfer.items.add(archive);
  await act(async () => {
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(input.value).toBe('');
}

function checkRequest(position: number, indices?: number[]) {
  const [url, options] = request.mock.calls[position];
  expect(url).toBe(apiUrl(indices ? '/v1/imports/tracks' : '/v1/imports/tracks/preview'));
  expect(options?.method).toBe('POST');
  const body = options?.body as FormData;
  expect([...body.keys()]).toEqual(indices ? ['archive', 'selection'] : ['archive']);
  expect(body.get('archive')).toBe(file);
  if (indices) expect(JSON.parse(String(body.get('selection')))).toEqual({ sha256, indices });
}

it('previews only, imports checked tracks once and retries only failures with the original file', async () => {
  request.mockResolvedValueOnce(Response.json(preview))
    .mockResolvedValueOnce(Response.json({ results: [{ index: 0, id: 'new' }, { index: 2, error: 'Bad audio' }] }))
    .mockResolvedValueOnce(Response.json({ results: [{ index: 2, id: 'another' }] }));
  await choose();
  expect(request).toHaveBeenCalledOnce();
  checkRequest(0);
  expect(host.textContent).toContain('<b>Jazz</b>');
  expect(host.querySelector('b')).toBeNull();
  act(() => button('Clear selection').click());
  expect(button('Import (0)').disabled).toBe(true);
  act(() => button('Select all').click());
  act(() => host.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1].click());
  const submit = button('Import (2)');
  await act(async () => {
    submit.click();
    submit.click();
  });
  expect(request).toHaveBeenCalledTimes(2);
  checkRequest(1, [0, 2]);
  expect(imported).toHaveBeenCalledWith(1);
  expect(host.textContent).not.toContain('First');
  expect(host.textContent).toContain('Bad audio');
  await act(async () => button('Retry (1)').click());
  checkRequest(2, [2]);
  expect(imported.mock.calls).toEqual([[1], [1]]);
  expect(host.textContent).toContain('Imported: 2');
  expect(host.textContent).not.toContain('Bad audio');
  act(() => button('Select all').click());
  expect(host.querySelectorAll('input:checked')).toHaveLength(1);
  expect(host.textContent).toContain('Second');
});

it('keeps untitled songs selectable alongside named songs', async () => {
  request.mockResolvedValueOnce(Response.json({ sha256, items: [{ ...items[0], title: '' }, items[1]] }))
    .mockResolvedValueOnce(Response.json({ results: [{ index: 0, id: 'first' }, { index: 1, id: 'second' }] }));
  await choose();
  expect(host.textContent).toContain('Untitled');
  expect(host.textContent).toContain('Second');
  await act(async () => button('Import (2)').click());
  checkRequest(1, [0, 1]);
  expect(imported).toHaveBeenCalledWith(2);
});

it.each(['new-copy', items[0].song_id])('rejects a retry reusing a copy or source ID: %s', async id => {
  request.mockResolvedValueOnce(Response.json({ sha256, items: items.slice(0, 2) }))
    .mockResolvedValueOnce(Response.json({ results: [{ index: 0, id: 'new-copy' }, { index: 1, error: 'Failed' }] }))
    .mockResolvedValueOnce(Response.json({ results: [{ index: 1, id }] }));
  await choose();
  await act(async () => button('Import (2)').click());
  await act(async () => button('Retry (1)').click());
  checkRequest(2, [1]);
  expect(imported.mock.calls).toEqual([[1]]);
  expect(host.querySelector('[role=alert]')?.textContent).toContain('unknown');
  expect(button('Retry (1)').disabled).toBe(true);
});

it('rejects empty and oversized files before upload', async () => {
  const large = new File(['x'], 'large.zip');
  Object.defineProperty(large, 'size', { value: 1024 ** 3 + 1 });
  for (const invalid of [new File([], 'empty.zip'), large]) {
    await choose(invalid);
    expect(host.querySelector('[role=alert]')?.textContent).toContain('1 GiB');
  }
  expect(request).not.toHaveBeenCalled();
});

it('rejects bad previews and reports empty archives', async () => {
  for (const data of [{ sha256: 'bad', items }, { sha256, items: [items[1]] }, { error: 'legacy' }]) {
    request.mockResolvedValueOnce(Response.json(data, { status: 'error' in data ? 400 : 200 }));
    await choose();
    expect(host.querySelector('[role=alert]')?.textContent).toContain('Older ZIP');
    expect(host.querySelector('input[type=checkbox]')).toBeNull();
  }
  request.mockResolvedValueOnce(Response.json({ sha256, items: [] }));
  await choose();
  expect(host.textContent).toContain('No songs');
});

it('ignores a cancelled late preview even after another file is selected', async () => {
  let finish!: (response: Response) => void;
  request.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(Response.json(preview))
    .mockResolvedValueOnce(Response.json({ error: 'Archive changed' }, { status: 409 }));
  await choose(new File(['old'], 'old.zip'));
  expect(host.textContent).toContain('Reading ZIP');
  act(() => button('Cancel').click());
  await choose();
  await act(async () => finish(Response.json({ sha256, items: [] })));
  await act(async () => button('Import (3)').click());
  checkRequest(2, [0, 1, 2]);
  expect(host.textContent).toContain('Archive changed');
  expect(imported).not.toHaveBeenCalled();
  act(() => button('Cancel').click());
  expect(host.textContent).not.toContain('First');
});

it('locks an uncertain outcome without counting or repeating successes', async () => {
  request.mockResolvedValueOnce(Response.json(preview))
    .mockResolvedValueOnce(Response.json({ results: [0, 0, 2].map((index, position) => ({ index, id: `copy-${position}` })) }));
  await choose();
  await act(async () => button('Import (3)').click());
  expect(host.querySelector('[role=alert]')?.textContent).toContain('unknown');
  expect(button('Import (3)').disabled).toBe(true);
  expect(imported).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledTimes(2);
});

it('keeps the original library audio picker independent of ZIP import', async () => {
  sessionStorage.setItem('studio.library.tab', 'import');
  const noop = () => undefined;
  await act(async () => root.render(<AuthProvider>
    <LibraryView allSongs={[]} likedSongs={[]} playlists={[]} onReorderAlbums={async () => undefined}
      onCreateAlbum={noop} onCreatePlaylist={noop} onPlaySong={noop} onPlayPlaylist={noop}
      currentSong={null} isPlaying={false} onSelectPlaylist={noop} onError={noop} onToast={noop}
      likedSongIds={new Set()} onToggleLike={noop} onAddToPlaylist={noop} onDeleteMany={noop}
      onMidiMany={noop} selectedSong={null} onSelect={noop} onShowDetails={noop} detailsSongId={null}
      onImported={imported} />
  </AuthProvider>));
  expect(button('Choose ZIP').disabled).toBe(false);
  expect(button('chooseFiles').disabled).toBe(false);
  request.mockResolvedValueOnce(Response.json({ id: 'audio' }));
  await choose(new File(['sample'], 'sound.wav'), 'input[multiple][accept]');
  expect(request).toHaveBeenCalledWith('/v1/library/import', { method: 'POST', body: expect.any(FormData) });
  expect(imported).toHaveBeenCalledWith(1);
});
