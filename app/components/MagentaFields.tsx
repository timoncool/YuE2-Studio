import React from 'react';
import { useI18n } from '../context/I18nContext';
import { SoundSource } from './kit/SoundSource';
import { LibrarySongPicker } from './LibrarySongPicker';

export const magentaModel = 'magenta_realtime_2';
export type MagentaOptions = { reference_song_id?: string };
export type MagentaReferenceTrack = { id: string; title: string };

export function restoreMagentaOptions(saved: unknown): MagentaOptions {
  if (saved && typeof saved === 'object' && 'reference_song_id' in saved
      && typeof saved.reference_song_id === 'string' && saved.reference_song_id.trim()) {
    return { reference_song_id: saved.reference_song_id };
  }
  return {};
}

const labels = {
  en: ['Style reference', 'Use text style', 'Reference unavailable', 'Use the selected track as the musical style.'],
  ru: ['Звуковой референс стиля', 'Использовать описание стиля', 'Референс недоступен', 'Использовать стиль выбранного трека.'],
  zh: ['风格参考', '使用文字描述风格', '参考音频不可用', '将所选曲目用作风格参考。'],
  ja: ['スタイル参照音源', 'テキストでスタイルを指定', '参照音源を利用できません', '選んだ曲のスタイルを使います。'],
  ko: ['스타일 참조 오디오', '텍스트 스타일 사용', '참조 오디오를 사용할 수 없음', '선택한 곡의 스타일을 사용합니다.'],
  pt: ['Referência de estilo', 'Usar descrição de estilo', 'Referência indisponível', 'Usar o estilo da faixa selecionada.'],
  hu: ['Stílusreferencia', 'Stílusleírás használata', 'A referencia nem érhető el', 'A kiválasztott sáv stílusának használata.'],
  de: ['Stilreferenz', 'Textstil verwenden', 'Referenz nicht verfügbar', 'Den gewählten Track als musikalischen Stil verwenden.'],
  sl: ['Referenca sloga', 'Uporabi slog besedila', 'Referenca ni na voljo', 'Izbrani posnetek uporabi kot glasbeni slog.'],
};

export const magentaTitle = (language: string) => (labels[language as keyof typeof labels] ?? labels.en)[0];

export function MagentaFields({ value, onChange, tracks, controlClassName }: {
  value: MagentaOptions;
  onChange: (value: MagentaOptions) => void;
  tracks: readonly MagentaReferenceTrack[];
  controlClassName?: string;
}) {
  const { language } = useI18n();
  const [label, textMode, unavailable, audioMode] = labels[language] ?? labels.en;
  const reference = value.reference_song_id ?? '';
  const missing = Boolean(reference) && !tracks.some(track => track.id === reference);

  return <div className="grid gap-1 text-xs text-zinc-700 dark:text-zinc-300">
    <SoundSource place="magenta" label={label} showLabel={false} none={textMode} missing={unavailable}
      value={reference ? { songId: reference, title: '', origin: 'library' } : null}
      onChange={pick => onChange(pick ? { reference_song_id: pick.songId } : {})} />
    {reference && !missing && <span className="text-zinc-500 dark:text-zinc-400">{audioMode}</span>}
  </div>;
}
