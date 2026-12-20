import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const profile = 'https://app.lava.top/timoncool';
const checkout = 'https://app.lava.top/products/b2b5622d-76aa-4f3f-a551-863974877dc5/46fa7e6f-7a34-4c7c-b171-fab47d03eae0?currency=USD';
const costs = {
  en: ['a month', 'I use Codex to fix bugs, test updates and add new features to the studios.'],
  ru: ['в месяц', 'В Codex я исправляю ошибки, тестирую обновления и добавляю новые функции в студии.'],
  zh: ['/月', '我用 Codex 修复错误、测试更新，并为各个工作室添加新功能。'],
  ja: ['/月', 'Codex を使ってバグを修正し、アップデートをテストし、各スタジオに新機能を追加しています。'],
  ko: ['/월', 'Codex로 버그를 수정하고 업데이트를 테스트하며 각 스튜디오에 새 기능을 추가합니다.'],
  pt: ['por mês', 'Uso o Codex para corrigir bugs, testar atualizações e adicionar novos recursos aos estúdios.'],
  es: ['al mes', 'Uso Codex para corregir errores, probar actualizaciones y añadir nuevas funciones a los estudios.'],
  fr: ['par mois', 'J’utilise Codex pour corriger les bugs, tester les mises à jour et ajouter de nouvelles fonctionnalités aux studios.'],
};

function replaceOnce(source, pattern, replacement, label) {
  const matches = [...source.matchAll(pattern)];
  if (matches.length !== 1) throw new Error(`Expected one ${label}, found ${matches.length}`);
  return source.replace(pattern, replacement);
}

const actions = {
  en: ['One-time donation', 'Monthly support'],
  ru: ['Разовый донат', 'Ежемесячная поддержка'],
  zh: ['一次性捐助', '每月支持'],
  ja: ['一回限りの寄付', '毎月の支援'],
  ko: ['일회성 후원', '월간 후원'],
  pt: ['Doação única', 'Apoio mensal'],
  es: ['Donación única', 'Apoyo mensual'],
  fr: ['Don ponctuel', 'Soutien mensuel'],
};

const lavaArtwork = {
  en: ['en-lava-button-7bb523e7.svg', 'en-lava-dd75a760.svg'],
  ru: ['ru-lava-button-0bfddc4f.svg', 'ru-lava-8877b21f.svg'],
  zh: ['zh-lava-button-2f0873f1.svg', 'zh-lava-2c1e20a5.svg'],
  ja: ['ja-lava-button-aa4e4f32.svg', 'ja-lava-f409c210.svg'],
  ko: ['ko-lava-button-f1e2b0d5.svg', 'ko-lava-a6814250.svg'],
  pt: ['pt-lava-button-cffa4f84.svg', 'pt-lava-9789127a.svg'],
  es: ['es-lava-button-82b8bb07.svg', 'es-lava-29bb6e72.svg'],
  fr: ['fr-lava-button-870df423.svg', 'fr-lava-d57413cd.svg'],
};

