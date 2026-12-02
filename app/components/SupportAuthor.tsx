import React from 'react';
import { ExternalLink } from 'lucide-react';
import { useI18n } from '../context/I18nContext';

const supportOptions = [
  {
    href: 'https://app.lava.top/timoncool',
    title: 'supportAnyCountry',
    frequency: 'supportAnyCountryDetail',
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
      <p className="mb-3 text-sm leading-5">{t('supportLine')}</p>
      <div className="grid gap-2.5 @min-[32rem]:grid-cols-2">
        {supportOptions.map(option => (
          <a
            key={option.href}
            href={option.href}
            target="_blank"
            rel="noopener noreferrer"
            className="group flex min-w-0 items-start gap-3 rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-4 text-left text-zinc-900 hover:border-zinc-400 hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-800 dark:border-zinc-700 dark:bg-zinc-800/50 dark:text-zinc-100 dark:hover:border-zinc-500 dark:hover:bg-zinc-800 dark:focus-visible:outline-zinc-200"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-base font-semibold leading-5">{t(option.title)}</span>
              <span className="mt-1.5 block text-[13px] font-medium leading-5">{t(option.frequency)}</span>
              {option.currencies && <span className="block text-[13px] leading-5 text-zinc-600 dark:text-zinc-400">{option.currencies}</span>}
              <span className="mt-1 block text-[13px] leading-[1.45] text-zinc-600 dark:text-zinc-400">
                {t(option.methods).split(paymentBrands).map((part, i) => i % 2
                  ? <span key={part} className="whitespace-nowrap">{part}</span>
                  : part)}
              </span>
            </span>
            <ExternalLink size={15} className="mt-0.5 shrink-0 text-zinc-500 group-hover:text-zinc-900 dark:text-zinc-400 dark:group-hover:text-white" aria-hidden="true" />
          </a>
        ))}
      </div>
      <div className="mt-1">
        <a
          href={page.href}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-9 items-center gap-1.5 rounded pr-2 text-sm font-medium text-zinc-700 underline decoration-zinc-400 underline-offset-4 hover:text-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-800 dark:text-zinc-300 dark:hover:text-white dark:focus-visible:outline-zinc-200 max-sm:min-h-11"
        >
          {t('supportPageButton')}
          <ExternalLink size={13} aria-hidden="true" />
        </a>
      </div>
      <p className="mt-1 text-sm leading-5 text-zinc-600 dark:text-zinc-400">{t('supportThanks')}</p>
    </div>
  );
};
