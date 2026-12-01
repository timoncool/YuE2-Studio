import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const windowLanguage = vi.hoisted(() => ({ current: 'en' }));
vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key, language: windowLanguage.current }) }));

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
});

async function show(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<>{node}</>));
}

const WALLET_ADDRESSES = ['TQST9Lp2TjK6FiVkn4fwfGUee7NmkxEE7C', '1E7dHL22RpyhJGVpcvKdbyZgksSYkYeEBC', '0xb5db65adf478983186d4897ba92fe2c25c594a0c'];
const SUPPORT_KEYS = ['supportAnyCountry', 'supportAnyCountryDetail', 'supportCis', 'supportCisDetail', 'supportPageButton'] as const;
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
    expect(ru.supportLine).toBe('Всё здесь бесплатно. Донаты оплачивают время, которое на это уходит.');
    expect(ru.supportPageButton).toBe('Все способы поддержки с инструкциями');
    const free = [[en, /\bfree\b/gi], [ru, /бесплатн/gi], [zh, /免费/g], [ja, /無料/g], [ko, /무료/g]] as const;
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
    expect(choices.map(choice => [...choice.querySelectorAll('span > span')].map(span => span.textContent))).toEqual([
      ['supportAnyCountry', 'supportAnyCountryDetail'],
      ['supportCis', 'supportCisDetail'],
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
