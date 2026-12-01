import React from 'react';
import { ExternalLink } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { LinkChoice } from './kit/LinkChoice';

export const SupportAuthor: React.FC<{ donatePage: string }> = ({ donatePage }) => {
  const { t, language } = useI18n();
  const page = new URL(donatePage);
  page.searchParams.set('from', 'app');
  page.searchParams.set('lang', language);
  return (
    <div className="@container">
      <div className="grid gap-2 @md:grid-cols-2">
        <LinkChoice
          href="https://app.lava.top/timoncool"
          title={t('supportAnyCountry')}
          detail={t('supportAnyCountryDetail')}
        />
        <LinkChoice
          href="https://boosty.to/neuro_art"
          title={t('supportCis')}
          detail={t('supportCisDetail')}
        />
      </div>
      <div className="mt-2">
        <a
          href={page.href}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs font-medium text-zinc-700 dark:text-zinc-200 underline underline-offset-2 hover:text-pink-500 max-sm:min-h-11 outline-none focus-visible:ring-2 focus-visible:ring-pink-500 rounded"
        >
          {t('supportPageButton')}
          <ExternalLink size={13} aria-hidden="true" />
        </a>
      </div>
    </div>
  );
};
