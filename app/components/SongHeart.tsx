import React from 'react';
import { HeartRating, type HeartRatingProps } from './kit/HeartRating';
import { useI18n } from '../context/I18nContext';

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
