import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { I18nProvider } from '../context/I18nContext';
import type { JournalLine } from '../services/journal';
import { JournalPanel } from './JournalPanel';

const agentSong = { at: '1767225600', source: 'agent', tone: '', kind: 'song', target: 'Demo' } as const;
const journal: Array<Omit<JournalLine, 'text'> & { text?: string }> = [
  { ...agentSong, id: 6, verb: 'rated', text: '3' },
  { ...agentSong, id: 5, verb: 'unrated', text: '' },
  { ...agentSong, id: 4, verb: 'rated' },
  { ...agentSong, id: 3, verb: 'rated', text: '' },
  { ...agentSong, id: 2, verb: 'rated', text: '6' },
  { ...agentSong, id: 1, verb: 'rated', text: '3\n' },
];

vi.mock('../services/journal', () => ({
  useJournal: () => ({ data: journal, isError: false }),
  clearJournal: vi.fn(),
  removeJournalLine: vi.fn(),
}));

it.each([
  ['en', 'Rated {n} of 5: song “Demo”', 'Rating cleared: song “Demo”', 'Rated: song “Demo”'],
  ['ru', 'Оценка {n} из 5: песня «Demo»', 'Оценка снята: песня «Demo»', 'Поставлена оценка: песня «Demo»'],
  ['zh', '评分 {n}/5：歌曲「Demo」', '已清除评分：歌曲「Demo」', '已评分：歌曲「Demo」'],
  ['ja', '評価 {n}/5：曲「Demo」', '評価を解除：曲「Demo」', '評価を設定：曲「Demo」'],
  ['ko', '평점 {n}/5: 곡 ‘Demo’', '평점 해제: 곡 ‘Demo’', '평점 매김: 곡 ‘Demo’'],
  ['pt', 'Avaliação {n} de 5: música “Demo”', 'Avaliação removida: música “Demo”', 'Avaliação atribuída: música “Demo”'],
])('renders rated and unrated journal entries in %s', (language, rated, unrated, ratedWithoutLevel) => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.setItem('language', language);

  try {
    act(() => root.render(<I18nProvider><JournalPanel open onClose={() => {}} /></I18nProvider>));

    const messages = Array.from(host.querySelectorAll('li time'), time => time.previousElementSibling?.textContent);
    expect(messages).toEqual([
      rated.replace('{n}', (3).toLocaleString(language)), unrated,
      ratedWithoutLevel, ratedWithoutLevel, ratedWithoutLevel, ratedWithoutLevel,
    ]);
  } finally {
    act(() => root.unmount());
    host.remove();
    localStorage.removeItem('language');
    vi.unstubAllGlobals();
  }
});
