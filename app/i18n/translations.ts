import { en } from './en';
import { zh } from './zh';
import { ja } from './ja';
import { ko } from './ko';
import { ru } from './ru';
import { pt } from './pt';
import { hu } from './hu';
import { de } from './de';
import { sl } from './sl';
import { yue2 } from './yue2';
import { adapterStrings } from './adapters';
import { processingStrings } from './processing';
import { trainingStrings } from './training';
import { hubStrings } from './hub';
import { scoreStrings } from './score';
import { midiEditorStrings } from './midiEditor';
import { noticeStrings } from './notices';
import { shellStrings } from './shell';
import { exportStrings } from './exportDialog';
import { stemMixerStrings } from './stemMixer';
import { deformerStemStrings } from './deformerStems';
import { modelStorageStrings } from './modelStorage';
import { rebackStrings } from './reback';
import { aceStrings } from './ace';
import { acePt } from './acePt';

export type Language = 'en' | 'zh' | 'ja' | 'ko' | 'ru' | 'pt' | 'hu' | 'de' | 'sl';

/** Each window language by its own name, the same in every language, so a reader finds theirs in any window. */
export const LANGUAGE_NAMES: Record<Language, string> = {
  ru: 'Русский',
  en: 'English',
  zh: '简体中文',
  ja: '日本語',
  ko: '한국어',
  pt: 'Português',
  hu: 'Magyar',
  de: 'Deutsch',
  sl: 'Slovenščina',
};

const enAll = { ...aceStrings.en, ...en, ...yue2.en, ...adapterStrings.en, ...processingStrings.en, ...trainingStrings.en, ...hubStrings.en, ...scoreStrings.en, ...midiEditorStrings.en, ...noticeStrings.en, ...shellStrings.en, ...exportStrings.en, ...stemMixerStrings.en, ...modelStorageStrings.en, ...rebackStrings.en, ...deformerStemStrings('en') };

export type TranslationKey = keyof typeof enAll;

const huAll = { ...rebackStrings.hu, ...aceStrings.hu, ...hu, ...yue2.hu, ...adapterStrings.hu, ...processingStrings.hu, ...trainingStrings.hu, ...hubStrings.hu, ...scoreStrings.hu, ...midiEditorStrings.hu, ...noticeStrings.hu, ...shellStrings.hu, ...exportStrings.hu, ...stemMixerStrings.hu, ...modelStorageStrings.hu, ...deformerStemStrings('hu') } satisfies Record<TranslationKey, string>;

export const translations: Record<Language, Partial<Record<TranslationKey, string>>> & { hu: typeof huAll; de: typeof de; sl: typeof sl } = {
  en: enAll,
  zh: { ...aceStrings.zh, ...zh, ...yue2.zh, ...adapterStrings.zh, ...processingStrings.zh, ...trainingStrings.zh, ...hubStrings.zh, ...scoreStrings.zh, ...midiEditorStrings.zh, ...noticeStrings.zh, ...shellStrings.zh, ...exportStrings.zh, ...stemMixerStrings.zh, ...modelStorageStrings.zh, ...rebackStrings.zh, ...deformerStemStrings('zh') },
  ja: { ...aceStrings.ja, ...ja, ...yue2.ja, ...adapterStrings.ja, ...processingStrings.ja, ...trainingStrings.ja, ...hubStrings.ja, ...scoreStrings.ja, ...midiEditorStrings.ja, ...noticeStrings.ja, ...shellStrings.ja, ...exportStrings.ja, ...stemMixerStrings.ja, ...modelStorageStrings.ja, ...rebackStrings.ja, ...deformerStemStrings('ja') },
  ko: { ...aceStrings.ko, ...ko, ...yue2.ko, ...adapterStrings.ko, ...processingStrings.ko, ...trainingStrings.ko, ...hubStrings.ko, ...scoreStrings.ko, ...midiEditorStrings.ko, ...noticeStrings.ko, ...shellStrings.ko, ...exportStrings.ko, ...stemMixerStrings.ko, ...modelStorageStrings.ko, ...rebackStrings.ko, ...deformerStemStrings('ko') },
  ru: { ...aceStrings.ru, ...ru, ...yue2.ru, ...adapterStrings.ru, ...processingStrings.ru, ...trainingStrings.ru, ...hubStrings.ru, ...scoreStrings.ru, ...midiEditorStrings.ru, ...noticeStrings.ru, ...shellStrings.ru, ...exportStrings.ru, ...stemMixerStrings.ru, ...modelStorageStrings.ru, ...rebackStrings.ru, ...deformerStemStrings('ru') },
  // one file for the whole language: what it lacks is read in English, never as a bare key
  pt: { ...enAll, ...acePt, ...pt, ...exportStrings.pt, ...stemMixerStrings.pt, ...modelStorageStrings.pt, ...rebackStrings.pt, ...deformerStemStrings('pt') },
  hu: huAll,
  de,
  sl,
};
