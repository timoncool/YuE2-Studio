import type { Language } from './translations';

export const playlistReorderStrings: Record<Language | 'sl', { up: string; down: string; upLabel: string; downLabel: string }> = {
  en: { up: 'Up', down: 'Down', upLabel: 'Move up: {title}', downLabel: 'Move down: {title}' },
  de: { up: 'Nach oben', down: 'Nach unten', upLabel: 'Nach oben verschieben: {title}', downLabel: 'Nach unten verschieben: {title}' },
  sl: { up: 'Navzgor', down: 'Navzdol', upLabel: 'Premakni navzgor: {title}', downLabel: 'Premakni navzdol: {title}' },
  ru: { up: 'Выше', down: 'Ниже', upLabel: 'Выше: «{title}»', downLabel: 'Ниже: «{title}»' },
  zh: { up: '上移', down: '下移', upLabel: '上移：{title}', downLabel: '下移：{title}' },
  ja: { up: '上へ', down: '下へ', upLabel: '上へ移動：{title}', downLabel: '下へ移動：{title}' },
  ko: { up: '위로', down: '아래로', upLabel: '위로 이동: {title}', downLabel: '아래로 이동: {title}' },
  pt: { up: 'Para cima', down: 'Para baixo', upLabel: 'Mover para cima: {title}', downLabel: 'Mover para baixo: {title}' },
  hu: { up: 'Fel', down: 'Le', upLabel: 'Fel mozgatása: {title}', downLabel: 'Le mozgatása: {title}' },
};
