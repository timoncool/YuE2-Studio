import { assert, expect, it } from 'vitest';
import { translations } from '../i18n/translations';
import news from './news.json';

const languages = ['en', 'ru', 'zh', 'ja', 'ko', 'pt', 'hu', 'de', 'sl'] as const;
const supportUrl = 'https://timoncool.github.io/YuE2-Studio/donate.html';

it('uses unique IDs for bundled news', () => {
  expect(new Set(news.map(item => item.id)).size).toBe(news.length);
});

it.each([
  ['en', 'About', 'At most'],
  ['ru', 'Примерно', 'Не дольше'],
  ['zh', '约', '最多'],
  ['ja', '約', '最大'],
  ['ko', '약', '최대'],
  ['pt', 'Cerca de', 'No máximo'],
  ['hu', 'Kb.', 'Legfeljebb'],
  ['de', 'Etwa', 'Höchstens'],
  ['sl', 'Približno', 'Največ'],
] as const)('names the navigation and ACE Flash duration controls in %s', (language, target, limit) => {
  const item = news.find(entry => entry.id === 'yue2-studio-6-1-0');
  assert(item);
  const { training, create, auto } = translations[language];
  const body = item.body[language];
  assert(body);
  for (const label of [training, create, auto]) expect(body).toContain(label);
  const quotedLabels = body.split(/[“”„‘’«»「」]/);
  expect(quotedLabels).toContain(target);
  expect(quotedLabels).toContain(limit);
});

it.each(languages)('includes the 6.1.0 announcement and one named support link in %s', language => {
  const item = news.find(entry => entry.id === 'yue2-studio-6-1-0');
  assert(item);
  expect(item).not.toHaveProperty('links');
  expect(item.title[language]).toMatch(/\S/);

  const body = item.body[language];
  assert(body);
  expect(body).toContain('LoRA');
  expect(body).toContain('ACE Flash');
  expect(body).toContain('180');
  const links = [...body.matchAll(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g)];
  expect(links).toHaveLength(1);
  expect(links[0][1]).toMatch(/\S/);
  expect(links[0][2]).toBe(supportUrl);
  expect(body.split(supportUrl)).toHaveLength(2);
});
