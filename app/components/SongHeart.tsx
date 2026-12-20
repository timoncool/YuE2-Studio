import React from 'react';
import { HeartRating, type HeartRatingProps } from './kit/HeartRating';
import { useI18n } from '../context/I18nContext';
import type { Song } from '../types';

export const canRateSong = (song: Song) =>
  Boolean(song.id?.trim()) && !song.id.startsWith('upload_') &&
  !song.isGenerating && song.stage !== 'cancelled' && song.stage !== 'failed' &&
  song.failureCode !== 'paid_audio_pending' && song.failureCode !== 'paid_audio_in_memory';

export type SongHeartProps = Omit<HeartRatingProps, 'labels'>;

/** The song's heart with the studio's words: one place that names its labels for every screen. */
export const SongHeart: React.FC<SongHeartProps> = props => {
  const { t } = useI18n();
  const labels = {
    like: t('like'),
    liked: t('like'),
    unlike: t('ratingRemoveLike'),
    level: (rating: number) => t('ratingLevel').replace('{n}', String(rating)),
  };
  return <HeartRating {...props} labels={labels} />;
};
