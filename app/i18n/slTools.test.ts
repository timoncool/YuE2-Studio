import { describe, expect, it } from 'vitest';
import { processingUnitStrings } from './processing';
import { toolResultStrings } from './toolResult';
import { toolsPageStrings } from './toolsPage';

describe('Slovenian tools', () => {
  const tools = toolsPageStrings.sl;
  const result = toolResultStrings.sl;

  it('covers every English key without blank messages or English padding', () => {
    for (const { en, sl } of [toolsPageStrings, toolResultStrings, processingUnitStrings]) {
      expect(Object.keys(sl).sort()).toEqual(Object.keys(en).sort());
      const english = new Map(Object.entries(en));
      for (const [key, value] of Object.entries(sl)) {
        expect(typeof value, key).toBe(typeof english.get(key));
        if (typeof value === 'string') {
          expect(value.trim(), key).not.toBe('');
          if (key !== 'model') expect(value, key).not.toBe(english.get(key));
        }
      }
    }
    expect(tools.model).toBe('Model');
    expect(processingUnitStrings.sl.perMillion).toBe('na milijon');
  });

  it('keeps model names, runtime, sizes and ranges in their intended positions', () => {
    expect(tools.hasStems(6)).toBe('Steze: 6');
    expect(tools.range('1 s', '9 s')).toBe('od 1 s do 9 s');
    expect(tools.needsDownload('800 MB')).toBe('Potreben prenos · 800 MB');
    expect(tools.download('HT-Demucs', '800 MB')).toBe('Prenesi HT-Demucs – 800 MB');
    expect(tools.downloading('HT-Demucs', '25 MB', '800 MB')).toBe('Prenašam HT-Demucs · 25 MB od 800 MB');
    expect(tools.runsOn('CUDA')).toBe('teče na CUDA');
    expect(tools.sepVocalHint).toContain('Mel-Band RoFormer');
    expect(tools.wayCloud).toContain('OpenRouter');
  });

  it('distinguishes playback and library actions and keeps export and retry instructions', () => {
    expect(result.play).toBe('Predvajaj');
    expect(result.pause).toBe('Premor');
    expect(result.openInLibrary).toBe('Odpri v knjižnici');
    expect(result.saveFile).toBe('Shrani {ext}');
    expect(result.selectLyricsProfile).toContain('besedilo znova prevzemite');
    expect(result.needsLyricsModel).toContain('besedilo znova prevzemite');
  });

  it('warns that deleting MIDI removes the notes but keeps the track', () => {
    expect(tools.midiDelete).toBe('Izbriši MIDI');
    expect(tools.midiDeleteTitle).toBe('Izbrišem MIDI tega posnetka?');
    expect(tools.midiDeleteMessage).toBe('Razpoznane in urejene note tega posnetka bodo izbrisane. Posnetek sam ostane.');
  });
});
