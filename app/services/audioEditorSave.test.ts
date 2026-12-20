import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const script = readFileSync(new NodeURL('../public/editor/studio-save.js', import.meta.url), 'utf8');
const library = location.origin + '/v1/library/';
const media = library + 'media/take-1';
const request = vi.fn<typeof fetch>();

function mount(
  audioUrl: string,
  channels = [[1]],
  language = 'lang=ru',
  options: { withDrafts?: boolean; initialFailure?: 'ShowError' | 'RequestCancelModal' } = {},
) {
  history.replaceState(null, '', '/editor/index.html?audioUrl=' + encodeURIComponent(audioUrl) + '&' + language);
  const buffer = {
    sampleRate: 48000,
    length: channels[0].length,
    numberOfChannels: channels.length,
    getChannelData: (index: number) => Float32Array.from(channels[index]),
  };
  const backend = { buffer, _add: 0 };
  const loadDB = vi.fn(function (this: { wavesurfer: { backend: typeof backend } }, draft: typeof buffer, result: object) {
    this.wavesurfer.backend.buffer = draft;
    this.wavesurfer.backend._add = 0;
    return result;
  });
  const engine = { is_ready: !options.initialFailure, wavesurfer: { backend }, LoadDB: options.withDrafts ? loadDB : undefined };
  const events = new Map<string, Set<() => void>>();
  function listenFor(name: string, handler: () => void) {
    if (!events.has(name)) events.set(name, new Set());
    events.get(name)!.add(handler);
  }
  function fire(name: string) {
    events.get(name)?.forEach(handler => handler());
    if (name === 'DidLoadFile' || name === 'RequestCancelModal') events.delete('RequestCancelModal');
  }
  vi.stubGlobal('PKAudioEditor', { engine, listenFor });
  vi.stubGlobal('fetch', request);
  document.body.innerHTML = `<div class="pk_ftr">
    <div class="pk_zoombtn"></div>
    <div class="pk_wavescroll"></div>
    <div><div class="pk_volpar"></div><div class="pk_volpar"></div><div class="pk_markers"></div></div>
  </div>`;
  new Function(script)();
  fire(options.initialFailure || 'DidLoadFile');
  const button = document.querySelector<HTMLButtonElement>('[data-studio-save]')!;
  const status = document.querySelector('[role=status]')!;
  return { button, status, engine, fire, loadDB };
}

function readWav(audio: File): Promise<DataView> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new DataView(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(audio);
  });
}

function importedForm(index: number) {
  const [url, options] = request.mock.calls[index];
  expect(url).toBe(library + 'import');
  expect(options).toMatchObject({ method: 'POST', redirect: 'error' });
  expect(options!.body).toBeInstanceOf(FormData);
  return options!.body as FormData;
}

afterEach(() => {
  document.body.replaceChildren();
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
  request.mockReset();
});

