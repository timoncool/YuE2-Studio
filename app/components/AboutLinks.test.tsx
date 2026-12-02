import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const windowLanguage = vi.hoisted(() => ({ current: 'en', strings: {} as Record<string, string> }));
vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => windowLanguage.strings[key] ?? key, language: windowLanguage.current }) }));

const { AuthorLinks, AUTHOR_LINKS, ABOUT_LINK } = await import('./AuthorLinks');
const { en } = await import('../i18n/en');
const { ru } = await import('../i18n/ru');
const { zh } = await import('../i18n/zh');
const { ja } = await import('../i18n/ja');
const { ko } = await import('../i18n/ko');
const { pt } = await import('../i18n/pt');
const { SupportAuthor } = await import('./SupportAuthor');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  windowLanguage.current = 'en';
  windowLanguage.strings = {};
});

async function show(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<>{node}</>));
}

const WALLET_ADDRESSES = ['TQST9Lp2TjK6FiVkn4fwfGUee7NmkxEE7C', '1E7dHL22RpyhJGVpcvKdbyZgksSYkYeEBC', '0xb5db65adf478983186d4897ba92fe2c25c594a0c'];
const SUPPORT_KEYS = ['supportAnyCountry', 'supportAnyCountryDetail', 'supportAnyCountryMethods', 'supportCis', 'supportCisDetail', 'supportCisMethods', 'supportPageButton'] as const;
const SERVICE_NAMES = /lava|boosty|dalink/i;
const DONATE_PAGE = 'https://timoncool.github.io/YuE2-Studio/donate.html';

