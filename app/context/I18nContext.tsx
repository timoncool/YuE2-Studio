import React, { createContext, useContext, useEffect, useState, ReactNode } from 'react';
import { translations, Language, LANGUAGE_NAMES, TranslationKey } from '../i18n/translations';
import { ruFixPlayerDj } from '../i18n/ruFixPlayerDj';

interface I18nContextType {
  language: Language;
  setLanguage: (lang: Language) => void;
  t: (key: TranslationKey) => string;
  /** "1 song", "3 песни", "61 песня": the form each language asks for. */
  songCount: (count: number) => string;
}

// One context object for the life of the page: when a strings file changes in
// development, this module is evaluated again, and a second context would leave
// every consumer outside the provider that is already mounted.
const I18nContext: React.Context<I18nContextType | undefined> =
  import.meta.hot?.data.i18nContext ?? createContext<I18nContextType | undefined>(undefined);
if (import.meta.hot) import.meta.hot.data.i18nContext = I18nContext;

export const I18nProvider: React.FC<{
  children: ReactNode;
  documentTitleKey?: 'studioWindowTitle' | 'vizTitle';
}> = ({ children, documentTitleKey = 'studioWindowTitle' }) => {
  const [language, setLanguage] = useState<Language>(() => {
    const stored = localStorage.getItem('language') as Language;
    if (stored && stored in LANGUAGE_NAMES) return stored;
    if (typeof navigator !== 'undefined' && navigator.language?.startsWith('ru')) return 'ru';
    if (typeof navigator !== 'undefined' && navigator.language?.startsWith('pt')) return 'pt';
    return 'en';
  });

  useEffect(() => {
    document.title = documentTitleKey === 'studioWindowTitle'
      ? ruFixPlayerDj[language].studioWindowTitle
      : translations[language][documentTitleKey] || documentTitleKey;
    document.documentElement.lang = language;
  }, [language, documentTitleKey]);

  const handleSetLanguage = (lang: Language) => {
    setLanguage(lang);
    localStorage.setItem('language', lang);
  };

  const t = (key: TranslationKey): string => {
    return translations[language][key] || key;
  };

  const songCount = (count: number): string =>
    t(`songCount_${new Intl.PluralRules(language).select(count)}` as TranslationKey).replace('{count}', String(count));

  return (
    <I18nContext.Provider value={{ language, setLanguage: handleSetLanguage, t, songCount }}>
      {children}
    </I18nContext.Provider>
  );
};

export const useI18n = () => {
  const context = useContext(I18nContext);
  if (!context) {
    throw new Error('useI18n must be used within I18nProvider');
  }
  return context;
};