describe('AudioMass library import', () => {
  it('keeps the pan strip intact and reserves a separate space next to the meters', () => {
    const { button } = mount(media, [[1]], 'studio_lang=de');
    const strip = document.querySelector<HTMLElement>('.pk_wavescroll')!;
    const row = button.parentElement!;
    expect(strip.previousElementSibling).toBe(document.querySelector('.pk_zoombtn'));
    expect(strip.nextElementSibling).toBe(row);
    expect(strip.style.cssText).toBe('');
    expect(row.style.display).toBe('flex');
    expect(row.style.clear).toBe('both');
    expect(button.previousElementSibling!.querySelectorAll('.pk_volpar')).toHaveLength(2);
    expect(button.style.getPropertyValue('float')).toBe('');
    expect(button.style.position).toBe('');
    expect(button.style.maxWidth).toBe('38%');
    expect(button.title).toBe('In Bibliothek speichern');
    button.focus();
    expect(document.activeElement).toBe(button);
  });

  it.each([false, true])('leaves native Space activation to Save (shift: %s)', async (shiftKey) => {
    const { button } = mount('clip.wav');
    const globalKey = vi.fn((event: KeyboardEvent) => {
      if (event.key === ' ' && event.type !== 'keyup') event.preventDefault();
    });
    const types = ['keydown', 'keypress', 'keyup'] as const;
    for (const type of types) document.addEventListener(type, globalKey);
    try {
      button.focus();
      for (const type of types) {
        const event = new KeyboardEvent(type, { key: ' ', code: 'Space', shiftKey, bubbles: true, cancelable: true });
        button.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
      }
      expect(globalKey).toHaveBeenCalledTimes(1);
      expect(globalKey.mock.calls[0][0].type).toBe('keyup');
      expect(request).not.toHaveBeenCalled();

      // Synthetic keyboard events do not generate the browser's activation click.
      request.mockResolvedValueOnce(Response.json({ title: 'Копия' }, { status: 201 }));
      button.click();
      await vi.waitFor(() => expect(button.disabled).toBe(false));
      expect(request).toHaveBeenCalledTimes(1);
      importedForm(0);
    } finally {
      for (const type of types) document.removeEventListener(type, globalKey);
    }
  });

  it('leaves Enter, unrelated shortcuts and Space on other controls alone', () => {
    const { button } = mount(media);
    const input = document.createElement('input');
    document.body.append(input);
    const globalKey = vi.fn();
    document.addEventListener('keydown', globalKey);
    document.addEventListener('keypress', globalKey);
    try {
      for (const [target, key] of [[button, 'Enter'], [button, 'z'], [input, ' ']] as const) {
        target.focus();
        for (const type of ['keydown', 'keypress']) {
          const event = new KeyboardEvent(type, { key, bubbles: true, cancelable: true });
          target.dispatchEvent(event);
          expect(globalKey).toHaveBeenLastCalledWith(event);
          expect(event.defaultPrevented).toBe(false);
        }
      }
      expect(globalKey).toHaveBeenCalledTimes(6);
      expect(request).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', globalKey);
      document.removeEventListener('keypress', globalKey);
    }
  });

  it.each(['ShowError', 'RequestCancelModal'] as const)('forgets the first source after %s before a sample loads without unloading', async (initialFailure) => {
    const { button, engine, fire } = mount(library + 'songs/deleted/stems/vocal', [[1]], 'lang=ru', {
      initialFailure,
    });
    engine.is_ready = true;
    fire('DidLoadFile');
    request.mockResolvedValueOnce(Response.json({ title: 'Копия' }, { status: 201 }));
    button.click();
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(request).toHaveBeenCalledTimes(1);
    expect(importedForm(0).get('title')).toBe('Audio · изменено');
  });

  it.each(['ShowError', 'RequestCancelModal'])('keeps a loaded stem after an unrelated %s', async (event) => {
    const { button, fire } = mount(library + 'songs/id/stems/vocal');
    fire(event);
    request.mockResolvedValueOnce(Response.json({ title: 'Демо' }))
      .mockResolvedValueOnce(Response.json({ title: 'Копия' }, { status: 201 }));
    button.click();
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(request.mock.calls[0][0]).toBe(library + 'songs/id');
    expect(importedForm(1).get('title')).toBe('Демо · vocal · изменено');
  });

  it.each(['RequestCancelModal', 'ShowError'])('keeps the restored stem after %s until a replacement succeeds', async (failure) => {
    const { button, engine, fire } = mount(library + 'songs/id/stems/vocal');
    const backend = engine.wavesurfer.backend;
    fire('WillDownloadFile');
    engine.is_ready = false;
    fire('DidUnloadFile');
    fire(failure);
    engine.is_ready = true;
    request.mockResolvedValueOnce(Response.json({ title: 'Демо' }))
      .mockResolvedValueOnce(Response.json({ title: 'Копия' }, { status: 201 }));
    button.click();
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(request.mock.calls[0][0]).toBe(library + 'songs/id');
    expect(importedForm(1).get('title')).toBe('Демо · vocal · изменено');

    for (const outcome of ['DidLoadFile', 'RequestCancelModal', 'DidLoadFile']) {
      fire('WillDownloadFile');
      engine.is_ready = false;
      fire('DidUnloadFile');
      if (outcome === 'DidLoadFile') backend.buffer = { ...backend.buffer };
      engine.is_ready = true;
      fire(outcome);
      request.mockClear();
      request.mockResolvedValueOnce(Response.json({ title: 'Новая' }, { status: 201 }));
      button.click();
      await vi.waitFor(() => expect(button.disabled).toBe(false));
      expect(request).toHaveBeenCalledTimes(1);
      expect(importedForm(0).get('title')).toBe('Audio · изменено');
    }
  });

  it('does not carry a cancelled append into a new URL without DidUnloadFile', async () => {
    const { button, engine, fire } = mount(library + 'songs/deleted/stems/vocal');
    const backend = engine.wavesurfer.backend;
    backend._add = 1;
    fire('WillDownloadFile');
    engine.is_ready = false;
    fire('DidUnloadFile');
    fire('RequestCancelModal');
    engine.is_ready = true;
    fire('DidDownloadFile');

    fire('WillDownloadFile');
    engine.is_ready = false;
    backend.buffer = { ...backend.buffer };
    backend._add = 0;
    engine.is_ready = true;
    fire('DidDownloadFile');
    fire('DidLoadFile');
    request.mockResolvedValueOnce(Response.json({ title: 'Копия' }, { status: 201 }));
    button.click();
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(request).toHaveBeenCalledTimes(1);
    expect(importedForm(0).get('title')).toBe('Audio · изменено');
  });

  it.each(['Open New', 'Load URL'])('drops the original stem metadata after %s', async (action) => {
    const { button, fire, engine } = mount(library + 'songs/deleted/stems/vocal');
    if (action === 'Open New') fire('DidUnloadFile');
    engine.wavesurfer.backend.buffer = {
      ...engine.wavesurfer.backend.buffer, getChannelData: () => Float32Array.of(-1),
    };
    fire('DidLoadFile');
    request.mockResolvedValueOnce(Response.json({ title: 'Копия' }, { status: 201 }));
    button.click();
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(request).toHaveBeenCalledTimes(1);
    const form = importedForm(0);
    expect(form.get('title')).toBe('Audio · изменено');
    const wav = await readWav(form.get('audio') as File);
    expect(wav.getUint8(46)).toBe(128);
  });

  it('does not install LoadDB on an engine without draft support', () => {
    expect(mount(media).engine.LoadDB).toBeUndefined();
  });

  it('saves a replacement draft without looking up the deleted original stem', async () => {
    const { button, engine, loadDB } = mount(library + 'songs/deleted/stems/vocal', [[1]], 'lang=ru', { withDrafts: true });
    const draft = { ...engine.wavesurfer.backend.buffer, getChannelData: () => Float32Array.of(-1) };
    const result = {};
    expect(engine.LoadDB!(draft, result)).toBe(result);
    expect(loadDB.mock.contexts[0]).toBe(engine);
    expect(loadDB).toHaveBeenCalledWith(draft, result);
    request.mockResolvedValueOnce(Response.json({ title: 'Копия' }, { status: 201 }));
    button.click();
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(request).toHaveBeenCalledTimes(1);
    const form = importedForm(0);
    expect(form.get('title')).toBe('Audio · изменено');
    const wav = await readWav(form.get('audio') as File);
    expect(wav.getUint8(46)).toBe(128);
  });

  it.each(['append', 'error'])('preserves stem metadata on draft %s', async (action) => {
    const { button, engine, loadDB } = mount(library + 'songs/id/stems/vocal', [[1]], 'lang=ru', { withDrafts: true });
    const backend = engine.wavesurfer.backend;
    if (action === 'append') {
      backend._add = 1;
      engine.LoadDB!({ ...backend.buffer }, {});
      expect(backend._add).toBe(0);
    } else {
      const failure = new Error('Invalid draft');
      loadDB.mockImplementationOnce(() => { throw failure; });
      expect(() => engine.LoadDB!(backend.buffer, {})).toThrow(failure);
    }
    request.mockResolvedValueOnce(Response.json({ title: 'Демо' }))
      .mockResolvedValueOnce(Response.json({ title: 'Копия' }, { status: 201 }));
    button.click();
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(request.mock.calls[0][0]).toBe(library + 'songs/id');
    expect(importedForm(1).get('title')).toBe('Демо · vocal · изменено');
  });

  it('retains the original title when appending instead of replacing', async () => {
    const { button, fire, engine } = mount(media);
    engine.wavesurfer.backend._add = 1;
    fire('WillDownloadFile');
    engine.is_ready = false;
    fire('DidUnloadFile');
    engine.wavesurfer.backend._add = 0;
    engine.is_ready = true;
    fire('DidDownloadFile');
    fire('DidLoadFile');
    request.mockResolvedValueOnce(Response.json({ title: 'Демо' }))
      .mockResolvedValueOnce(Response.json({ title: 'Копия' }, { status: 201 }));
    button.click();
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(importedForm(1).get('title')).toBe('Демо · изменено');
  });

  it('imports the edited stereo buffer once, with the local stem name and studio language', async () => {
    const source = library + 'songs/take%201/stems/lead%20vocal?download=1';
    const { button, status } = mount(source, [[-1, NaN], [1, -0.5]], 'lang=ru&studio_lang=de');
    expect(button.textContent).toBe('In Bibliothek speichern');
    request.mockResolvedValueOnce(Response.json({ title: 'Take' }))
      .mockResolvedValueOnce(Response.json({ title: 'Kopie' }, { status: 201 }));
    button.click();
    expect(button.disabled).toBe(true);
    button.dispatchEvent(new MouseEvent('click'));
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenNthCalledWith(1, library + 'songs/take%201', {
      cache: 'no-store', redirect: 'error',
    });
    const form = importedForm(1);
    expect(form.get('title')).toBe('Take · lead vocal · bearbeitet');
    const audio = form.get('audio') as File;
    expect(audio.name).toBe('Take · lead vocal · bearbeitet.wav');
    expect(audio.type).toBe('audio/wav');
    const wav = await readWav(audio);
    expect(wav.getUint32(0)).toBe(0x52494646);
    expect(wav.getUint32(4, true)).toBe(48);
    expect(wav.getUint32(8)).toBe(0x57415645);
    expect(wav.getUint16(20, true)).toBe(1);
    expect(wav.getUint16(22, true)).toBe(2);
    expect(wav.getUint32(24, true)).toBe(48000);
    expect(wav.getUint32(28, true)).toBe(288000);
    expect(wav.getUint16(32, true)).toBe(6);
    expect(wav.getUint16(34, true)).toBe(24);
    expect(wav.getUint32(40, true)).toBe(12);
    expect([...new Uint8Array(wav.buffer, 44)]).toEqual([
      0, 0, 128, 255, 255, 127, 0, 0, 0, 0, 0, 192,
    ]);
    expect(status.textContent).toBe('In der Bibliothek gespeichert als „Kopie“');
  });

  it('rejects a retained buffer while the replacement is not ready', () => {
    const { button, status, engine } = mount(media);
    engine.is_ready = false;
    button.click();
    expect(status.textContent).toBe('Нет звука для сохранения.');
    expect(request).not.toHaveBeenCalled();
  });

  it('ignores the second click even after a fast import has completed', async () => {
    const { button, status } = mount(media);
    request.mockResolvedValueOnce(Response.json({ title: 'Original' }))
      .mockResolvedValueOnce(Response.json({ title: 'Копия' }, { status: 201 }));
    button.dispatchEvent(new MouseEvent('click', { detail: 1 }));
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(status.textContent).toBe('Сохранено в библиотеку как «Копия»');
    button.dispatchEvent(new MouseEvent('click', { detail: 2 }));
    expect(request).toHaveBeenCalledTimes(2);
    expect(button.disabled).toBe(false);
  });

  it('rejects empty audio before fetching a title', () => {
    const { button, status } = mount(media, [[]]);
    button.click();
    expect(status.textContent).toBe('Нет звука для сохранения.');
    expect(request).not.toHaveBeenCalled();
  });

  it('shows a title read failure, allows retry and pads an odd PCM chunk', async () => {
    const { button, status } = mount(media, [[1]], 'studio_lang=constructor&lang=ru');
    expect(button.textContent).toBe('Сохранить в библиотеку');
    request.mockRejectedValueOnce(new Error('offline'));
    button.click();
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(status.textContent).toBe('Не удалось сохранить: offline');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe(library + 'songs/take-1');
    request.mockResolvedValueOnce(Response.json({ title: 'Демо' }))
      .mockResolvedValueOnce(Response.json({ title: 'Копия' }, { status: 201 }));
    button.click();
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(status.textContent).toBe('Сохранено в библиотеку как «Копия»');
    const form = importedForm(2);
    expect(form.get('title')).toBe('Демо · изменено');
    const wav = await readWav(form.get('audio') as File);
    expect(wav.getUint32(4, true)).toBe(40);
    expect(wav.getUint32(40, true)).toBe(3);
    expect([...new Uint8Array(wav.buffer, 44)]).toEqual([255, 255, 127, 0]);
  });

  it.each([
    'https://other.example/v1/library/media/take-1',
    '//other.example/v1/library/songs/id/stems/vocal',
    'http://[',
    library + 'media/%FF',
    library + 'songs/id/stems/%',
    media + '/extra',
  ])('only posts locally without a metadata lookup for %s', async (source) => {
    const { button, status } = mount(source, [[1]], 'lang=__proto__');
    expect(button.textContent).toBe('Save to library');
    request.mockResolvedValueOnce(Response.json({ title: 'New' }, { status: 201 }));
    button.click();
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(request).toHaveBeenCalledTimes(1);
    importedForm(0);
    expect(status.textContent).toBe('Saved to the library as “New”');
  });

  it.each([
    [500, 'unavailable'],
    [200, '{"title":"not created"}'],
    [201, '{}'],
    [201, 'invalid JSON'],
  ] as const)('does not announce success for %i: %s', async (code, body) => {
    const { button, status } = mount(media);
    request.mockResolvedValueOnce(Response.json({ title: 'Original' }))
      .mockResolvedValueOnce(new Response(body, { status: code }));
    button.click();
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(request).toHaveBeenCalledTimes(2);
    expect(status.textContent).toMatch(/^Не удалось сохранить: .+/);
  });
});
