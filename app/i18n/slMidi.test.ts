import { describe, expect, it } from 'vitest';
import { engineParityLabels, planLabels } from './engineParity';
import { midiImportOptions } from './midiImportOptions';
import { ruFixEditorStrings } from './ruFixEditors';
import { yueSamplingStrings } from './yueSampling';

function placeholders(text: string) {
  return Array.from(text.matchAll(/\$?\{\{?[^{}]+\}\}?|%[sd]/g), match => match[0]).sort();
}

describe('Slovenian MIDI and score controls', () => {
  it('matches all English keys and placeholders without copying English labels', () => {
    for (const table of [midiImportOptions, ruFixEditorStrings, yueSamplingStrings, engineParityLabels]) {
      const sl: Record<string, string> = table.sl;
      expect(Object.keys(sl).sort()).toEqual(Object.keys(table.en).sort());
      for (const [key, english] of Object.entries(table.en)) {
        expect(sl[key].trim(), key).not.toBe('');
        expect(sl[key], key).not.toBe(english);
        expect(placeholders(sl[key]), key).toEqual(placeholders(english));
      }
    }
    expect(planLabels.sl).toBe('Različice notnega zapisa');
    expect(placeholders(planLabels.sl)).toEqual(placeholders(planLabels.en));
  });

  it('distinguishes octave settings and explains when to keep the edited score', () => {
    const options = midiImportOptions.sl;
    expect(options.auto).toBe('Samodejno');
    expect(options.voice).toBe('Glas: dodatne oktave');
    expect(options.instrument).toBe('Inštrument: dodatne oktave');
    expect(options.hint).toContain('Če je samodejna prilagoditev lege vklopljena');
    expect(options.keep).toContain('urejeni notni zapis za novo besedilo');
    expect(options.keepHint).toContain('po spremembi sloga ali besedila');
  });

  it('distinguishes open and save errors from a failed cover load after saving', () => {
    const editor = ruFixEditorStrings.sl;
    expect(editor.midiEdOpenFailed).toContain('ni bilo mogoče odpreti');
    expect(editor.midiEdSaveFailed).toContain('ni bilo mogoče shraniti');
    expect(editor.midiEdCoverTrackOpenFailed).toContain('MIDI je bil shranjen, posnetka pa ni bilo mogoče naložiti');
  });

  it('names defaults and explains transposition before singing and vocal extraction afterwards', () => {
    const labels = engineParityLabels.sl;
    expect(yueSamplingStrings.sl.checkpoint).toBe('Kot pri modelu');
    expect(yueSamplingStrings.sl.custom).toBe('Po meri');
    expect(labels.realaudioAuto).toBe('Samodejno');
    expect(labels.transposeHint).toContain('Poltoni pred petjem');
    expect(labels.transposeHint).toContain('obstoječe izvedbe ni mogoče transponirati');
    expect(labels.vocalsHint).toContain('Po ustvarjanju z nameščenim ločevalnikom stez izloči glas');
    expect(labels.vocalsHint).toContain('FLAC brez izgub ali MP3');
  });
});
