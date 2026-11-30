import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key === 'restoreInstall' ? 'Download Apollo · {size}' : key, language: 'en' }),
}));
vi.mock('./AudioWaveform', () => ({ AudioWaveform: () => null }));

const { RestoreTool } = await import('./RestoreTool');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
const calls: { path: string; body: unknown }[] = [];

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  calls.length = 0;
  vi.unstubAllGlobals();
});

const model = { id: 'apollo', label: 'Apollo', bytes: 66_398_592, note: 'Apollo (JusperLee) weights under CC BY-SA 4.0', installed: true };
const ready = { model, runtime_installed: true, ready: true, missing_bytes: 0, error: null, download: null, run: null };

function serve(status: unknown, answers: Record<string, { status: number; body: unknown }> = {}) {
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const answer = path === '/v1/restore' ? { status: 200, body: status } : path === '/v1/tools/devices' ? { status: 200, body: { tools: { restore: { device: 'auto', build: 'CUDA 13', error: null, card: 'CUDA 13' } } } } : answers[path] ?? { status: 200, body: { started: true } };
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  }));
}

async function open(props: Partial<React.ComponentProps<typeof RestoreTool>> = {}) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<RestoreTool songId="s1" songTitle="Song" restoredId={null} chosenIsRestored={false} onDone={() => undefined} {...props} />));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

const button = (label: string) => [...document.querySelectorAll('button')].find(entry => entry.textContent?.includes(label));
const click = async (element: Element | undefined) => {
  expect(element).toBeDefined();
  await act(async () => { (element as HTMLElement).click(); });
};

describe('RestoreTool', () => {
  it('names the size before downloading, and restores nothing until Apollo is here', async () => {
    serve({ ...ready, ready: false, model: { ...model, installed: false }, missing_bytes: 66_398_592 });
    await open();
    expect(button('Download Apollo')?.textContent).toContain('63 MB');
    expect(host.textContent, "the service's English note is not repeated in the window's language").not.toContain(model.note);
    expect(button('restoreStart'), 'the action waits until Apollo is here').toBeUndefined();
    await click(button('Download Apollo'));
    expect(calls.some(call => call.path === '/v1/restore/install')).toBe(true);
  });

  it('restores the chosen track, and asks first when that replaces an earlier restoration', async () => {
    serve(ready);
    await open({ restoredId: 'old' });
    await click(button('restoreAgain'));
    expect(calls.some(call => call.path === '/v1/restore/start'), 'nothing starts before the answer').toBe(false);
    expect(document.body.textContent).toContain('restoreReplaceMessage');
    await click([...document.querySelectorAll('button')].filter(entry => entry.textContent?.includes('restoreReplaceConfirm')).pop());
    expect(calls.find(call => call.path === '/v1/restore/start')?.body).toEqual({ song_id: 's1' });
  });

  it('does not restore a restored track again', async () => {
    serve(ready);
    await open({ chosenIsRestored: true });
    expect(button('restoreStart')!.disabled).toBe(true);
    expect(host.textContent).toContain('restoreOfRestored');
  });

  it('shows the run with its time and a stop, then the result to play and save', async () => {
    serve({ ...ready, run: { song_id: 's1', title: 'Song', stage: 'restoring', started_ms: Date.now(), done: false, error: null, used_gpu: null, library_song: null } });
    await open();
    expect(host.textContent).toContain('restoreRunning');
    await click(button('restoreStop'));
    expect(calls.some(call => call.path === '/v1/restore/cancel')).toBe(true);

    act(() => root.unmount());
    serve({ ...ready, run: { song_id: 's1', title: 'Restored source track', stage: 'done', started_ms: 1, done: true, error: null, used_gpu: true, library_song: 'r1' } });
    await open({ songId: 'another-track', songTitle: 'Another track' });
    expect(button('processBefore')).toBeDefined();
    expect(button('processAfter')).toBeDefined();
    const [original, result] = host.querySelectorAll('audio');
    expect(result.closest('section')?.parentElement?.previousElementSibling?.textContent).toBe('Restored source track');
    expect(original?.getAttribute('src')).toContain('/v1/library/media/s1');
    expect(result?.getAttribute('src')).toContain('/v1/library/media/r1');
    expect(button('Open in library')).toBeDefined();
    expect(button('Save WAV'), 'the result has a labelled save').toBeDefined();
  });

  it('plays a restored file without comparing it or reporting a missing original', async () => {
    serve({ ...ready, run: { song_id: null, title: 'Audio file', stage: 'done', started_ms: 1, done: true, error: null, used_gpu: true, library_song: 'r1' } });
    await open();
    const tracks = host.querySelectorAll('audio');
    expect(tracks).toHaveLength(1);
    expect(tracks[0].getAttribute('src')).toContain('/v1/library/media/r1');
    expect(host.textContent).not.toContain('The original is gone');
  });

  it('says a stopped run stopped, and a failure in words', async () => {
    serve({ ...ready, run: { song_id: 's1', title: 'Song', stage: 'stopped', started_ms: 1, done: true, error: null, used_gpu: null, library_song: null } });
    await open();
    expect(host.textContent).toContain('restoreStopped');
    act(() => root.unmount());
    serve({ ...ready, run: { song_id: 's1', title: 'Song', stage: 'restoring', started_ms: 1, done: true, error: 'Apollo returned no audio', used_gpu: null, library_song: null } });
    await open();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not restore the recording');
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Details')?.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Apollo returned no audio');
  });
});
