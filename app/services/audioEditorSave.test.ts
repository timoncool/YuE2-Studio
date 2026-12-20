import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const script = readFileSync(new NodeURL('../public/editor/studio-save.js', import.meta.url), 'utf8');
const library = location.origin + '/v1/library/';
const media = library + 'media/take-1';
const request = vi.fn<typeof fetch>();

function mount(audioUrl: string, channels = [[1]], language = 'lang=ru') {
  history.replaceState(null, '', '/editor/index.html?audioUrl=' + encodeURIComponent(audioUrl) + '&' + language);
  const buffer = {
    sampleRate: 48000,
    length: channels[0].length,
    numberOfChannels: channels.length,
    getChannelData: (index: number) => Float32Array.from(channels[index]),
  };
  const engine = { is_ready: true, wavesurfer: { backend: { buffer, _add: 0 } } };
  const events = new EventTarget();
  const fire = (name: string) => events.dispatchEvent(new Event(name));
  vi.stubGlobal('PKAudioEditor', { engine, listenFor: events.addEventListener.bind(events) });
  vi.stubGlobal('fetch', request);
  document.body.innerHTML = '<div class="pk_ftr"><div class="pk_wavescroll"></div><div class="pk_volpar"></div></div>';
  new Function(script)();
  fire('DidLoadFile');
  const button = document.querySelector<HTMLButtonElement>('[data-studio-save]')!;
  const status = document.querySelector('[role=status]')!;
  return { button, status, engine, fire };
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
  it('reserves space beside the scroll bar instead of covering the meters', () => {
    const { button } = mount(media);
    expect(button.nextElementSibling).toBe(document.querySelector('.pk_wavescroll'));
    expect(button.style.getPropertyValue('float')).toBe('right');
    expect(button.style.position).toBe('');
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

  it('retains the original title when appending instead of replacing', async () => {
    const { button, fire, engine } = mount(media);
    engine.wavesurfer.backend._add = 1;
    fire('DidUnloadFile');
    engine.wavesurfer.backend._add = 0;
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
