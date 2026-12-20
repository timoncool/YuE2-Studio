import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ScoreView } from './ScoreView';

const playback = vi.hoisted(() => ({ seconds: 0 }));
const saveFile = vi.hoisted(() => vi.fn(async (_name: string, _source: { blob: Blob }) => 'cancelled'));
const pdf = vi.hoisted(() => ({
  svg: vi.fn(async (_svg: SVGSVGElement) => {}),
  addPage: vi.fn(),
  addImage: vi.fn(),
}));

vi.mock('svg2pdf.js', () => ({}));
vi.mock('jspdf', () => ({
  jsPDF: class {
    internal = { pageSize: { getWidth: () => 595, getHeight: () => 842 } };
    svg = pdf.svg;
    addPage = pdf.addPage;
    addImage = pdf.addImage;
    output() { return new ArrayBuffer(16); }
  },
}));

vi.mock('../services/saveFile', () => ({ saveFile }));

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ language: 'en', t: (key: string) => key }),
}));

vi.mock('./midi/midiSynth', () => ({
  MidiSynth: class {
    get currentTime() { return playback.seconds; }
    async playAlone() {}
    dispose() {}
  },
}));

it.each([undefined, '  \n ', 'Verse'])('offers ABC when rendering fails (lyrics: %s), without changing the draft on cancel', async lyrics => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    disconnect() {}
  });
  vi.useFakeTimers();
  saveFile.mockClear();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const onChange = vi.fn();
  const abc = 'X:1\nT:Ёлочка\nK:C';
  const option = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')]
    .find(button => button.textContent === name)!;
  try {
    act(() => root.render(<ScoreView abc={abc} title="Ёлочка 60" lyrics={lyrics} onChange={onChange} />));
    act(() => { vi.advanceTimersByTime(250); });
    act(() => [...container.querySelectorAll('button')].find(button => button.textContent === 'scoreDownload')!.click());
    expect(option('MIDI').disabled).toBe(true);
    expect(option('PDF').disabled).toBe(true);
    if (lyrics?.trim()) expect(option('PDF with lyrics').disabled).toBe(true);
    else expect(option('PDF with lyrics')).toBeUndefined();
    expect(option('.abc').disabled).toBe(false);
    expect(saveFile).not.toHaveBeenCalled();
    await act(async () => option('.abc').click());
    expect(saveFile).toHaveBeenCalledOnce();
    const [name, { blob }] = saveFile.mock.calls[0];
    expect(name).toBe('Ёлочка 60.abc');
    expect(blob.type).toBe('text/vnd.abc');
    expect(await blob.text()).toBe(`${abc}\n`);
    expect(onChange).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('exports all staves followed by complete Unicode lyrics, and never saves a partial PDF', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    disconnect() {}
  });
  vi.useFakeTimers();
  saveFile.mockClear();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const abc = 'X:1\nM:4/4\nL:1/4\nV:Vocal name="Vocal"\nV:Ins name="Ins"\nV:Bass name="Bass" clef=bass\nK:C\n[V:Vocal] CDEF|\n[V:Ins] GABc|\n[V:Bass] C,4|';
  const cluster = 'e\u0301';
  const long = cluster.repeat(130);
  const verses = Array.from({ length: 65 }, (_, i) => `Строка ${i} 春の歌`);
  const indented = '  ' + cluster.repeat(30);
  const lyrics = [
    '[Verse]', 'Ёлочка', '', long, indented, ...verses.slice(0, 26),
    '', '', ...verses.slice(26), '[Outro]', '끝',
  ].join('\r\n') + '\n'.repeat(50);
  const onChange = vi.fn();
  const originalBox = Object.getOwnPropertyDescriptor(SVGElement.prototype, 'getBBox');
  const menu = () => {
    act(() => [...container.querySelectorAll('button')].find(button => button.textContent === 'scoreDownload')!.click());
    return [...document.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')];
  };
  try {
    Object.defineProperty(SVGElement.prototype, 'getBBox', {
      configurable: true,
      value: function (this: SVGElement) {
        return this.localName === 'g' ? new DOMRect(0, 0, 700, 150) : new DOMRect(0, 0, 30, 12);
      },
    });
    vi.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 700, 150));
    act(() => root.render(<ScoreView abc={abc} title="Песня" lyrics={lyrics} onChange={onChange} />));
    act(() => { vi.advanceTimersByTime(250); });
    const fillText = vi.fn((_text: string, _x: number, _y: number) => {});
    const context = {
      scale: vi.fn(), fillRect: vi.fn(), fillText,
      measureText: (text: string) => ({ width: text.length * 10 }),
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D);
    const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AQ==');
    const options = menu();
    expect(options.map(button => button.textContent)).toEqual(['MIDI', 'PDF', 'PDF with lyrics', '.abc']);
    await act(async () => { options[1].click(); await vi.dynamicImportSettled(); });
    expect(saveFile.mock.calls[0][0]).toBe('Песня.pdf');
    expect(pdf.addImage).not.toHaveBeenCalled();
    expect(encode).not.toHaveBeenCalled();
    const plain = pdf.svg.mock.calls.map(([svg]) => svg.textContent);
    pdf.svg.mockClear();

    const combined = menu()[2];
    await act(async () => { combined.click(); await vi.dynamicImportSettled(); });
    expect(saveFile).toHaveBeenCalledTimes(2);
    const [name, { blob }] = saveFile.mock.calls[1];
    expect(name).toBe('Песня-lyrics.pdf');
    expect(blob.type).toBe('application/pdf');
    expect(onChange).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    const systems = pdf.svg.mock.calls.map(([svg]) => svg.textContent);
    expect(systems).toEqual(plain);
    for (const voice of ['Vocal', 'Ins', 'Bass']) expect(systems.join('')).toContain(voice);
    // 79 rows including the stanza gaps, with 36 baselines per A4 page.
    expect(pdf.addPage).toHaveBeenCalledTimes(3);
    expect(pdf.addImage).toHaveBeenCalledTimes(3);
    expect(fillText.mock.calls.slice(-8).map(([text]) => text)).toEqual(['Песня', ...verses.slice(-5), '[Outro]', '끝']);
    expect(pdf.addImage.mock.invocationCallOrder[0]).toBeGreaterThan(Math.max(...pdf.svg.mock.invocationCallOrder));
    expect(pdf.addImage).toHaveBeenCalledWith('data:image/png;base64,AQ==', 'PNG', 0, 0, 595, 842, undefined, 'FAST');
    const rows = fillText.mock.calls.filter(([text]) => text !== 'Песня');
    expect(rows[2][2] - rows[1][2]).toBe(40);
    const nextVerse = rows.find(([text]) => text === verses[26])!;
    expect(nextVerse[2]).toBe(rows[0][2] + 2 * 20);
    expect(rows.map(([text]) => text)).toEqual([
      '[Verse]', 'Ёлочка', ...Array(5).fill(cluster.repeat(26)),
      '  ' + cluster.repeat(25), cluster.repeat(5), ...verses, '[Outro]', '끝',
    ]);

    encode.mockReturnValueOnce('data:image/png;base64,AQ==').mockReturnValueOnce('data:,');
    const retry = menu()[2];
    await act(async () => { retry.click(); await vi.dynamicImportSettled(); });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Could not export the PDF.');
    expect(saveFile).toHaveBeenCalledTimes(2);

    pdf.addPage.mockClear();
    pdf.addImage.mockClear();
    fillText.mockClear();
    const blanks = Array(72).fill('');
    const stanza = Array(35).fill('  Два  слова');
    const lastLine = 'A'.repeat(52);
    const boundaryLyrics = [...blanks, ...stanza, 'Verse', ...blanks, ...stanza, lastLine + ' '.repeat(10)].join('\n');
    act(() => root.render(<ScoreView abc={abc} title="Песня" lyrics={boundaryLyrics} onChange={onChange} />));
    const boundaryExport = menu()[2];
    await act(async () => { boundaryExport.click(); await vi.dynamicImportSettled(); });
    expect(saveFile).toHaveBeenCalledTimes(3);
    expect(pdf.addPage).toHaveBeenCalledTimes(2);
    expect(pdf.addImage).toHaveBeenCalledTimes(2);
    expect(fillText.mock.calls.map(([text]) => text)).toEqual([
      'Песня', ...stanza, 'Verse', 'Песня', ...stanza, lastLine,
    ]);
  } finally {
    if (originalBox) Object.defineProperty(SVGElement.prototype, 'getBBox', originalBox);
    else Reflect.deleteProperty(SVGElement.prototype, 'getBBox');
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each([1, 1.5])('follows the playing line without moving the window at %sx interface scale', async zoom => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly report: (entries: { isIntersecting: boolean }[]) => void) {}
    observe() { this.report([{ isIntersecting: true }]); }
    disconnect() {}
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });

  const previousZoom = document.documentElement.style.zoom;
  document.documentElement.style.zoom = String(zoom);
  const startingScroll = window.scrollY;
  const windowScrollTo = vi.spyOn(window, 'scrollTo');
  const windowScrollBy = vi.spyOn(window, 'scrollBy');
  const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');
  playback.seconds = 0;

  const container = document.createElement('div');
  container.style.overflowY = 'auto';
  document.body.append(container);
  const root = createRoot(container);
  try {
    const abc = `X:1\nM:4/4\nL:1/4\nQ:1/4=120\nK:C\n${'CDEF|'.repeat(16)}`;
    act(() => root.render(<ScoreView abc={abc} />));
    const frame = container.querySelector('.score-view')!.parentElement!;
    frame.style.overflowY = 'auto';
    Object.defineProperties(frame, {
      clientHeight: { value: 100 },
      clientTop: { value: 2 },
      scrollHeight: { value: 320 },
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === frame) return new DOMRect(0, 20, 400 * zoom, 104 * zoom);
      const noteTop = this.classList.contains('abcjs-l0') ? 30 : 152;
      return new DOMRect(0, 20 + (noteTop - frame.scrollTop) * zoom, 10 * zoom, 10 * zoom);
    });

    act(() => { vi.advanceTimersByTime(250); });
    const listen = [...container.querySelectorAll('button')].find(button => button.textContent === 'scoreListen')!;
    expect(listen.disabled).toBe(false);
    await act(async () => { listen.click(); });
    act(() => { vi.advanceTimersToNextFrame(); });
    expect(frame.scrollTop).toBe(0);

    playback.seconds = 31;
    act(() => { vi.advanceTimersToNextFrame(); });
    expect(frame.scrollTop).toBe(60);
    expect(container.scrollTop).toBe(0);
    expect(window.scrollY).toBe(startingScroll);
    expect(windowScrollTo).not.toHaveBeenCalled();
    expect(windowScrollBy).not.toHaveBeenCalled();
    expect(scrollIntoView).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    container.remove();
    document.documentElement.style.zoom = previousZoom;
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
