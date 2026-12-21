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

test('Flash instructions and comparison tables use the engine picker names', () => {
  const engines = ['acemusic.cpp', 'HOT-Step-CPP', 'audio.cpp'];
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const lines = readme.split(/\r?\n/);
  const heading = '### ACE Music V1 Flash';
  const start = lines.indexOf(heading);
  assert.notEqual(start, -1, 'README: missing exact heading ' + heading);
  assert.equal(start, lines.lastIndexOf(heading), 'README: duplicate heading ' + heading);
  const quickStart = lines.slice(start + 1).join('\n').split(/^ {0,3}#{1,6}(?:[ \t]|$)/m, 1)[0];
  assert.match(quickStart, /acemusic\.cpp.*ABC.*plan.*codes/i);
  assert.match(quickStart, /HOT-Step-CPP.*\[train a Flash LoRA on your own recordings\]\(guides\/en\/creating-music\.md#hot-step-flash-lora\) or use an existing adapter/);
  assert.match(quickStart, /audio\.cpp.*vocal language.*streaming.*Low VRAM/);
  assert.ok(quickStart.includes('[Flash guide](guides/en/creating-music.md#ace-music-v1-flash)'), 'README: missing Flash guide link in Flash instructions');
  assert.doesNotMatch(readme.split('## Screenshots')[0], /Serveurperso(?!\/YuE2-GGUF)|HOT-Step\b(?!-CPP)/);

  const benchmark = readme.split('### ACE Music V1 Flash · RTX 4090')[1].split('## Screenshots')[0];
  const rows = [...benchmark.matchAll(/^\| (\S+) (?:BF16|F16|Q8_0) \|/gm)];
  assert.deepEqual(rows.map(row => row[1]).sort(), [...engines, ...engines].sort());

  for (const guide of ['creating-music', 'models-and-runtimes', 'getting-started', 'automation-and-development']) {
    const text = readFileSync(new URL(`../guides/en/${guide}.md`, import.meta.url), 'utf8');
    const instructions = text.split(/^## (?:What you can do|What runs where|Drive it from an agent)/m)[0];
    assert.doesNotMatch(instructions, /^(?!### HOT-Step Flash LoRA).*?(?:Serveurperso|HOT-Step\b(?!-CPP))/m, guide);
    for (const engine of guide === 'getting-started' ? ['acemusic.cpp'] : engines) {
      assert.ok(instructions.includes(engine), `${guide}: ${engine}`);
    }
    if (guide === 'models-and-runtimes') {
      const comparison = [...instructions.matchAll(/^\| \*\*([^*]+)\*\* \|/gm)];
      assert.deepEqual(comparison.map(row => row[1]).sort(), [...engines].sort());
    }
  }
});

test('README credits the acemusic.cpp author and distinguishes Hissyfilter code and weight licenses', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.ok(readme.includes('[Serveurperso](https://github.com/ServeurpersoCom/acemusic.cpp)'));
  const notice = readme.split('### Model licenses')[1].split(/^- /m).find(item => item.includes('Hissyfilter'));
  assert.ok(notice.includes('https://huggingface.co/mcnameface/ACE-Music-v1-Flash-hissyfilter'));
  assert.match(notice, /by mcnameface/);
  assert.match(notice, /code.*Apache-2\.0/i);
  assert.match(notice, /weights.*ACE Music v1 Flash Community License Agreement/);
  assert.ok(notice.includes('https://huggingface.co/scragnog/ACE-Music-V1-Flash-GGUF/blob/8a6eb3204b38ac4929d7508afd66509e77cbbcf0/LICENSE'));
  assert.ok(notice.includes('Copyright (c) 2026 TimeDomain, Inc.'));
});
