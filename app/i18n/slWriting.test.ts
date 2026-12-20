import { expect, it } from 'vitest';
import { styleLint } from '../services/songWriting';
import { minimaxCaptionStrings } from './minimaxCaption';
import { createTextStrings } from './ruFixCreateText';
import {
  songDetailStrings, songPartHints, songSectionPresetStrings, songTokenProblemStrings,
  songTokenStrings, songWritingStrings,
} from './songWriting';
import { styleAdvice } from './styleAdvice';
import { textEditorStrings } from './textEditor';

const tables: Record<string, Record<'en' | 'sl', Record<string, string>>> = {
  songTokenStrings, songTokenProblemStrings, songSectionPresetStrings, songWritingStrings,
  songDetailStrings, songPartHints, textEditorStrings, styleAdvice, createTextStrings, minimaxCaptionStrings,
};

it.each(Object.entries(tables))('%s has complete Slovenian text and matching placeholders', (_, { en, sl }) => {
  expect(Object.keys(sl).sort()).toEqual(Object.keys(en).sort());
  for (const [key, original] of Object.entries(en)) {
    expect(sl[key].trim(), key).not.toBe('');
    expect(sl[key].match(/\{\w+\}/g), key).toEqual(original.match(/\{\w+\}/g));
  }
});

it('distinguishes tokenizer failures from offline editing', () => {
  expect(songTokenStrings.sl.tokens).toBe('Žetoni');
  expect(songTokenProblemStrings.sl.songTokenizeFailed).toContain('ni bilo mogoče prebrati');
  expect(songTokenProblemStrings.sl.engineOffline).toContain('Besedilo lahko kljub temu urejate');
});

it('localizes section labels and style advice while keeping musical examples intact', () => {
  expect(songSectionPresetStrings.sl).toMatchObject({
    section_intro: 'Uvod', section_verse: 'Kitica', section_chorus: 'Refren',
  });
  expect(styleLint('rock, pop, jazz, no drums', styleAdvice.sl)).toContainEqual({
    rule: 'negative', level: 'advice', hint: 'Navedite zvok, ki ga želite, na primer „solo piano“.',
  });
  expect(songPartHints.sl.voiceHint).toContain('"sweet female vocal", "raspy male voice"');
  expect(songPartHints.sl.soundHint).toContain('"lo-fi", "warm piano"');
});

it('translates caption labels but keeps the model-facing examples verbatim', () => {
  const { sl, en } = minimaxCaptionStrings;
  expect(sl).toMatchObject({
    captionStructured: 'Strukturiran opis', globalMetadata: 'Splošni metapodatki',
    vocalDetails: 'Podrobnosti vokala', arrangementSection: 'Aranžma',
    globalMetadataPlaceholder: en.globalMetadataPlaceholder,
    vocalDetailsPlaceholder: en.vocalDetailsPlaceholder,
    arrangementPlaceholder: en.arrangementPlaceholder,
  });
});
