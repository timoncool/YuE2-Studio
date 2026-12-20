import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mapNativeLibrarySong, type TrashedSong } from '../services/nativeLibrary';
import { libraryChanged } from '../services/studioQueries';
import { trashEraseStrings } from '../i18n/trashErase';

const listTrash = vi.hoisted(() => vi.fn(async () => ({ songs: [] as TrashedSong[], days: 30 })));

const locale = vi.hoisted(() => ({ language: 'en' }));
vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key, language: locale.language }) }));
vi.mock('../services/nativeLibrary', async importOriginal => ({
  ...await importOriginal<typeof import('../services/nativeLibrary')>(),
  listTrash,
}));
vi.mock('./Toast', () => ({ Toast: ({ detail }: { detail: string }) => <span role="alert">{detail}</span> }));
vi.mock('../services/studioQueries', () => ({ libraryChanged: vi.fn() }));

const { LibraryTrash } = await import('./LibraryTrash');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  listTrash.mockReset();
  locale.language = 'en';
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('LibraryTrash', () => {
  const first = {
    song: mapNativeLibrarySong({ id: 'a/1', title: 'Song $&', caption: '', lyrics: '', engine_id: 'test', created_at: '1' }),
    trashedAt: new Date(42000), goneAt: new Date(90000), with: 0,
  };
  const second = { ...first, song: { ...first.song, id: 'b', title: 'Other' } };
  const refusal = "the system's recycle bin did not take these files, so the song stays in the studio's bin: locked";
  const refused = () => Response.json({ error: refusal }, { status: 409 });
  const erase = trashEraseStrings.en;

  async function mount(songs = [first, second]) {
    const request = vi.fn();
    const notify = vi.fn();
    vi.stubGlobal('fetch', request);
    listTrash.mockResolvedValue({ songs, days: 30 });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<LibraryTrash onToast={notify} />));
    return { request, notify };
  }

  function buttons(label: string) {
    return Array.from(host.querySelectorAll('button')).filter(button => button.textContent?.trim() === label);
  }

  async function click(label: string, index = 0) {
    await act(async () => buttons(label)[index].click());
  }

  async function ordinaryDelete() {
    await click('trashDeleteForGood');
    await click('trashDeleteForGood', 2);
  }

  it('offers a separate confirmation on the refused row only, cancels safely and sends once', async () => {
    const { request, notify } = await mount();
    expect(buttons(erase.action)).toHaveLength(0);
    request.mockResolvedValueOnce(refused());
    listTrash.mockResolvedValueOnce({ songs: [second, { ...first }], days: 30 });
    await ordinaryDelete();
    expect(host.querySelector('h3')).toBeNull();
    expect(host.querySelector('[role=alert]')?.textContent).toBe(refusal);
    expect(buttons('trashDeleteForGood')).toHaveLength(2);
    expect(buttons(erase.action)).toHaveLength(1);
    expect(buttons(erase.action)[0].closest('li')?.textContent).toContain(first.song.title);
    await click(erase.action);
    expect(host.querySelector('[role=alert]')).toBeNull();
    expect(host.querySelector('h3 + p')?.textContent).toContain(first.song.title);
    await click('cancel');
    expect(buttons(erase.confirm)).toHaveLength(0);
    await click(erase.action);
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(buttons(erase.confirm)).toHaveLength(0);
    await click(erase.action);
    act(() => host.querySelector<HTMLElement>('.fixed')!.click());
    expect(buttons(erase.confirm)).toHaveLength(0);
    expect(request.mock.calls).toEqual([['/v1/library/trash/a%2F1', { method: 'DELETE' }]]);
    expect(notify).not.toHaveBeenCalled();
    await click(erase.action);
    request.mockResolvedValueOnce(Response.json({ deleted: true }));
    listTrash.mockResolvedValueOnce({ songs: [second], days: 30 });
    const confirm = buttons(erase.confirm)[0];
    await act(async () => { confirm.click(); confirm.click(); });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenLastCalledWith('/v1/library/trash/a%2F1/erase', expect.objectContaining({ method: 'POST' }));
    expect(notify).toHaveBeenCalledWith('trashDeletedForGood', 'success');
    expect(libraryChanged).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain(first.song.title);
    expect(host.textContent).toContain(second.song.title);
  });

  it.each([
    ['missing', [second]],
    ['replaced', [{ ...first, trashedAt: new Date(43000) }, second]],
    ['now grouped', [{ ...first, with: 1 }, second]],
    ['originally grouped', [first, second]],
  ] as const)('does not offer direct deletion when %s', async (reason, songs) => {
    const { request } = await mount([{ ...first, with: reason === 'originally grouped' ? 1 : 0 }, second]);
    request.mockResolvedValueOnce(refused());
    listTrash.mockResolvedValueOnce({ songs: [...songs], days: 30 });
    await ordinaryDelete();
    expect(buttons(erase.action)).toHaveLength(0);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('keeps long titles and both controls inside a height-limited scrollable dialog', async () => {
    const title = 'x'.repeat(2000);
    const { request } = await mount([{ ...first, song: { ...first.song, title } }, second]);
    request.mockResolvedValueOnce(refused());
    await ordinaryDelete();
    const info = buttons(erase.action)[0].closest('li')!.querySelector('p')!.parentElement!;
    expect(info.textContent).toContain(title);
    expect(info.classList.contains('flex-[1_1_14rem]')).toBe(true);
    expect(info.classList.contains('[overflow-wrap:anywhere]')).toBe(true);
    await click(erase.action);
    const panel = host.querySelector<HTMLElement>('.fixed > div')!;
    const wrapper = panel.parentElement!.parentElement!;
    expect(wrapper.classList.contains('[&>div>div]:max-h-[90dvh]')).toBe(true);
    expect(wrapper.classList.contains('[&>div>div]:overflow-y-auto')).toBe(true);
    expect(panel.textContent).toContain(title);
    expect(panel.contains(buttons('cancel')[0])).toBe(true);
    expect(panel.contains(buttons(erase.confirm)[0])).toBe(true);
  });

  it.each([
    [{ deleted: false }, trashEraseStrings.ru.unconfirmed],
    [{ deleted: false, error: 'File still locked' }, 'File still locked'],
  ] as const)('localizes only client-generated failure details for %j', async (body, expected) => {
    locale.language = 'ru';
    const { request, notify } = await mount();
    request.mockResolvedValueOnce(refused()).mockResolvedValueOnce(Response.json(body));
    await ordinaryDelete();
    await click(trashEraseStrings.ru.action);
    await click(trashEraseStrings.ru.confirm);
    expect(host.querySelector('[role=alert]')?.textContent).toBe(expected);
    expect(host.textContent).toContain(first.song.title);
    expect(notify).not.toHaveBeenCalled();
  });

  it('does not carry a refusal across a failed refresh and retry', async () => {
    const { request } = await mount();
    request.mockResolvedValueOnce(refused());
    listTrash.mockRejectedValueOnce(new Error('read failed'));
    await ordinaryDelete();
    expect(buttons(erase.action)).toHaveLength(0);
    await click('Retry');
    expect(buttons(erase.action)).toHaveLength(0);
  });

  it('clears the offer on restore and never offers it for emptying the bin', async () => {
    const { request } = await mount();
    request.mockResolvedValueOnce(refused()).mockResolvedValueOnce(Response.json({ restored: true })).mockResolvedValueOnce(refused());
    await ordinaryDelete();
    expect(buttons(erase.action)).toHaveLength(1);
    listTrash.mockResolvedValue({ songs: [second], days: 30 });
    await click('trashRestore');
    expect(request).toHaveBeenLastCalledWith('/v1/library/trash/a%2F1/restore', { method: 'POST' });
    expect(buttons(erase.action)).toHaveLength(0);
    await click('trashEmpty');
    await click('trashEmpty', 1);
    expect(request).toHaveBeenLastCalledWith('/v1/library/trash', { method: 'DELETE' });
    expect(buttons(erase.action)).toHaveLength(0);
  });

  it('keeps the song after failed erase and requires a fresh refusal before another offer', async () => {
    const { request, notify } = await mount();
    request.mockResolvedValueOnce(refused()).mockResolvedValueOnce(refused())
      .mockResolvedValueOnce(Response.json({ error: 'other' }, { status: 409 }))
      .mockRejectedValueOnce(new TypeError(refusal))
      .mockResolvedValueOnce(refused()).mockResolvedValueOnce(Response.json({ deleted: true }));
    await ordinaryDelete();
    await click(erase.action);
    await click(erase.confirm);
    expect(host.textContent).toContain(first.song.title);
    expect(host.querySelector('[role=alert]')?.textContent).toBe(refusal);
    expect(buttons(erase.action)).toHaveLength(0);
    await ordinaryDelete();
    expect(buttons(erase.action)).toHaveLength(0);
    await ordinaryDelete();
    expect(buttons(erase.action)).toHaveLength(0);
    await ordinaryDelete();
    expect(buttons(erase.action)).toHaveLength(1);
    expect(notify).not.toHaveBeenCalled();
    await ordinaryDelete();
    expect(request).toHaveBeenCalledTimes(6);
    expect(request).toHaveBeenLastCalledWith('/v1/library/trash/a%2F1', { method: 'DELETE' });
    expect(buttons(erase.action)).toHaveLength(0);
    expect(notify).toHaveBeenCalledWith('trashDeletedForGood', 'success');
  });

  it('a page drawn again with a new onToast does not ask for the bin again', async () => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    const draw = () => root.render(<LibraryTrash onToast={() => undefined} />);
    await act(async () => draw());
    expect(listTrash).toHaveBeenCalledTimes(1);
    for (let again = 0; again < 5; again++) await act(async () => draw());
    expect(listTrash).toHaveBeenCalledTimes(1);
  });
});
