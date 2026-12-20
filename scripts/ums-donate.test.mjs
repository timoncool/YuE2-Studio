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

function originalButtons(page, lang) {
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
  const [first] = lines[index].split('&nbsp;');
  const artwork = first.match(/src="(\.github\/donate\/[a-z]+-lava-[a-f0-9]{8}\.svg)"/);
  assert.ok(artwork);
  assert.ok(first.startsWith(`<a href="${checkout}">`));
  assert.ok(first.includes(`${once}. Visa`));
  assert.ok(!first.includes(monthly));
  const svg = readFileSync(new URL('../' + artwork[1], import.meta.url), 'utf8');
  assert.ok(!svg.includes(monthly));
  assert.equal(lines[index + 1], links);
  const newline = page.includes('\r\n') ? '\r\n' : '\n';
  const original = first.replace(checkout, profile)
    .replace(artwork[1], `.github/donate/${lang}-lava-button-12345678.svg`)
    .replace(`${once}. Visa`, `${once} · ${monthly}. Visa`)
    .replace('height="40"', 'width="450"');
  return page.replace(links + newline, '').replace(first, original);
}

test('README offers separate one-time and monthly actions below the artwork', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const english = readFileSync(new URL('../DONATE.md', import.meta.url), 'utf8');
  const template = originalButtons(readme, 'en');
  assert.equal(updateMarkdown(template, undefined, english), readme);
  assert.throws(() => updateMarkdown(template, undefined, ''), /one-time artwork/);
  assert.throws(() => updateMarkdown(readme.replace('tabId=subscriptions', 'tabId=unknown'), undefined, english), /Lava actions/);
  assert.equal(updateMarkdown(readme, undefined, english), readme);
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
    assert.ok(!page.includes('-lava-button-'));
    assert.ok(page.includes(`href="${profile}?tabId=subscriptions"`));
    assert.ok(page.includes('href="https://boosty.to/neuro_art"'));
    for (const currency of ['EUR', 'RUB']) assert.ok(page.includes(checkout.replace('USD', currency)));

    const template = originalButtons(page, lang)
      .replace(expense, `- **Claude Code, Max 20× plan** — $200 ${month}. Old account text.`);
    assert.equal(updateMarkdown(template, lang), page);
    assert.equal(updateMarkdown(page, lang), page);
    assert.throws(() => updateMarkdown(template.replace(profile, profile + '?tabId=subscriptions'), lang), /Lava button/);
    assert.throws(() => updateMarkdown(template.replace('$200', '$300'), lang), /expense/);
  });
}
