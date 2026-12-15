import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { MidiPlayer } from './MidiPlayer';

vi.mock('../../context/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

class TestGain {
  target = 1;
  gain = { setTargetAtTime: (target: number) => { this.target = target; } };
  connect() {}
}

it('mixes the original and MIDI at 0/50/100 after a seek and a song switch (#634)', async () => {
  const contexts: TestAudioContext[] = [];
  class TestAudioContext {
    currentTime = 0;
    sampleRate = 8000;
    destination = {};
    gains: TestGain[] = [];
    source: { audio: HTMLAudioElement; gain: TestGain | null; readable: boolean } | null = null;
    constructor() { contexts.push(this); }
    async resume() {}
    close() {}
    createDynamicsCompressor() { return { threshold: { value: 0 }, ratio: { value: 0 }, connect() {} }; }
    createBuffer(_channels: number, length: number) { return { getChannelData: () => new Float32Array(length) }; }
    createGain() {
      const gain = new TestGain();
      this.gains.push(gain);
      return gain;
    }
    createMediaElementSource(audio: HTMLAudioElement) {
      // A successful media playback can still supply silence to Web Audio if
      // a cross-origin source was loaded in no-CORS mode.
      const readable = new URL(audio.src).origin === window.location.origin || audio.crossOrigin === 'anonymous';
      const source = { audio, gain: null as TestGain | null, readable };
      this.source = source;
      return { connect: (gain: TestGain) => { source.gain = gain; } };
    }
  }

  vi.stubGlobal('AudioContext', TestAudioContext);
  vi.useFakeTimers();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const notes = [{ pitch: 60, start: 3, end: 4, instrument: 'piano' }];
  const open = async (id: string) => {
    const url = `http://127.0.0.1:8791/v1/library/media/${id}`;
    expect(new URL(url).origin).not.toBe(window.location.origin);
    await act(async () => root.render(<MidiPlayer key={id} notes={notes} sourceAudioUrl={url} live={false} />));
    const audio = host.querySelector('audio')!;
    expect(audio.src).toBe(url);
    await act(async () => host.querySelector<HTMLButtonElement>('button[title="midiPlay"]')!.click());
    const context = contexts.at(-1)!;
    expect(context.source?.audio).toBe(audio);
    expect(audio.paused).toBe(false);
    return { audio, context };
  };

  const checkMixAfterSeek = (audio: HTMLAudioElement, context: TestAudioContext) => {
    const levels = [[0, 1, 0], [50, Math.SQRT1_2, Math.SQRT1_2], [100, 0, 1]] as const;
    const range = host.querySelector<HTMLInputElement>('input[type="range"]')!;
    const canvas = host.querySelector('canvas')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    for (const [level, original, midi] of levels) {
      act(() => {
        setValue.call(range, String(level));
        range.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const second = 1 + level / 50;
      act(() => canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 40 * second })));
      expect(audio.currentTime).toBe(second);
      const source = context.source!;
      expect(source.readable ? source.gain!.target : 0).toBeCloseTo(original);
      expect(context.gains.filter(gain => gain !== source.gain)[0].target).toBeCloseTo(midi);
    }
  };

  try {
    const first = await open('first');
    checkMixAfterSeek(first.audio, first.context);
    const next = await open('next');
    expect(first.audio.paused).toBe(true);
    expect(next.audio).not.toBe(first.audio);
    expect(next.audio.currentTime).toBe(0);
    checkMixAfterSeek(next.audio, next.context);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
