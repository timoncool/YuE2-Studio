import React from 'react';
import { ExternalLink } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { FIELD_HINT_TEXT } from './kit/FieldLabel';
import { LinkChoice } from './kit/LinkChoice';

const oneTimeDonation = {
  en: 'One-time donation',
  ru: 'Разовый донат',
  zh: '一次性捐助',
  ja: '一回限りの寄付',
  ko: '일회성 후원',
  pt: 'Doação única',
  hu: 'Egyszeri támogatás',
  de: 'Einmalige Spende',
};

const supportOptions = [
  {
    href: 'https://app.lava.top/products/b2b5622d-76aa-4f3f-a551-863974877dc5/46fa7e6f-7a34-4c7c-b171-fab47d03eae0?currency=USD',
    title: 'supportAnyCountry',
    frequency: null,
    currencies: 'RUB · USD · EUR',
    methods: 'supportAnyCountryMethods',
  },
  {
    href: 'https://boosty.to/neuro_art',
    title: 'supportCis',
    frequency: 'supportCisDetail',
    currencies: null,
    methods: 'supportCisMethods',
  },
] as const;

const paymentBrands = /(Apple Pay|Diners Club|MB WAY|iDEAL \/ Wero|Visa \/ Mastercard)/;

export const SupportAuthor: React.FC<{ donatePage: string }> = ({ donatePage }) => {
  const { t, language } = useI18n();
  const page = new URL(donatePage);
  page.searchParams.set('from', 'app');
  page.searchParams.set('lang', language);
  return (
    <div className="@container">
      <p className={"mb-3 " + FIELD_HINT_TEXT}>{t('supportLine')}</p>
      <div className="grid gap-2.5 @min-[32rem]:grid-cols-2">
        {supportOptions.map(option => (
          <LinkChoice
            key={option.href}
            href={option.href}
            title={t(option.title)}
            variant="neutral"
            meta={<>
              <span className={"mt-1.5 block font-medium " + FIELD_HINT_TEXT}>
                {option.frequency ? t(option.frequency) : oneTimeDonation[language]}
              </span>
              {option.currencies && <span className={"block " + FIELD_HINT_TEXT}>{option.currencies}</span>}
            </>}
            detail={t(option.methods).split(paymentBrands).map((part, i) => i % 2
              ? <span key={part} className="whitespace-nowrap">{part}</span>
              : part)}
          />
        ))}
      </div>
      <div className="mt-1">
        <a
          href={page.href}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-9 items-center gap-1.5 rounded pr-2 text-xs font-medium text-zinc-700 underline decoration-zinc-400 underline-offset-4 hover:text-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-800 dark:text-zinc-300 dark:hover:text-white dark:focus-visible:outline-zinc-200 max-sm:min-h-11"
        >
          {t('supportPageButton')}
          <ExternalLink size={13} aria-hidden="true" />
        </a>
      </div>
      <p className={"mt-1 " + FIELD_HINT_TEXT}>{t('supportThanks')}</p>
    </div>
  );
};
