import { describe, expect, it } from 'vitest';
import { localEngineLabel, ruFixSettings } from './ruFixSettings';
import { settingsTails } from './settingsTails';
import { signedUpdateStrings } from './signedUpdates';
import { updateHintStrings, updateRuntimeLabel } from './updateHints';

describe('Slovenian settings and component updates', () => {
  it('covers every English key and preserves placeholders', () => {
    const { separatorHint: hintsEn, ...en } = settingsTails.en;
    const { separatorHint: hintsSl, ...sl } = settingsTails.sl;
    const tables: Record<'en' | 'sl', Record<string, string>>[] = [
      { en, sl }, { en: hintsEn, sl: hintsSl }, ruFixSettings, signedUpdateStrings, updateHintStrings,
    ];
    for (const { en, sl } of tables) {
      expect(Object.keys(sl).sort()).toEqual(Object.keys(en).sort());
      for (const [key, original] of Object.entries(en)) {
        const translated = sl[key];
        expect(translated.trim(), key).not.toBe('');
        if (key !== 'model') expect(translated, key).not.toBe(original);
        expect(translated.match(/\{\w+\}/g), key).toEqual(original.match(/\{\w+\}/g));
      }
    }
    expect(updateRuntimeLabel.sl).toBe('Izvajalno okolje {engine}');
  });

  it('distinguishes update modes and names the resume action', () => {
    const { manual, notify, auto, update } = signedUpdateStrings.sl;
    expect([manual, notify, auto]).toEqual([
      'Preverjaj ročno', 'Obveščaj o posodobitvah', 'Samodejno nameščaj posodobitve',
    ]);
    expect(updateHintStrings.sl.resume).toContain(update);
  });

  it.each([
    ['local-assistant', 'Local GGUF model', 'Lokalni model GGUF'],
    ['parakeet', 'Parakeet TDT 0.6B (local)', 'Parakeet TDT 0.6B (lokalno)'],
    ['whisper', 'Whisper.cpp (local)', 'CrisperWhisper 2.0 Turbo (lokalno)'],
    ['cli-claude', 'Claude Code (agent CLI)', 'Claude Code (agentni CLI)'],
    ['unknown', 'Custom Engine (agent CLI)', 'Custom Engine (agent CLI)'],
  ])('uses the correct display name for %s', (id, display_name, expected) => {
    expect(localEngineLabel('sl', { id, display_name })).toBe(expected);
  });
});
