import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const { adapters } = JSON.parse(readFileSync(new URL('../config/adapter-catalog.json', import.meta.url), 'utf8'));
const { models } = JSON.parse(readFileSync(new URL('../config/community-models.json', import.meta.url), 'utf8'));
const locales = ['en', 'ru', 'zh', 'ja', 'ko', 'pt', 'hu', 'de', 'sl'];
const ruach = adapters.filter(adapter => adapter.id.startsWith('yue2-ruach-'));

for (const locale of locales) {
  test(`${locale}: bundled cards have names, descriptions and trigger advice`, () => {
    assert.ok(models.length > 0);
    assert.ok(adapters.some(adapter => adapter.id === 'yue2-arabic-instrumental'));
    for (const { id, name } of [...models, ...adapters]) {
      assert.match(name[locale], /\S/, id);
    }
    for (const { id, description, trigger } of adapters) {
      assert.match(description[locale], /\S/, id);
      assert.doesNotMatch(description[locale], /CC BY-NC/i, id);
      if (trigger && description.en.includes(trigger)) {
        assert.ok(description[locale].includes(trigger), id);
      }
    }
    const jpop = adapters.find(adapter => adapter.id === 'yue2-jpop-t4');
    assert.equal(jpop.trigger, 'jpstyle26');
    assert.match(jpop.description[locale], /jpstyle26/);
    const ethio = adapters.find(adapter => adapter.id === 'yue2-ethio-music');
    assert.match(ethio.description[locale], /ABC/);
    for (const { id, description } of ruach) {
      assert.match(description[locale], /YuE2 3B.*IRAE/i, id);
    }
  });
}

test('README Models section gives shared non-commercial terms for all ten adapters', () => {
  assert.equal(ruach.length, 8);
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const section = readme.split('## Models')[1].split('## What it needs')[0];
  assert.ok(section.includes('[eight experimental Ruach adapters](https://huggingface.co/goldhub/Ruach_Studio_LoRAs)'));
  const notice = section.split(/\r?\n\r?\n/).find(paragraph => paragraph.includes('CC BY-NC 4.0'));
  assert.match(notice, /eight Ruach adapters/);
  assert.ok(notice.includes('[J-pop T4](https://huggingface.co/storagejuju/yue2-jpop-t4-lora)'));
  assert.ok(notice.includes('[Ethio Music](https://huggingface.co/Behailut/Ethio-Music-YuE2)'));
  assert.match(notice, /non-commercial use only/);
});
