import { expect, test } from 'vitest';
import { flashRecordingWords } from './flashRecordingWords';

const keys = [
  'own', 'ownHint', 'missing', 'install', 'downloading', 'cancel', 'target', 'lm', 'dit',
  'adapter', 'preset', 'base', 'approved', 'fast', 'balanced', 'thorough', 'passes',
  'advanced', 'saveEvery', 'warmup', 'window', 'chunk', 'depth', 'accum', 'holdout',
  'filter', 'count', 'check', 'decay', 'stats', 'dimension', 'factor', 'soft', 'dropout',
  'scoreEvery', 'scoreWindow', 'invalid',
  'planLm', 'planDepth', 'noBassPatch',
];

const locales = [
  ['en', 'My tracks', 'audio from your recordings', 'Musical structure', 'Sound'],
  ['ru', 'Свои треки', 'звуке из ваших записей', 'Музыкальная структура', 'Звучание'],
  ['de', 'Eigene Titel', 'Ton Ihrer Aufnahmen', 'Musikalische Struktur', 'Klang'],
  ['hu', 'Saját számok', 'saját felvételeid hanganyagával', 'Zenei szerkezet', 'Hangzás'],
  ['pt', 'Minhas faixas', 'áudio das suas gravações', 'Estrutura musical', 'Sonoridade'],
  ['ja', '自分の曲', '自分の録音の音声', '楽曲の構成', '音の響き'],
  ['ko', '내 곡', '직접 녹음한 오디오', '음악 구조', '음색과 울림'],
  ['zh', '我的曲目', '自己录制的声音', '音乐结构', '音响效果'],
  ['sl', 'Moje skladbe', 'zvokom iz vaših posnetkov', 'Glasbena zgradba', 'Zven'],
] as const;

test('provides all nine recording locales', () => {
  expect(Object.keys(flashRecordingWords).sort()).toEqual(locales.map(([language]) => language).sort());
});

test.each(locales)('%s has complete recording labels and distinct targets', (language, own, audio, structure, sound) => {
  const words = flashRecordingWords[language];
  expect(Object.keys(words).sort()).toEqual([...keys].sort());
  for (const [key, value] of Object.entries(words)) {
    expect(value, key).toMatch(/\S/);
    expect(value, key).not.toMatch(/[<>]/);
  }
  expect(words.own).toBe(own);
  expect(words.ownHint).toContain(audio);
  expect(words.lm).toBe(`LM · ${structure}`);
  expect(words.dit).toBe(`DiT · ${sound}`);
  expect(words.planLm).toContain('LM');
  expect(words.noBassPatch).toContain('MS2');
  for (const label of [words.saveEvery, words.stats, words.scoreEvery]) expect(label).toContain('N');
  for (const label of [words.dimension, words.factor]) expect(label).toContain('LoKr');
  for (const label of [words.dropout, words.scoreEvery, words.scoreWindow]) expect(label).toContain('ABC');
});
