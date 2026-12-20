import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { updateHtml, updateMarkdown } from './ums-donate.mjs';

const checkout = 'https://app.lava.top/products/b2b5622d-76aa-4f3f-a551-863974877dc5/46fa7e6f-7a34-4c7c-b171-fab47d03eae0?currency=USD';
const profile = 'https://app.lava.top/timoncool';
const locales = {
  en: ['a month', 'I use Codex to fix bugs'],
  ru: ['в месяц', 'В Codex я исправляю ошибки, тестирую обновления и добавляю новые функции в студии.'],
  zh: ['/月', '我用 Codex 修复错误'],
  ja: ['/月', 'Codex を使ってバグを修正'],
  ko: ['/월', 'Codex로 버그를 수정'],
  pt: ['por mês', 'Uso o Codex para corrigir bugs'],
  es: ['al mes', 'Uso Codex para corregir errores'],
  fr: ['par mois', 'J’utilise Codex pour corriger les bugs'],
};
const html = readFileSync(new URL('../docs/donate.html', import.meta.url), 'utf8');

test('converts the shared expense template without changing adjacent markup or line endings', () => {
  const original = '<span class="cname" data-i18n="cost_claude_h">Claude Code, Max 20× plan</span><span class="camt">$200 <span data-i18n="per_month">a month</span></span></div><p data-i18n="cost_claude">Claude Code</p>';
  const template = html.replace(/<span class="cname">.*?<p data-i18n="cost_claude">.*?<\/p>/, original)
    .replace(/^(      )cost_claude:".*",$/gm, '$1cost_claude_h:"Claude Code, Max 20× plan",\n$1cost_claude:"Old account text",')
    .replace(/\r?\n/g, '\r\n');
  assert.ok(template.includes(original));
  const result = updateHtml(template);
  assert.equal(result, html.replace(/\r?\n/g, '\r\n'));
  assert.equal(updateHtml(result), result);
  assert.equal(updateHtml(html), html);
  assert.doesNotMatch(html, /cost_claude_h|Max 20×/);
  assert.match(html, /<s style="font-weight:400;opacity:\.8">Claude Code<\/s> Codex<\/span><span class="camt">\$500 <span data-i18n="per_month">a month<\/span>/);
  assert.throws(() => updateHtml(template.replace('$200', '$300')), /expense card/);
  assert.throws(() => updateHtml(template.replace('    ru:{', '    xx:{')), /ru dictionary/);
});

