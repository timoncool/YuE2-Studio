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

  // The “Why it matters” and thank-you copy from the studio donation page.
  it.each([
    [en, 'Without support, the apps won\'t vanish overnight, but they\'ll slowly fade: fewer updates, bugs that linger, new models arriving late. With support, it\'s the other way round.', 'Thank you. Every star, every share and every dollar keeps this going.'],
    [ru, 'Без поддержки программы не исчезнут за один день, но начнут гаснуть: обновления реже, баги висят дольше, новые модели приходят с опозданием. С поддержкой всё наоборот.', 'Спасибо. Каждая звезда, каждый репост и каждый доллар помогают этому продолжаться.'],
    [zh, '没有支持，这些应用不会一夜之间消失，但会慢慢黯淡下去：更新变少，bug 迟迟修不好，新模型也来得更晚。有了支持，情况就正好相反。', '谢谢。每一个 star、每一次分享、每一美元，都让这一切得以继续。'],
    [ja, '支援がなくても、アプリが一晩で消えることはありません。でも、少しずつ勢いを失っていきます。アップデートは減り、バグは長く残り、新しいモデルへの対応も遅れます。支援があれば、その逆です。', 'ありがとうございます。一つひとつのスター、シェア、そして 1 ドルが、この活動を続ける力になっています。'],
    [ko, '후원이 없어도 앱이 하루아침에 사라지지는 않지만, 서서히 힘을 잃어 갈 겁니다. 업데이트는 뜸해지고, 버그는 오래 남고, 새 모델은 늦게 들어옵니다. 후원이 있으면 그 반대입니다.', '감사합니다. 스타 하나, 공유 한 번, 1달러 하나하나가 이 일을 계속 이어 가게 합니다.'],
    [pt, 'Sem apoio, os aplicativos não vão sumir da noite para o dia, mas vão se apagando aos poucos: menos atualizações, bugs que demoram a ser corrigidos, modelos novos chegando com atraso. Com apoio, acontece o contrário.', 'Obrigado. Cada estrela, cada compartilhamento e cada dólar mantêm tudo isso vivo.'],
  ] as const)('renders the explanation, payment links and thanks in order', async (strings, why, thanks) => {
    windowLanguage.strings = strings;
    await show(<SupportAuthor donatePage={DONATE_PAGE} />);
    const choices = host.querySelectorAll('.grid > a');
    const [intro, firstCard, secondCard, allMethods, closing] = host.querySelectorAll('p, a');
    expect(host.querySelectorAll('p, a')).toHaveLength(5);
    expect(intro.tagName).toBe('P');
    expect(intro.textContent).toBe(why);
    expect([firstCard, secondCard]).toEqual([...choices]);
    expect(allMethods.tagName).toBe('A');
    expect(allMethods.textContent).toBe(strings.supportPageButton);
    expect(closing.tagName).toBe('P');
    expect(closing.textContent).toBe(thanks);
    expect(choices[0].textContent).toContain(strings.supportAnyCountryMethods);
    expect(choices[0].textContent).toContain('RUB · USD · EUR');
    expect(choices[1].textContent).toContain(strings.supportCisMethods);
    for (const currency of ['USD', 'EUR', 'RUB']) expect(choices[1].textContent).toContain(currency);
    expect(host.querySelector('details, [hidden], [aria-expanded]')).toBeNull();
  });

  it.each([
    ['en', 'One-time donation'], ['ru', 'Разовый донат'], ['zh', '一次性捐助'],
    ['ja', '一回限りの寄付'], ['ko', '일회성 후원'], ['pt', 'Doação única'],
    ['hu', 'Egyszeri támogatás'], ['de', 'Einmalige Spende'],
  ])('labels the direct checkout as one-time in %s', async (language, label) => {
    windowLanguage.current = language;
    await show(<SupportAuthor donatePage={DONATE_PAGE} />);
    expect(host.querySelector('a[href*="currency=USD"]')?.textContent).toContain(label);
  });

  it('offers two payment choices by region and a text link to all ways to support', async () => {
    await show(<SupportAuthor donatePage={DONATE_PAGE} />);
    const links = [...host.querySelectorAll('a')];
    expect(links.map(link => link.getAttribute('href'))).toEqual([
      'https://app.lava.top/products/b2b5622d-76aa-4f3f-a551-863974877dc5/46fa7e6f-7a34-4c7c-b171-fab47d03eae0?currency=USD',
      'https://boosty.to/neuro_art',
      `${DONATE_PAGE}?from=app&lang=en`,
    ]);
    const choices = [...host.querySelectorAll('.grid > a')];
    expect(choices).toEqual(links.slice(0, 2));
    expect(choices.map(choice => [...choice.querySelectorAll(':scope > span > span')].map(span => span.textContent))).toEqual([
      ['supportAnyCountry', 'One-time donation', 'RUB · USD · EUR', 'supportAnyCountryMethods'],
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
