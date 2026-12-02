import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { restoreToolStrings } from '../i18n/restoreTool';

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
  vi.useRealTimers();
});

const model = { id: 'apollo', label: 'Apollo', bytes: 66_398_592, note: 'Apollo (JusperLee) weights under CC BY-SA 4.0', installed: true };
const ready = { model, runtime_installed: true, ready: true, missing_bytes: 0, error: null, download: null, run: null };
const missing = { ...ready, ready: false, model: { ...model, installed: false }, missing_bytes: 66_398_592 };
const copy = restoreToolStrings.en;
const devices = { tools: { restore: { device: 'auto', build: 'CUDA 13', error: null, card: 'CUDA 13' } } };

function serve(status: unknown, answers: Record<string, { status: number; body: unknown }> = {}) {
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const answer = path === '/v1/restore' ? { status: 200, body: status } : path === '/v1/tools/devices' ? { status: 200, body: { tools: { restore: { device: 'auto', build: 'CUDA 13', error: null, card: 'CUDA 13' } } } } : answers[path] ?? { status: 200, body: { started: true } };
    return new Response(JSON.stringify(await answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  }));
}

type CardProps = Partial<React.ComponentProps<typeof RestoreTool>>;

async function open(props: CardProps = {}) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  function Card(props: CardProps) {
    const [original, setOriginal] = React.useState<string | null>(null);
    return <RestoreTool songTitle="Song" trackUnavailableReason={null} restoredId={null}
      chosenIsRestored={false} onDone={() => undefined} {...props}
      songId={original ?? props.songId ?? 's1'} chosenStem={original ? null : props.chosenStem ?? null}
      stemSourceId={original ? null : props.stemSourceId ?? null}
      onChooseSong={id => { props.onChooseSong?.(id); setOriginal(id); }} />;
  }
  const render = async (next: CardProps) => act(async () => root.render(<Card {...next} />));
  await render(props);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  return render;
}

const button = (label: string) => [...document.querySelectorAll('button')].find(entry => entry.textContent?.includes(label));
const stemNotice = () => [...host.querySelectorAll('[role="status"]')].find(entry => entry.textContent?.includes(copy.stemText));
const click = async (element: Element | undefined) => {
  expect(element).toBeDefined();
  await act(async () => { (element as HTMLElement).click(); });
};

