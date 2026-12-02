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

  it('keeps the author introduction and the link label', () => {
    expect(ru.aboutAuthorLede).toBe('Я делаю приложения, которые работают на вашем компьютере: музыка, озвучка, голос и не только. Весь исходный код открыт.');
    expect(ru.supportPageButton).toBe('Все способы поддержки с инструкциями');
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

  // cost_life from studio-hub/site/donate/body.html.
  it.each([
    [en, 'I have no other job: all my time goes into this. So every dollar really helps. If you can, please chip in.'],
    [ru, 'Другой работы у меня нет: всё время уходит на это. Так что каждый доллар правда помогает. Если есть возможность — поддержите.'],
    [zh, '我没有别的工作，所有时间都投入在这里。所以每一美元都真的有帮助。如果你方便的话，请支持一下。'],
    [ja, 'ほかに仕事はしておらず、すべての時間をこの活動に注いでいます。だからこそ、1 ドルでも本当に助かります。もし余裕があれば、ご支援をお願いします。'],
    [ko, '저는 다른 직업이 없고, 모든 시간을 여기에 쏟고 있습니다. 그래서 1달러 하나하나가 정말 큰 도움이 됩니다. 여유가 되신다면 조금이라도 보태 주세요.'],
    [pt, 'Não tenho outro emprego: todo o meu tempo vai para isso. Então cada dólar ajuda de verdade. Se puder, dê uma força.'],
  ] as const)('renders the donation-page paragraph and both payment method lists', async (strings, expected) => {
    windowLanguage.strings = strings;
    await show(<SupportAuthor donatePage={DONATE_PAGE} />);
    const paragraphs = [...host.querySelectorAll('p')].map(p => p.textContent);
    expect(paragraphs).toEqual([expected]);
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
