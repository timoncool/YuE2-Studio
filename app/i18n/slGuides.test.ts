import { describe, expect, it } from 'vitest';
import { trainingAssetLabel } from './trainingAssets';
import { trainingGuide } from './trainingGuide';
import { voiceTrainingGuide } from './voiceTrainingGuide';

describe('Slovenian training guides', () => {
  it.each([
    { guides: trainingGuide, title: 'Navodila za treniranje LoRA' },
    { guides: voiceTrainingGuide, title: 'Navodila za treniranje glasu' },
  ])('provides the full guide and window controls for $title', ({ guides, title }) => {
    const { sl, en } = guides;
    expect(sl).toMatchObject({
      title,
      intro: expect.stringMatching(/\S/),
      expandAll: 'Razširi vse',
      collapseAll: 'Strni vse',
      close: 'Zapri',
      resize: 'Povlecite za spremembo velikosti',
    });
    expect(sl.intro).not.toBe(en.intro);
    expect(sl.sections).toHaveLength(en.sections.length);
    en.sections.forEach((source, index) => {
      const section = sl.sections[index];
      expect(Object.keys(section).sort()).toEqual(Object.keys(source).sort());
      expect(section.title).toMatch(/\S/);
      expect(section.title).not.toBe(source.title);
      for (const key of ['text', 'steps', 'list', 'checklist'] as const) {
        expect(section[key]).toEqual(source[key]?.map(() => expect.stringMatching(/\S/)));
      }
      expect(section.examples).toEqual(source.examples?.map(({ body }) => ({ label: 'Primer', body })));
    });
  });

  it('names known components and keeps the service label for unknown IDs', () => {
    expect(trainingAssetLabel('sl', { id: 'music-train', label: 'Trainer' })).toBe('Trener');
    expect(trainingAssetLabel('sl', { id: 'yue2-lyric-aligner', label: 'Aligner' }))
      .toBe('MMS Forced Aligner (časi besedila)');
    expect(trainingAssetLabel('sl', { id: 'extension', label: 'Custom trainer' })).toBe('Custom trainer');
  });
});