describe('About: the author and support', () => {
  it('shows the author\'s links as buttons signed "Network · name", no neuro-cartel and no other studios', async () => {
    await show(<AuthorLinks />);
    const links = [...host.querySelectorAll('a')];
    expect(links.length).toBe(AUTHOR_LINKS.length);
    expect(host.querySelectorAll('li').length).toBe(0);
    for (const link of links) expect(link.className).toBe(ABOUT_LINK);
    expect(links.map(link => link.querySelector('span')?.textContent)).toEqual(['Telegram · @nerual_dreming', 'Telegram · @neuroport', 'X · @nerualdreming', 'GitHub · timoncool']);
    expect(host.innerHTML).not.toContain('artgeneration');
    expect(host.textContent).not.toContain('aboutLink');
    expect(host.innerHTML).not.toContain('neuro-cartel');
    expect(host.innerHTML).not.toMatch(/MiniMax|ACE-Step|studioFamily/);
    for (const icon of host.querySelectorAll('svg')) expect(icon.getAttribute('aria-hidden')).toBe('true');
  });

  it('has no explanation lines: no line on where what is, none on sending reports, none per link', () => {
    for (const strings of [en, ru, zh, ja, ko]) {
      expect(Object.keys(strings).filter(key => key.startsWith('aboutLink') || key === 'aboutReportLine' || key === 'aboutAuthorWhere')).toEqual([]);
    }
  });

  it('says "free" once on the whole page in every language and names no page in the text', () => {
    expect(ru.aboutAuthorLede).toBe('Я делаю приложения, которые работают на вашем компьютере: музыка, озвучка, голос и не только. Весь исходный код открыт.');
    expect(ru.supportLine).toBe('Музыку я люблю всю жизнь, а из инструментов освоил только варган. Мне хочется, чтобы любой мог сделать свою песню дома, без подписки. Поэтому студию я выкладываю бесплатно.\n\nЕсли она вам пригодилась, поддержите меня. На ваши донаты я оплачиваю инструменты для следующих версий. Всех обнял!');
    expect(ru.supportPageButton).toBe('Все способы поддержки с инструкциями');
    const free = [[en, /\bfree\b/gi], [ru, /бесплатн/gi], [zh, /免费/g], [ja, /無料/g], [ko, /무료/g], [pt, /gratuit/gi]] as const;
    for (const [strings, word] of free) {
      const page = [strings.localAIMusicGenerator, strings.problemTitle, strings.aboutAuthor, strings.aboutAuthorLede, strings.supportTheAuthor,
        strings.supportLine, ...SUPPORT_KEYS.map(key => strings[key])].join('\n');
      expect(page.match(word)?.length).toBe(1);
      expect(strings.supportLine).not.toMatch(/Apple Pay|[«“「]/);
    }
  });

  it('omits payment service names from the support copy in all six dictionaries', () => {
    for (const strings of [ru, en, zh, ja, ko, pt]) {
      for (const key of SUPPORT_KEYS) expect(strings[key]).not.toMatch(SERVICE_NAMES);
    }
  });

  it('keeps every payment method and currency from the author’s GitHub widget in all six languages', () => {
    const international = 'Visa · Mastercard · Apple Pay · PayPal · JCB · Diners Club · Discover · PIX · SEPA · iDEAL / Wero · Bancontact · MB WAY · ';
    for (const [strings, regional] of [
      [en, 'Visa / Mastercard from any country (USD, EUR) · RUB — Russian cards (Mir) · SBP · SberPay'],
      [ru, 'Visa / Mastercard из любой страны (USD, EUR) · RUB — карты РФ («Мир») · СБП · SberPay'],
      [zh, 'Visa / Mastercard，任何国家（美元 USD、欧元 EUR）· RUB：俄罗斯银行卡（Mir）· SBP · SberPay'],
      [ja, 'Visa / Mastercard（どの国からでも、USD・EUR）· RUB：ロシアのカード（Mir）· SBP · SberPay'],
      [ko, 'Visa / Mastercard 어느 나라에서나 (USD, EUR) · RUB — 러시아 카드 (Mir) · SBP · SberPay'],
      [pt, 'Visa / Mastercard de qualquer país (USD, EUR) · RUB — cartões russos (Mir) · SBP · SberPay'],
    ] as const) {
      expect(strings.supportAnyCountryMethods).toBe(international + (strings === ru ? '«Мир» · СБП' : 'Mir · SBP'));
      expect(strings.supportCisMethods).toBe(regional);
      for (const currency of ['USD', 'EUR', 'RUB']) expect(strings.supportCisMethods).toContain(currency);
    }
  });

  it.each([en, ru, zh, ja, ko, pt])('renders both full method lists inside their payment links', async strings => {
    windowLanguage.strings = strings;
    await show(<SupportAuthor donatePage={DONATE_PAGE} />);
    const paragraphs = [...host.querySelectorAll('p')].map(p => p.textContent);
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs.join('\n\n')).toBe(strings.supportLine);
    const choices = host.querySelectorAll('.grid > a');
    expect(choices[0].textContent).toContain(strings.supportAnyCountryMethods);
    expect(choices[0].textContent).toContain('RUB · USD · EUR');
    expect(choices[1].textContent).toContain(strings.supportCisMethods);
    for (const currency of ['USD', 'EUR', 'RUB']) expect(choices[1].textContent).toContain(currency);
    expect(host.querySelector('details, [hidden], [aria-expanded]')).toBeNull();
  });

  it('offers two payment choices by region and a text link to all ways to support', async () => {
    await show(<SupportAuthor donatePage={DONATE_PAGE} />);
    const links = [...host.querySelectorAll('a')];
    expect(links.map(link => link.getAttribute('href'))).toEqual([
      'https://app.lava.top/timoncool',
      'https://boosty.to/neuro_art',
      `${DONATE_PAGE}?from=app&lang=en`,
    ]);
    const choices = [...host.querySelectorAll('.grid > a')];
    expect(choices).toEqual(links.slice(0, 2));
    expect(choices.map(choice => [...choice.querySelectorAll(':scope > span > span')].map(span => span.textContent))).toEqual([
      ['supportAnyCountry', 'supportAnyCountryDetail', 'RUB · USD · EUR', 'supportAnyCountryMethods'],
      ['supportCis', 'supportCisDetail', 'supportCisMethods'],
    ]);
    expect(links[2].textContent).toBe('supportPageButton');
    expect(links[2].classList.contains('underline')).toBe(true);
    for (const link of links) {
      expect(link.target).toBe('_blank');
      expect(link.rel).toBe('noopener noreferrer');
      expect(link.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    }
    expect(host.textContent).not.toMatch(SERVICE_NAMES);
    for (const element of host.querySelectorAll('[aria-label], [title]')) {
      for (const attribute of ['aria-label', 'title']) {
        const value = element.getAttribute(attribute);
        if (value !== null) expect(value).not.toMatch(SERVICE_NAMES);
      }
    }
    for (const address of WALLET_ADDRESSES) expect(host.innerHTML).not.toContain(address);
    expect(host.querySelectorAll('code, [aria-expanded]').length).toBe(0);
    expect(host.textContent).not.toContain('allLinks');
  });

  it('passes the window language to the donation page', async () => {
    windowLanguage.current = 'ko';
    await show(<SupportAuthor donatePage={DONATE_PAGE} />);
    expect(host.querySelector('a[href*="donate.html"]')?.getAttribute('href')).toBe(`${DONATE_PAGE}?from=app&lang=ko`);
  });
});
