import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { AbletonProject } from './AbletonProject';
import { saveFile } from '../services/saveFile';

vi.mock('../services/saveFile', () => ({ saveFile: vi.fn() }));

vi.mock('../context/I18nContext', async () => {
  const { exportStrings } = await import('../i18n/exportDialog');
  const strings: Record<string, string> = exportStrings.en;
  return { useI18n: () => ({ t: (key: string) => strings[key] ?? key }) };
});

const tracks = ['Master', 'Vocals', 'Instrumental', 'Bass', 'Drums', 'Keys', 'Strings', 'Guitar'];
const files = ['a.mid', 'b.mid', 'c.mid', 'd.mid', 'e.mid', 'f.mid'];

function project(id: string, fileName: string) {
  return Response.json({
    id,
    file_name: fileName,
    stems: 7,
    midi_parts: 0,
    tempo_from_score: false,
    score_midi_omitted: true,
    bpm: 120,
    meter: '4/4',
    tracks,
    left_off: files.map(file => 'MIDI/' + file),
  });
}

it('keeps the finished project available with a warning for omitted score MIDI', async () => {
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'POST'
    ? project('ready', 'Project.zip')
    : new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<AbletonProject songId="song" />));
    await act(async () => host.querySelector('button')?.click());
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ song_id: 'song' });
    expect(host.querySelector('[role="status"]')?.textContent).toContain('could not be included as MIDI');
    expect(host.textContent).toContain('Live’s default tempo');
    expect(host.textContent).toContain(tracks.join(' · '));
    expect(host.textContent).toContain(files.join(', '));
    expect([...host.querySelectorAll('button')].some(button => button.textContent === 'Save…')).toBe(true);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

function pendingExports() {
  const requests: { resolve: (response: Response) => void; reject: (error: Error) => void }[] = [];
  const deleted: string[] = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    if (init.method === 'DELETE') {
      deleted.push(new URL(url, 'http://localhost').pathname);
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (init.method !== 'POST') throw new Error('Unexpected request');
    return new Promise<Response>((resolve, reject) => requests.push({ resolve, reject }));
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const show = (songId: string) => act(async () => root.render(<AbletonProject songId={songId} />));
  const make = () => act(async () => host.querySelector('button')!.click());
  return { requests, deleted, host, root, show, make };
}

it.each(['before', 'after'])('discards an earlier A response %s the new A finishes across A → B → A', async order => {
  const { requests, deleted, host, root, show, make } = pendingExports();
  const oldPath = '/v1/exports/live/old%2Fzip';
  const currentPath = '/v1/exports/live/new%2Fzip%20%23';
  const finishOld = () => act(async () => requests[0].resolve(project('old/zip', 'Old.zip')));
  vi.mocked(saveFile).mockClear();
  try {
    await show('A');
    await make();
    await show('B');
    expect(host.querySelector('button')!.disabled).toBe(false);
    await make();
    await show('A');
    await make();
    await act(async () => requests[1].reject(new Error('B failed')));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('button')!.disabled).toBe(true);
    if (order === 'before') {
      await finishOld();
      expect(deleted).toEqual([oldPath]);
      expect(host.querySelector('button')!.disabled).toBe(true);
      expect(host.textContent).not.toContain('Save…');
    }
    await act(async () => requests[2].resolve(project('new/zip #', 'Current.zip')));
    if (order === 'after') await finishOld();
    expect(deleted).toEqual([oldPath]);
    expect(host.textContent).toContain('Current.zip');
    expect(host.textContent).not.toContain('Old.zip');
    const save = [...host.querySelectorAll('button')].find(button => button.textContent === 'Save…');
    await act(async () => save!.click());
    expect(saveFile).toHaveBeenCalledExactlyOnceWith('Current.zip', { url: currentPath + '/file' });
    await show('B');
    expect(host.textContent).not.toContain('Current.zip');
    expect(host.textContent).not.toContain('Save…');
    expect(deleted).toEqual([oldPath, currentPath]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
  expect(deleted).toEqual([oldPath, currentPath]);
});

it('releases a project that finishes after closing', async () => {
  const { requests, deleted, root, show, make } = pendingExports();
  try {
    await show('A');
    await make();
    await act(async () => root.unmount());
    expect(deleted).toEqual([]);
    await act(async () => requests[0].resolve(project('late', 'Late.zip')));
    expect(deleted).toEqual(['/v1/exports/live/late']);
  } finally {
    vi.unstubAllGlobals();
  }
});