export function updateMarkdown(source, lang) {
  const locale = lang ?? 'en';
  const [card, compact] = lavaArtwork[locale];
  const buttons = /^<a href="([^"]+)"><img src="\.github\/donate\/([^"]+)" alt="([^"\r\n]+)" (width="450"|height="40")><\/a>(&nbsp;&nbsp;<a href="https:\/\/boosty\.to\/neuro_art"><img src="\.github\/donate\/([a-z]+)-boosty-button-[a-f0-9]{8}\.svg" alt="[^"\r\n]+" width="370"><\/a>)(\r?\n)(?:<br>([^\r\n]*)\r?\n)?<\/p>$/gm;
  const button = replaceOnce(source, buttons, (match, href, image, alt, size, boosty, boostyLocale, newline, existing) => {
    const expected = size === 'width="450"' ? card : compact;
    if (image !== expected || boostyLocale !== locale || (href !== profile && href !== checkout)) {
      throw new Error(`Unexpected Lava button: ${match}`);
    }
    const [once, monthly] = actions[locale];
    const links = `<a href="${checkout}">${once}</a> · <a href="${profile}?tabId=subscriptions">${monthly}</a>`;
    if (existing !== undefined && existing !== links) throw new Error('Unexpected Lava actions');
    const label = alt.replace(`${once} · ${monthly}.`, `${once}.`);
    if (!label.includes(`${once}.`) || label.includes(monthly)) throw new Error('Unexpected Lava label');
    const lava = `<a href="${checkout}"><img src=".github/donate/${card}" alt="${label}" width="450"></a>`;
    return lava + boosty + newline + '<br>' + links + newline + '</p>';
  }, 'Lava button');
  if (!lang) return button;

  const standalone = [...source.matchAll(/^<a href="([^"\r\n]+)"><img src="\.github\/donate\/([a-z]+-lava-[a-f0-9]{8}\.svg)" alt="[^"\r\n]+" height="40"><\/a>$/gm)];
  if (standalone.length !== 1 || standalone[0][1] !== checkout || standalone[0][2] !== compact) {
    throw new Error('Unexpected standalone Lava button');
  }

  const [month, description] = costs[lang];
  const line = `- ~~Claude Code~~ **Codex** — $500 ${month}. ${description}`;
  return replaceOnce(button, /^- (?:\*\*Claude Code|~~Claude Code~~).*$/gm, match => {
    const original = /^- \*\*Claude Code[^*\r\n]*Max 20×[^*\r\n]*\*\* — \$200 ([^.]+)\. .+$/.exec(match);
    if (match !== line && original?.[1] !== month) {
      throw new Error(`Unexpected ${lang} expense: ${match}`);
    }
    return line;
  }, `${lang} expense`);
}

const originalCard = '<span class="cname" data-i18n="cost_claude_h">Claude Code, Max 20× plan</span><span class="camt">$200 <span data-i18n="per_month">a month</span></span></div><p data-i18n="cost_claude">Claude Code</p>';
const updatedCard = `<span class="cname"><s style="font-weight:400;opacity:.8">Claude Code</s> Codex</span><span class="camt">$500 <span data-i18n="per_month">a month</span></span></div><p data-i18n="cost_claude">${costs.en[1]}</p>`;

export function updateHtml(source) {
  let html = replaceOnce(source, /<span class="cname"[^\r\n]*?<p data-i18n="cost_claude">[^<]*<\/p>/g, card => {
    if (card !== originalCard && card !== updatedCard) throw new Error('Unexpected expense card');
    return updatedCard;
  }, 'expense card');

  for (const [lang, [month, description]] of Object.entries(costs)) {
    const block = new RegExp(`^    ${lang}:\\{[\\s\\S]*?^    \\}`, 'gm');
    html = replaceOnce(html, block, dictionary => {
      const entry = `      cost_claude:${JSON.stringify(description)},`;
      const expense = /^      per_month:"([^"\r\n]+)",(\r?\n)(?:      cost_claude_h:"Claude Code[^"\r\n]*Max 20×[^"\r\n]*",\r?\n)?      cost_claude:"[^"\r\n]*",$/gm;
      return replaceOnce(dictionary, expense,
        (match, period, newline) => {
          if (period !== month || (!match.includes('cost_claude_h:') && !match.endsWith(entry))) {
            throw new Error(`Unexpected ${lang} expense translation`);
          }
          return `      per_month:"${month}",${newline}${entry}`;
        }, `${lang} expense translation`);
    }, `${lang} dictionary`);
  }
  if (html.includes('cost_claude_h') || html.match(/cost_claude:/g)?.length !== 8) {
    throw new Error('Unexpected expense keys');
  }
  return html;
}

export function applyUmsDonate(root) {
  const files = [
    ['docs/donate.html', updateHtml],
    ['README.md', source => updateMarkdown(source)],
    ...Object.keys(costs).map(lang => [
      lang === 'en' ? 'DONATE.md' : `DONATE.${lang}.md`,
      source => updateMarkdown(source, lang),
    ]),
  ];
  const changes = files.map(([name, transform]) => {
    const path = join(root, name);
    const source = readFileSync(path, 'utf8');
    return { path, source, result: transform(source) };
  });
  for (const { path, source, result } of changes) {
    if (source !== result) writeFileSync(path, result, 'utf8');
  }
}
