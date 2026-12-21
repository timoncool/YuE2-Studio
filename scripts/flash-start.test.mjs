import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { renderFlashStart } from './flash-start.mjs';

const repo = 'https://github.com/timoncool/YuE2-Studio';
const training = 'guides/en/creating-music.md#hot-step-flash-lora';
const guide = 'guides/en/creating-music.md#ace-music-v1-flash';
const heading = '### ACE Music V1 Flash';
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');

for (const lang of ['en', 'ru', 'pt', 'hu', 'ko', 'ja', 'zh']) {
  const name = lang === 'en' ? 'README.md' : `README.${lang}.md`;
  test(name, () => {
    const source = readFileSync(new URL(`../${name}`, import.meta.url), 'utf8').replaceAll('\r', '');
    const html = renderFlashStart(source, name, repo, escape);
    assert.equal(renderFlashStart(source.replaceAll('\n', '\r\n'), name, repo, escape), html);
    assert.ok(html.startsWith('<h3 id="flash-start">ACE Music V1 Flash</h3>'));
    assert.deepEqual(Array.from(html.matchAll(/<a href="([^"]+)">/g), match => match[1]),
      [training, guide].map(path => `${repo}/blob/main/${path}`));
    const expectedParagraphs = lang === 'en' ? 6 : 7;
    assert.equal(html.split('<p>').length - 1, expectedParagraphs);
    const paragraphs = Array.from(html.matchAll(/<p>(.*?)<\/p>/gs), match => match[1]);
    assert.equal(paragraphs.length, expectedParagraphs);
    assert.equal(html.split('<ul>').length - 1, lang === 'en' ? 1 : 0);
    const king = paragraphs.at(-2);
    for (const term of ['King Balance', 'King Diverse', 'LoRA', 'ABC']) {
      assert.ok(king.includes(term), 'King paragraph missing ' + term);
    }
    assert.match(html, /\[Verse\].*\[Chorus\]/);
    assert.doesNotMatch(html, /\*\*|\]\(|RTX 4090/);
    if (lang === 'en') {
      assert.match(html, /<ul>\s*<li><strong>acemusic.cpp<\/strong>/);
      assert.deepEqual(Array.from(html.matchAll(/<li><strong>([^<]+)<\/strong>/g), match => match[1]),
        ['acemusic.cpp', 'HOT-Step-CPP', 'audio.cpp']);
      assert.match(html, /<\/li>\s*<\/ul>/);
    }
    const blocks = source.split(heading + '\n\n')[1].split('\n\n').slice(0, 7);
    const plain = blocks.join('\n').replace(/^- /gm, '').replaceAll('\n', ' ')
      .replaceAll('**', '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    assert.equal(html.split('</h3>')[1].replace(/<[^>]+>/g, '').trim().replace(/\s+/g, ' '), escape(plain));
  });
}

const source = `${heading}

<img> **"A&B"** [<LoRA>](${training}) after

[Flash & more](${guide})

outside

### ACE Music V1 Flash · RTX 4090
[Flash](${guide})`;
const render = input => renderFlashStart(input, 'fixture.md', repo, escape);

test('escapes text, emphasis and labels and stops at the guide paragraph', () => {
  const html = render(source);
  assert.ok(html.includes('&lt;img&gt; <strong>&quot;A&amp;B&quot;</strong>'));
  assert.ok(html.includes('>&lt;LoRA&gt;</a> after'));
  assert.ok(html.endsWith('>Flash &amp; more</a></p>'));
});

test('rejects missing heading, incomplete section and missing or substituted links', () => {
  for (const input of [
    source.replace(heading, ''),
    source.replace('[Flash & more]', '## Next\n\n[Flash & more]'),
    source.replace(training, 'javascript:alert(1)'),
    source.replace(guide, 'https://example.org'),
    source.replace('[<LoRA>]', '![<LoRA>]'),
    source.replace('[Flash & more]', '![Flash & more]'),
    source.replace(`[<LoRA>](${training})`, ''),
    source.replace(`[Flash & more](${guide})`, ''),
    source.replace('after', '[extra](https://example.org)'),
  ]) assert.throws(() => render(input), /Flash.*fixture\.md/);
});
