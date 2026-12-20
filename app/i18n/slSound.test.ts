import { describe, expect, it } from 'vitest';
import { restoreToolStrings } from './restoreTool';
import { soundWords } from './soundAnalysis';
import { soundComparisonWords as comparison } from './soundComparison';
import { soundComparisonWords as plot } from './soundComparisonPlot';
import { soundSourceStrings } from './soundSource';

function checkMessages(en: object, sl: object) {
  expect(Object.keys(sl).sort()).toEqual(Object.keys(en).sort());
  for (const [key, original] of Object.entries(en)) {
    const translated = Reflect.get(sl, key);
    expect(typeof translated, key).toBe(typeof original);
    if (typeof original === 'object') {
      checkMessages(original, translated);
    } else if (typeof original === 'function') {
      const args = ['<first>', '<second>', '<third>'].slice(0, original.length);
      const message = translated(...args);
      expect(message, key).not.toBe(original(...args));
      for (const arg of args) expect(message, key).toContain(arg);
    } else {
      expect(translated.trim(), key).not.toBe('');
      if (!['Mastering', 'Stereo', 'Roll-off', 'bit', '.'].includes(original)) {
        expect(translated, key).not.toBe(original);
      }
    }
  }
}

describe('Slovenian sound tools', () => {
  it('covers every message, including microphone settings and recording prompts', () => {
    for (const table of [soundSourceStrings, soundWords, comparison, plot, restoreToolStrings]) {
      checkMessages(table.en, table.sl);
    }
  });

  it('keeps measurement units and plot placeholders in Slovenian labels', () => {
    expect(comparison.sl.title).toBe('Primerjaj zvok');
    expect(soundWords.sl.details).toBe('Izmerjene vrednosti');
    expect(soundWords.sl.overs).toBe('Vrhovi nad 0 dBTP');
    expect(plot.sl.visible).toBe('Vidni posnetki: {visible} / {total}');
    expect(plot.sl.fallbackTitle).toBe('Posnetek {number}');
    expect(plot.sl.highs).toBe('Relativna raven · 10–20 kHz');
    expect(plot.sl.monoCloser).toContain('0 LU');
    expect(soundSourceStrings.sl.trimStart('1,5')).toBe('Začetek: 1,5 s');
  });

  it('shows recording times, device names and the selected stem', () => {
    expect(soundSourceStrings.sl.needAtLeast('2 s', '5 s')).toBe('2 s · potrebno vsaj 5 s');
    expect(soundSourceStrings.sl.deviceGone('USB')).toBe('Mikrofon „USB“ se je odklopil. Izberite drugega.');
    expect(restoreToolStrings.sl.stemTitle('Vokal')).toBe('To je steza: Vokal');
  });
});
