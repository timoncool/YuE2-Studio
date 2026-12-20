import type { Language } from './translations';

/** What the numbers on the sidebar say to a screen reader. */
export const sidebarBadgeStrings: Record<Language | 'sl', { updates: (count: number) => string; news: (count: number) => string }> = {
  en: { updates: count => `${count} to update`, news: count => `${count} new` },
  de: { updates: count => `${count} zu aktualisieren`, news: count => `${count} neu` },
  sl: { updates: count => `Za posodobitev: ${count}`, news: count => `Novo: ${count}` },
  ru: { updates: count => `обновлений: ${count}`, news: count => `новых: ${count}` },
  zh: { updates: count => `${count} 项可更新`, news: count => `${count} 条新消息` },
  ja: { updates: count => `更新 ${count} 件`, news: count => `新着 ${count} 件` },
  ko: { updates: count => `업데이트 ${count}개`, news: count => `새 소식 ${count}개` },
  pt: { updates: count => `${count} para atualizar`, news: count => `${count} novas` },
  hu: { updates: count => `${count} frissíthető`, news: count => `${count} új` },
};