describe('RestoreTool', () => {
  it('names the size before downloading, and restores nothing until Apollo is here', async () => {
    serve(missing);
    await open();
    expect(button('Download Apollo')?.textContent).toContain('63 MB');
    expect(host.textContent, "the service's English note is not repeated in the window's language").not.toContain(model.note);
    expect(button('restoreStart'), 'the action waits until Apollo is here').toBeUndefined();
    await click(button('Download Apollo'));
    expect(calls.some(call => call.path === '/v1/restore/install')).toBe(true);
  });

  it.each([
    { installed: true, total: '128 MB' },
    { installed: false, total: '191 MB' },
  ])('says on the model card what the header and the button say when the weights are installed=$installed', async ({ installed, total }) => {
    const runtimeBytes = 128 * 1024 * 1024;
    serve({ ...missing, model: { ...model, installed }, runtime_installed: false,
      missing_bytes: runtimeBytes + (installed ? 0 : model.bytes) });
    await open();
    const modelCard = host.querySelector('button[role="radio"]');
    expect(modelCard?.lastElementChild?.textContent).toBe(`Needs a download · ${total}`);
    expect(host.querySelector('header')?.textContent).toContain(`Needs a download · ${total}`);
    expect(button('Download Apollo')?.textContent).toContain(total);
  });

  it('says nothing about the download on the model card while it is going', async () => {
    serve({ ...missing, download: { downloaded_bytes: 1024, total_bytes: missing.missing_bytes, done: false, error: null } });
    await open();
    expect(host.querySelector('button[role="radio"]')?.textContent).toBe(`Apollo${copy.modelHint}`);
  });

  it('shows the refusal of the service by its code instead of crashing on its body, and clears it when the service answers', async () => {
    let refuse = true;
    vi.stubGlobal('fetch', vi.fn(async (path: string) => {
      if (path === '/v1/tools/devices') return Response.json(devices);
      return refuse ? Response.json({ error: 'restore state is locked' }, { status: 500 }) : Response.json(ready);
    }));
    await open();
    const note = () => host.querySelector('[role="alert"]');
    expect(note()?.textContent).toContain('Could not read the state of the tool');
    expect(note()?.textContent).toContain('The service replied with status 500.');
    expect(host.querySelector('button[role="radio"]')?.textContent).toBe(`Apollo${copy.modelHint}`);

    refuse = false;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)); });
    expect(note()).toBeNull();
    expect(host.querySelector('button[role="radio"]')?.lastElementChild?.textContent).toBe('Downloaded');
  });

  it('shows a lost connection as a failure of reading the state', async () => {
    vi.stubGlobal('fetch', vi.fn(async (path: string) => {
      if (path === '/v1/tools/devices') return Response.json(devices);
      throw new TypeError('Failed to fetch');
    }));
    await open();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not read the state of the tool');
  });

  it('warns above the enabled Restore button and focuses it when choosing the original', async () => {
    serve(ready);
    const onChooseSong = vi.fn();
    await open({ chosenStem: 'Instrumental', stemSourceId: 'src', onChooseSong });
    const restore = button('restoreStart')!;
    expect(restore.disabled).toBe(false);
    const warning = stemNotice();
    expect(warning?.querySelector('p')?.textContent).toBe(copy.stemTitle('Instrumental'));
    expect(warning?.textContent).toContain(`${copy.stemText} ${copy.stemAdvice}`);
    expect(warning?.nextElementSibling?.contains(restore)).toBe(true);

    await click(button(copy.chooseSource));
    expect(onChooseSong).toHaveBeenCalledWith('src');
    expect(stemNotice()).toBeUndefined();
    expect(document.activeElement).toBe(restore);
  });

  it.each(['loading', 'installing'])('keeps focus in the action area while %s disables the primary button', async phase => {
    const pending = new Promise(() => {});
    serve(phase === 'loading' ? pending : missing, { '/v1/restore/install': { status: 200, body: pending } });
    await open({ chosenStem: 'Instrumental', stemSourceId: 'src' });
    const primary = button(phase === 'loading' ? 'restoreStart' : 'Download Apollo')!;
    if (phase === 'installing') await click(primary);
    expect(primary.disabled).toBe(true);

    const chooseSource = button(copy.chooseSource)!;
    chooseSource.focus();
    const actionArea = chooseSource.closest('[tabindex="-1"]');
    expect(actionArea?.contains(primary)).toBe(true);
    await click(chooseSource);
    expect(stemNotice()).toBeUndefined();
    expect(document.activeElement).toBe(actionArea);
  });

  it('warns without advice or a choice when the original is not available', async () => {
    serve(ready);
    await open({ chosenStem: 'Instrumental' });
    expect(stemNotice()?.querySelectorAll('p')[1]?.textContent).toBe(copy.stemText);
    expect(button(copy.chooseSource)).toBeUndefined();
  });

  it('warns without naming the stem when its name is not translated', async () => {
    serve(ready);
    await open({ chosenStem: '' });
    expect(stemNotice()?.querySelector('p')?.textContent).toBe(copy.stemTitleNoName);
  });

  it('explains what restoration does without warning about an ordinary track', async () => {
    serve(ready);
    await open();
    expect(host.textContent).toContain(copy.description);
    expect(host.textContent).toContain(copy.modelHint);
    expect(stemNotice()).toBeUndefined();
  });

  it('waits for track metadata, then warns in the live region that was already mounted', async () => {
    serve(ready);
    const render = await open({ songId: 'ordinary' });
    const region = host.querySelector('[role="status"]');
    expect(region?.textContent).toBe('');

    await render({ songId: 'stem', trackUnavailableReason: 'loadingSong' });
    const restore = button('restoreStart')!;
    expect(restore.disabled).toBe(true);
    expect(host.textContent).toContain('loadingSong');
    expect(region?.textContent).toBe('');
    await click(restore);
    expect(calls.some(call => call.path === '/v1/restore/start')).toBe(false);

    await render({ songId: 'stem', chosenStem: 'Instrumental' });
    expect(stemNotice()).toBe(region);
    expect(region?.textContent).toContain(copy.stemTitle('Instrumental'));
    expect(restore.disabled).toBe(false);
  });

  it('warns above Download Apollo and focuses it when choosing the original', async () => {
    serve(missing);
    await open({ chosenStem: 'Instrumental', stemSourceId: 'src' });
    const download = button('Download Apollo');
    expect(download).toBeDefined();
    expect(stemNotice()?.nextElementSibling).toBe(download?.parentElement);
    await click(button(copy.chooseSource));
    expect(document.activeElement).toBe(download);
  });

  it('warns above download progress and focuses the progress rather than Cancel', async () => {
    serve({ ...missing, download: { downloaded_bytes: 1024, total_bytes: missing.missing_bytes, done: false, error: null } });
    await open({ chosenStem: 'Instrumental', stemSourceId: 'src' });
    const cancel = button('cancelDownload');
    expect(cancel).toBeDefined();
    expect(stemNotice()?.nextElementSibling).toBe(cancel?.parentElement);
    const progress = cancel?.previousElementSibling;
    expect(progress?.getAttribute('tabindex')).toBe('-1');
    await click(button(copy.chooseSource));
    expect(document.activeElement).toBe(progress);
  });

  it.each([true, false])('hands off download progress focus only if it still has focus: %s', async keepProgressFocus => {
    serve({ ...missing, download: { downloaded_bytes: 1024, total_bytes: missing.missing_bytes, done: false, error: null } });
    await open({ chosenStem: 'Instrumental', stemSourceId: 'src' });
    await click(button(copy.chooseSource));
    expect(document.activeElement).toBe(button('cancelDownload')?.previousElementSibling);

    const modelCard = host.querySelector<HTMLButtonElement>('button[role="radio"]')!;
    if (!keepProgressFocus) modelCard.focus();
    serve(ready);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)); });
    const restore = button('restoreStart')!;
    expect(restore.disabled).toBe(false);
    expect(document.activeElement).toBe(keepProgressFocus ? restore : modelCard);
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

  it.each([true, false])('discards replacement confirmation after changing tracks via the source action: %s', async useSourceAction => {
    serve(ready);
    const stem = { songId: 'stem', chosenStem: 'Instrumental', stemSourceId: 'src', restoredId: 'old-stem-result' };
    const render = await open(stem);
    await click(button('restoreAgain'));
    expect(button('restoreReplaceConfirm')).toBeDefined();

    if (useSourceAction) await click(button(copy.chooseSource));
    else await render({ songId: 'src', restoredId: 'old-original-result' });
    expect(button('restoreReplaceConfirm')).toBeUndefined();
    expect(calls.some(call => call.path === '/v1/restore/start')).toBe(false);

    if (!useSourceAction) {
      await render(stem);
      expect(button('restoreReplaceConfirm')).toBeUndefined();
    }
  });

  it('does not restore a restored track again', async () => {
    serve(ready);
    await open({ chosenIsRestored: true });
    expect(button('restoreStart')!.disabled).toBe(true);
    expect(host.textContent).toContain('restoreOfRestored');
  });

  it('shows the run with its time and a stop, then the result to play and save', async () => {
    serve({ ...ready, run: { song_id: 's1', title: 'Song', stage: 'restoring', started_ms: Date.now(), done: false, error: null, used_gpu: null, library_song: null } });
    await open({ chosenStem: 'Instrumental', stemSourceId: 'src' });
    expect(host.textContent).toContain('restoreRunning');
    expect(stemNotice()).toBeUndefined();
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