function checkButtons(page, language) {
  const lang = language ?? 'en';
  const labels = {
    en: ['One-time donation', 'Monthly support'],
    ru: ['Разовый донат', 'Ежемесячная поддержка'],
    zh: ['一次性捐助', '每月支持'],
    ja: ['一回限りの寄付', '毎月の支援'],
    ko: ['일회성 후원', '월간 후원'],
    pt: ['Doação única', 'Apoio mensal'],
    es: ['Donación única', 'Apoyo mensual'],
    fr: ['Don ponctuel', 'Soutien mensuel'],
  };
  const [once, monthly] = labels[lang];
  const links = `<br><a href="${checkout}">${once}</a> · <a href="${profile}?tabId=subscriptions">${monthly}</a>`;
  const lines = page.split(/\r?\n/);
  const index = lines.findIndex(line => line.includes(`/donate/${lang}-lava-`));
  assert.ok(index >= 0);
  const pair = lines[index].split('&nbsp;&nbsp;');
  assert.equal(pair.length, 2);
  const [first, second] = pair;
  function cardHeight(anchor, provider, href, width) {
    const image = anchor.match(/^<a href="([^"]+)"><img src="([^"]+)" alt="[^"]+" width="(\d+)"><\/a>$/);
    assert.ok(image);
    assert.equal(image[1], href);
    assert.ok(image[2].startsWith(`.github/donate/${lang}-${provider}-button-`));
    assert.equal(Number(image[3]), width);
    const svg = readFileSync(new URL('../' + image[2], import.meta.url), 'utf8');
    const dimensions = svg.match(/<svg [^>]*width="(\d+)" height="(\d+)"/);
    assert.ok(dimensions);
    assert.equal(Number(dimensions[1]), width);
    return Number(dimensions[2]);
  }
  const height = cardHeight(first, 'lava', checkout, 450);
  assert.equal(height, cardHeight(second, 'boosty', 'https://boosty.to/neuro_art', 370));
  assert.ok(height >= 141 && height <= 150);
  assert.ok(first.includes(`${once}. Visa`));
  assert.ok(!first.includes(monthly));
  assert.equal(lines[index + 1], '</p>');
  const newline = page.includes('\r\n') ? '\r\n' : '\n';
  const withLinks = page.replace(lines[index], lines[index] + newline + links);
  assert.equal(updateMarkdown(withLinks, language), page);
  const tampered = withLinks.replace(links, links.replace('tabId=subscriptions', 'tabId=unknown'));
  assert.throws(() => updateMarkdown(tampered, language), /Lava actions/);
  const donate = language ? page : readFileSync(new URL('../DONATE.md', import.meta.url), 'utf8');
  const compact = donate.match(/^<a href="([^"]+)"><img src="(\.github\/donate\/[a-z]+-lava-[a-f0-9]{8}\.svg)" alt="[^"]+" height="40"><\/a>$/m);
  assert.ok(compact);
  assert.equal(compact[1], checkout);
  if (language) {
    const redirected = page.replace(compact[0], compact[0].replace(checkout, 'https://example.invalid/payment'));
    assert.throws(() => updateMarkdown(redirected, language), /standalone Lava button/);
    assert.throws(() => updateMarkdown(page.replace(compact[0], ''), language), /standalone Lava button/);
  }
  assert.ok(compact[2].startsWith(`.github/donate/${lang}-lava-`));
  const small = first.replace(/src="[^"]+"/, `src="${compact[2]}"`).replace('width="450"', 'height="40"');
  const broken = page.replace(first, small).replace(/\r?\n/g, '\r\n');
  assert.equal(updateMarkdown(broken, language), page.replace(/\r?\n/g, '\r\n'));
  assert.equal(updateMarkdown(page, language), page);
  assert.throws(() => updateMarkdown(page.replace(checkout, checkout.replace('USD', 'EUR')), language), /Lava button/);
  assert.throws(() => updateMarkdown(page.replace('boosty.to/neuro_art', 'boosty.to/unknown'), language), /Lava button/);
  const original = first.replace(checkout, profile)
    .replace(`${once}. Visa`, `${once} · ${monthly}. Visa`);
  return page.replace(first, original);
}

test('README shows the support cards without duplicate text links', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const template = checkButtons(readme);
  assert.equal(updateMarkdown(template), readme);
});

for (const [lang, [month, prefix]] of Object.entries(locales)) {
  test(`${lang}: monthly expense matches the page and only the main button changes destination`, () => {
    const filename = lang === 'en' ? 'DONATE.md' : `DONATE.${lang}.md`;
    const page = readFileSync(new URL('../' + filename, import.meta.url), 'utf8');
    const dictionary = html.split(`    ${lang}:{`)[1].split('    }')[0];
    const description = dictionary.match(/cost_claude:"([^"]+)",/)[1];
    assert.ok(description.startsWith(prefix));
    assert.ok(dictionary.includes(`per_month:"${month}"`));
    if (lang === 'en') assert.ok(html.includes(`<p data-i18n="cost_claude">${description}</p>`));
    const expense = `- ~~Claude Code~~ **Codex** — $500 ${month}. ${description}`;
    assert.ok(page.includes(expense));
    assert.doesNotMatch(page, /Max 20×|\$200/);
    assert.ok(page.includes(`href="${profile}?tabId=subscriptions"><img src=".github/donate/${lang}-lavasub-`));
    assert.ok(page.includes('href="https://boosty.to/neuro_art"'));
    for (const currency of ['EUR', 'RUB']) assert.ok(page.includes(checkout.replace('USD', currency)));

    const template = checkButtons(page, lang)
      .replace(expense, `- **Claude Code, Max 20× plan** — $200 ${month}. Old account text.`);
    assert.equal(updateMarkdown(template, lang), page);
    assert.throws(() => updateMarkdown(template.replace(profile, profile + '?tabId=subscriptions'), lang), /Lava button/);
    assert.throws(() => updateMarkdown(template.replace('$200', '$300'), lang), /expense/);
  });
}
