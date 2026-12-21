import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { describe, expect, test, vi } from 'vitest';
import { MusicRecipeControls, RecipePicker } from '../components/MusicRecipeControls';
import type { Song } from '../types';
import { activeRecipeFields, groupRecipes, invalidFields, preferredRoute, preferredVariant, recipeFieldChange, recipeParameters, reuseRecipeInputs,
  songRecipe, type MusicRecipe, type RecipeProfile } from './musicRecipes';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));

function profile(id: string, engine: string, recipe: Partial<MusicRecipe> = {}): RecipeProfile {
  return {
    id, label: id, missing: [], total_bytes: 0, ready: false, installable: true,
    recipe: {
      title: 'Music', variant: id, family: 'family', engine_title: engine, lyrics: true, abc: false, adapters: false,
      min_seconds: 30, default_seconds: 120, max_seconds: 600, fields: [], ...recipe,
    },
  };
}

test('Flash keeps legacy route keys and displays only available variants and capabilities per engine', async () => {
  const flash = { family: 'ace_music', title: 'Flash' };
  const original = 'Serveurperso · acemusic.cpp';
  const serve = profile('serve', original, { ...flash, variant: 'Q8', default_for_family: true,
    presets: [{ label: { en: 'Serveurperso · Fast' }, parameters: {} }] });
  const hot = profile('hot', 'HOT-Step', { ...flash, variant: 'BF16', adapters: true });
  const audio = profile('audio', 'audio.cpp', { ...flash, variant: 'F16', abc: true });
  const hidden = profile('hidden', original, { ...flash, adapters: true, abc: true });
  const { routes } = groupRecipes([audio], [hot, { ...hot, id: 'duplicate' },
    { ...profile('Q4', 'HOT-Step', flash), ready: true, installable: false }],
    [serve, { ...hidden, installable: false }]).get('recipe:ace_music')!;
  const remembered = JSON.stringify(['acemusic-cpp', original]);
  expect(routes.map(route => route.label)).toEqual(['audio.cpp', 'HOT-Step', 'acemusic.cpp']);
  expect(routes[2].key).toBe(remembered);
  expect(preferredRoute(routes, remembered)).toBe(routes[2]);
  expect(preferredRoute(routes, JSON.stringify(['hotstep', 'HOT-Step']))).toBe(routes[1]);
  for (const engine_title of [original, 'Serveurperso']) {
    const recipe = { ...serve.recipe, engine_title };
    expect(songRecipe({ ditModel: 'acemusic-cpp', generationParams: { recipe } } as Song))
      .toEqual({ name: 'Flash · acemusic.cpp', label: 'Flash · Q8 · acemusic.cpp', recipe });
  }
  const controls = renderToStaticMarkup(createElement(MusicRecipeControls, {
    recipe: serve.recipe, draft: {}, adapters: [], invalid: [], control: '', onChange: vi.fn(), onRefresh: vi.fn(),
  }));
  expect(controls).toContain('acemusic.cpp · Fast');
  expect(serve.recipe.presets![0].label.en).toBe('Serveurperso · Fast');

  const host = document.createElement('div');
  const root = createRoot(host);
  const onSelect = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    await act(async () => root.render(createElement(RecipePicker, {
      routes, route: routes[2], selected: serve.id, onSelect, control: '',
    })));
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(buttons.map(button => [button.firstChild?.textContent, button.querySelector('span')?.textContent]))
      .toEqual([['audio.cpp', 'F16 · ABC'], ['HOT-Step-CPP', 'BF16 · Q4 · LoRA'], ['acemusic.cpp', 'Q8']]);
    expect(buttons[2].getAttribute('aria-checked')).toBe('true');
    for (const [index, button] of buttons.entries()) {
      await act(async () => button.click());
      expect(onSelect).toHaveBeenNthCalledWith(index + 1, routes[index]);
    }
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

test('non-Flash families show only engine names and retain variants and capabilities in profiles', () => {
  const audio = profile('Q8', 'Audio', { adapters: true });
  const hot = profile('F16', 'HOT-Step', { abc: true });
  const { routes } = groupRecipes([audio], [hot]).get('recipe:family')!;
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(createElement(RecipePicker, {
    routes, route: routes[0], selected: audio.id, onSelect: vi.fn(), control: '',
  }));
  const buttons = [...host.querySelectorAll('[role="radio"]')];
  expect(buttons.map(button => button.textContent)).toEqual(['Audio', 'HOT-Step']);
  for (const button of buttons) expect(button.querySelector('span')).toBeNull();
  expect(routes[0].profiles[0].recipe).toMatchObject({ variant: 'Q8', adapters: true, abc: false });
  expect(routes[1].profiles[0].recipe).toMatchObject({ variant: 'F16', adapters: false, abc: true });
});

test('Flash reuses auto_duration only between compatible variants and rejects conflicting render inputs', () => {
  const manual = profile('manual', 'HOT-Step', { family: 'ace_music', fields: [
    { key: 'plan', type: 'multiline', default: '', label: {} },
    { key: 'music_tokens', type: 'multiline', default: '', label: {} },
  ] }).recipe;
  const automatic: MusicRecipe = { ...manual, variant: 'Q8', fields: [
    ...manual.fields, { key: 'auto_duration', type: 'boolean', default: false, label: {} },
  ] };
  const draft = { auto_duration: true, plan: ' verse ', music_tokens: ' 1,2 ' };
  expect(recipeParameters(automatic).auto_duration).toBe(false);
  expect(invalidFields(automatic, recipeParameters(automatic, draft), []).map(field => field.key))
    .toEqual(['plan', 'music_tokens']);
  expect(invalidFields(automatic, { ...draft, auto_duration: false }, [])).toEqual([]);
  expect(invalidFields(automatic, recipeParameters(automatic, { ...draft, plan: '' }), []).map(field => field.key))
    .toEqual(['music_tokens']);
  expect(invalidFields(automatic, { auto_duration: true, plan: ' ', music_tokens: '\n' }, [])).toEqual([]);
  const variant = { ...automatic, variant: 'BF16' };
  expect(reuseRecipeInputs(variant, automatic, draft, '147', '0')).toEqual({
    duration_seconds: '147', seed: '0', parameters: { auto_duration: true },
  });
  for (const unsupported of [manual, { ...automatic, family: 'other' }]) {
    expect(recipeParameters(unsupported, draft)).not.toHaveProperty('auto_duration');
    expect(reuseRecipeInputs(unsupported, automatic, draft, '147', '0').parameters).toEqual({});
    expect(reuseRecipeInputs(automatic, unsupported, draft, '147', '0').parameters).toEqual({});
  }
});

test('Flash transfers only active manual duration choices supported by both profiles', () => {
  const legacy = profile('old', 'HOT-Step', { family: 'ace_music', fields: [
    { key: 'auto_duration', type: 'boolean', default: false, label: {} },
  ] }).recipe;
  const source: MusicRecipe = { ...legacy, fields: [...legacy.fields,
    { key: 'duration_mode', type: 'select', default: 'target', options: ['target', 'limit'],
      when: { auto_duration: false }, label: {} },
  ] };
  const target = { ...source, variant: 'Q8' };
  const limited = { ...target, fields: [legacy.fields[0], { ...source.fields[1], options: ['target'] }] };
  const other = { ...source, family: 'other' };
  const transfer = (to: MusicRecipe, from: MusicRecipe, duration_mode = 'limit', auto_duration = false) =>
    reuseRecipeInputs(to, from, { duration_mode, auto_duration }, '153', '0').parameters;
  for (const duration_mode of ['target', 'limit']) {
    expect(transfer(target, source, duration_mode)).toEqual({ auto_duration: false, duration_mode });
  }
  for (const incompatible of [legacy, limited, other]) {
    expect(transfer(incompatible, source)).not.toHaveProperty('duration_mode');
    expect(transfer(source, incompatible)).not.toHaveProperty('duration_mode');
  }
  expect(transfer(other, other)).not.toHaveProperty('duration_mode');
  expect(transfer(target, source, 'junk')).toEqual({ auto_duration: false });
  expect(transfer(target, source, 'limit', true)).toEqual({ auto_duration: true });
  expect(recipeParameters(source, { auto_duration: true, duration_mode: 'limit' })).toEqual({ auto_duration: true });
  expect(recipeParameters(legacy, { duration_mode: 'limit' })).toEqual({ auto_duration: false });
});

test('Flash re-render accepts recording codes with or without a plan and validates codes and tempo', () => {
  const { recipe } = profile('flash', 'acemusic-cpp', { family: 'ace_music', fields: [
    { key: 'bpm', type: 'integer', default: -1, min: -1, max: 300, label: {} },
    { key: 'music_tokens', type: 'multiline', default: '', label: {} },
    { key: 'plan', type: 'multiline', default: '', label: {} },
  ] });
  const defaults = recipeParameters(recipe);
  expect(defaults).toEqual({ bpm: -1, music_tokens: '', plan: '' });
  expect(invalidFields(recipe, defaults, [])).toEqual([]);
  const saved = { bpm: '120', music_tokens: '0, 32767' };
  for (const draft of [saved, { ...saved, plan: ' ' }, { ...saved, plan: 'Intro\nVerse' }]) {
    const parameters = recipeParameters(recipe, draft);
    expect(parameters).toEqual({ plan: '', ...draft, bpm: 120 });
    expect(invalidFields(recipe, parameters, [])).toEqual([]);
  }
  const limit = '1,'.repeat(14999) + '1';
  expect(invalidFields(recipe, { ...defaults, music_tokens: limit }, [])).toEqual([]);
  for (const music_tokens of ['-1', '32768', '1,,2', '1,', '1.5', '1 2', limit + ',1']) {
    expect(invalidFields(recipe, { ...defaults, music_tokens }, []).map(field => field.key)).toEqual(['music_tokens']);
  }
  expect(invalidFields(recipe, { ...defaults, bpm: 0, music_tokens: '32768' }, []).map(field => field.key))
    .toEqual(['bpm', 'music_tokens']);
});

test('a reused track carries seed zero and duration across engines, not stale tokens or device settings', () => {
  const { recipe } = profile('a', 'one', { fields: [
    { key: 'steps', type: 'integer', default: 16, min: 1, max: 32, label: {} },
    { key: 'generate_score', type: 'boolean', default: true, label: {} },
    { key: 'low_vram', type: 'boolean', default: false, label: {} },
    { key: 'music_tokens', type: 'multiline', default: '', label: {} },
  ] });
  const values = { steps: 15, generate_score: false, low_vram: true, music_tokens: 'old' };
  expect(reuseRecipeInputs(recipe, recipe, values, '147', '0')).toEqual({
    duration_seconds: '147', seed: '0', parameters: { steps: 15, generate_score: false },
  });
  expect(reuseRecipeInputs(recipe, undefined, undefined, '149', '42')).toEqual({
    duration_seconds: '149', seed: '42', parameters: {},
  });
  expect(reuseRecipeInputs(recipe, recipe, { steps: 80 }, '902', undefined)).toEqual({
    duration_seconds: '120', seed: '', parameters: {},
  });
  expect(reuseRecipeInputs(recipe, { ...recipe, family: 'different' }, values, '147', '0').parameters).toEqual({});
});

test('three Flash runtimes carry compatible explicit fields without preserving a hidden setting or old render', () => {
  const catalogue = JSON.parse(readFileSync('../docs/components/1/components.json', 'utf8')) as
    { sets: Record<string, { id: string; recipe: MusicRecipe }[]> };
  const serve = catalogue.sets['acemusic-cpp'].find(row => row.id === 'acemusic-flash-bf16')!.recipe;
  const hot = catalogue.sets.hotstep.find(row => row.id === 'hotstep-flash-bf16')!.recipe;
  const audio = catalogue.sets['audio.cpp'].find(row => row.id === 'ace_music_f16')!.recipe;

  const draft = Object.freeze({ steps: '20', sampler_mode: 'euler', generate_score: false, music_sampling_top_k: '44',
    bpm: 95, lm_seed: 8, plan: 'old plan', music_tokens: '0,1,2', low_vram: 'on', redo: '32' });
  const toHot = reuseRecipeInputs(hot, serve, draft, '148.5', '0');
  expect(toHot).toEqual({ duration_seconds: '148.5', seed: '0',
    parameters: { steps: 20, sampler_mode: 'euler', generate_score: false, music_sampling_top_k: 44 } });
  const hotDraft = { ...toHot.parameters, depth: '3', sampler_mode: 'midpoint', stream: false };
  const toAudio = reuseRecipeInputs(audio, hot, hotDraft, toHot.duration_seconds, toHot.seed);
  expect(toAudio.parameters).toEqual({ steps: 20, depth: 3, generate_score: false });
  const back = reuseRecipeInputs(serve, audio, toAudio.parameters, toAudio.duration_seconds, toAudio.seed);
  expect(back).toEqual({ duration_seconds: '148.5', seed: '0', parameters: { steps: 20, generate_score: false } });
  expect(recipeParameters(serve, back.parameters)).toMatchObject({ sampler_mode: 'ab3', music_tokens: '', plan: '' });
  expect(draft).toMatchObject({ steps: '20', bpm: 95, plan: 'old plan', music_tokens: '0,1,2', low_vram: 'on' });

  expect(reuseRecipeInputs(audio, hot, { ...hotDraft, adapter: 'old-lora' }, '148.5', '0').parameters).toEqual({ depth: 3 });
  expect(reuseRecipeInputs(hot, serve, { steps: ' ' }, '148.5', '0').parameters).toEqual({});

  const legacy = Object.freeze({ bpm: '95', keyscale: 'A minor', timesignature: '4', vocal_language: 'pt', lm_seed: '0',
    sampler_mode: 'euler', steps: 8, audio_codes: 'old ACE codes' });
  const fromAce = reuseRecipeInputs(audio, undefined, undefined, '147', '0', { legacy, outputFormat: 'wav32' });
  expect(fromAce).toEqual({ duration_seconds: '147', seed: '0', output_format: 'wav32', parameters: { language: 'pt' } });
  expect(reuseRecipeInputs(serve, audio, fromAce.parameters, fromAce.duration_seconds, fromAce.seed, { legacy }).parameters)
    .toEqual({ bpm: 95, keyscale: 'A minor', lm_seed: 0 });
  expect(reuseRecipeInputs(serve, undefined, undefined, '147', '', { legacy: { timesignature: '3/4', bpm: ' ', lm_seed: '-1' } }).parameters)
    .toEqual({ timesignature: '3/4', lm_seed: -1 });
  expect(reuseRecipeInputs(serve, serve, { bpm: '', keyscale: '' }, '147', '', { legacy }).parameters)
    .toEqual({ keyscale: '' });
});

test('King server LoRA keeps streaming and scale available with opt-in ABC across presets', () => {
  const { recipe } = profile('hotstep-flash-king-balance-q8_0', 'HOT-Step', {
    family: 'ace_music', variant: 'King Balance · Q8_0', abc: true, adapters: true,
    adapter_runtime: 'flash-server', trainer: 'flash-lm-train',
    fields: [
      { key: 'adapter', type: 'select', default: '', label: { en: 'LoRA' } },
      { key: 'adapter_scale', type: 'number', default: 1, label: { en: 'Strength' } },
      { key: 'generate_score', type: 'boolean', default: false, label: { en: 'Generate ABC' } },
      { key: 'stream', type: 'boolean', default: true, label: { en: 'Stream' } },
      { key: 'steps', type: 'integer', default: 16, label: { en: 'Steps' } },
    ],
    presets: [
      { label: { en: 'Fast' }, parameters: { stream: true, steps: 16, generate_score: false } },
      { label: { en: 'Quality' }, parameters: { stream: true, steps: 15, generate_score: false } },
      { label: { en: 'Low VRAM' }, parameters: { stream: false, steps: 16, generate_score: false } },
    ],
  });
  const selected = { adapter: 'demo', adapter_scale: 0.7 };
  expect(recipeParameters(recipe)).toEqual({ stream: true, steps: 16, generate_score: false });
  expect(recipeParameters(recipe, selected)).toEqual({ ...selected, stream: true, steps: 16, generate_score: false });
  for (const { parameters } of recipe.presets!) {
    const draft = { ...selected, ...parameters };
    expect(parameters.generate_score).toBe(false);
    expect(activeRecipeFields(recipe, draft).map(field => field.key)).toEqual(
      expect.arrayContaining(['adapter', 'adapter_scale', 'stream', 'generate_score']));
    expect(recipeParameters(recipe, draft)).toEqual(draft);
    const enabled = recipeParameters(recipe, { ...draft, ...recipeFieldChange(recipe, draft, 'generate_score', true) });
    expect(enabled).toEqual({ ...draft, generate_score: true });
    expect(invalidFields(recipe, enabled, ['demo'])).toEqual([]);
  }
});

describe('native Flash arrangement and LoRA mix', () => {
  const mix = ['adapter_plan', 'adapter_attn', 'adapter_delta', 'adapter_mlp', 'adapter_early', 'adapter_mid', 'adapter_late'];
  const recipe = profile('flash', 'HOT-Step', {
    family: 'ace_music', adapters: true, adapter_runtime: 'flash-server',
    groups: { arrangement: { en: 'Arrangement' }, adapter_mix: { en: 'Mix' } },
    fields: [
      { key: 'adapter', type: 'select', default: '', label: {} },
      { key: 'stream', type: 'boolean', default: true, label: {} },
      { key: 'generate_score', type: 'boolean', default: true, label: {} },
      { key: 'bpm', group: 'arrangement', type: 'number', default: -1, min: -1, max: 300, step: 0.01, label: {} },
      ...['keyscale', 'timesignature', 'language', 'plan_trigger_1', 'plan_trigger_2'].map(key => ({
        key, group: 'arrangement', type: 'text' as const, default: '', label: {},
      })),
      { key: 'plan_caption', group: 'arrangement', type: 'multiline', default: '', label: {} },
      { key: 'plan_caption_prompt', group: 'arrangement', type: 'boolean', default: false, label: {} },
      ...mix.map(key => ({ key, group: 'adapter_mix', type: 'number' as const, control: 'slider' as const,
        min: 0, max: key === 'adapter_plan' ? 1 : 2, step: 0.01, default: 1, label: {} })),
    ],
  }).recipe;

  test('mix follows selection without changing streaming, score or the stored draft', () => {
    const defaults = recipeParameters(recipe);
    expect(defaults).toMatchObject({ stream: true, generate_score: true, bpm: -1, plan_caption: '', plan_caption_prompt: false });
    const selected = recipeParameters(recipe, { adapter: 'voice' });
    for (const key of mix) {
      expect(defaults).not.toHaveProperty(key);
      expect(selected[key]).toBe(1);
    }
    const draft = Object.freeze({ adapter: 'voice', adapter_attn: '0', adapter_plan: '0.35', generate_score: false });
    expect(recipeParameters(recipe, draft)).toMatchObject({ adapter_attn: 0, adapter_plan: 0.35, stream: true, generate_score: false });
    expect(recipeParameters(recipe, { ...draft, adapter: '' })).toEqual({ ...defaults, generate_score: false });
    expect(invalidFields(recipe, { adapter_plan: 2 }, [])).toEqual([]);
    expect(invalidFields(recipe, { adapter: 'voice', adapter_plan: 2 }, ['voice']).map(f => f.key)).toEqual(['adapter_plan']);
  });

  test('folded controls do not block DiT on stale plan strength or discard LM validation', () => {
    const current = { ...recipe };
    const adapters = ['voice', 'sound', 'unknown'];
    const hot = profile('flash', 'HOT-Step', current);
    groupRecipes([], [{ ...hot, adapters, adapter_slots: { voice: 'lm', sound: 'dit' } }]);
    for (const adapter of ['sound', 'unknown']) {
      const draft = Object.freeze({ adapter, adapter_plan: 2, adapter_delta: 0.7 });
      const parameters = recipeParameters(hot.recipe, draft);
      expect(parameters).not.toHaveProperty('adapter_plan');
      expect(parameters).toMatchObject({ adapter, adapter_delta: 0.7, stream: true });
      expect(invalidFields(hot.recipe, parameters, adapters)).toEqual([]);
      expect(invalidFields(hot.recipe, draft, adapters)).toEqual([]);
    }
    const lm = recipeParameters(hot.recipe, { adapter: 'voice', adapter_plan: 2 });
    expect(invalidFields(hot.recipe, lm, adapters).map(field => field.key)).toEqual(['adapter_plan']);
  });

  test('only LM shows plan strength and switching does not rewrite the draft', async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    const onChange = vi.fn();
    const render = async (adapter: string) => {
      const draft = { adapter, adapter_plan: 2 };
      const adapters = ['voice', 'sound', 'unknown'];
      await act(async () => root.render(createElement(MusicRecipeControls, {
        recipe, draft, adapters, adapterSlots: { voice: 'lm', sound: 'dit' }, control: '', onRefresh: vi.fn(),
        invalid: invalidFields(recipe, recipeParameters(recipe, draft), adapters), onChange,
      })));
      return [...host.querySelectorAll('input[type=range]')].map(input => input.getAttribute('aria-label'));
    };
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    try {
      expect(await render('')).toEqual([]);
      expect(host.textContent).not.toContain('Mix');
      expect(await render('voice')).toEqual(mix);
      expect(onChange).not.toHaveBeenCalled();
      expect(await render('sound')).toEqual(mix.slice(1));
      expect(onChange).not.toHaveBeenCalled();
      expect(await render('unknown')).toEqual(mix.slice(1));
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  test('validates native plan limits without applying them to corpus recipes', () => {
    const invalid = (draft: Record<string, string | number | boolean>) =>
      invalidFields(recipe, recipeParameters(recipe, draft), []).map(field => field.key);
    for (const bpm of [-1, 0.08, 300]) expect(invalid({ bpm })).toEqual([]);
    for (const bpm of [-0.5, 0, 0.07, 301]) expect(invalid({ bpm })).toEqual(['bpm']);
    for (const language of ['', 'en', 'ENG']) expect(invalid({ language })).toEqual([]);
    for (const language of ['e', 'ru-RU', 'рус', 'en\n', ' en ', '   ', '\tpt', 'ENG ']) {
      expect(invalid({ language })).toEqual(['language']);
    }
    expect(invalid({ keyscale: 'я'.repeat(256), timesignature: '3/4' })).toEqual([]);
    expect(invalid({ keyscale: 'я'.repeat(257), timesignature: '4\r4' })).toEqual(['keyscale', 'timesignature']);
    expect(invalid({ plan_caption_prompt: true, plan_caption: '  ' })).toEqual(['plan_caption_prompt']);
    expect(invalid({ plan_caption_prompt: true, plan_caption: '𝄞'.repeat(2048) })).toEqual([]);
    for (const plan_caption of [' N/A ', 'None', 'null', '~', '-1', 'a<|endoftext|>', '<think>', 'x'.repeat(2049)]) {
      expect(invalid({ plan_caption })).toEqual(['plan_caption']);
    }
    expect(invalidFields({ ...recipe, adapter_runtime: 'flash-corpus' }, { bpm: 0.01, language: 'auto' }, [])).toEqual([]);
  });

  test('native Flash distinguishes literal notation and triggers from model markers', () => {
    for (const value of ['Guitar harmonics at <12>', '<verse>', '2 < 3 > 1', '|>']) {
      const parameters = recipeParameters(recipe, { plan_caption: value, keyscale: value, timesignature: value });
      expect(invalidFields(recipe, parameters, [])).toEqual([]);
    }
    for (const marker of ['<think>', '</think>', '<|']) {
      const value = 'before' + marker + 'after';
      const parameters = recipeParameters(recipe, {
        plan_caption: value, keyscale: value, timesignature: value, plan_trigger_1: value, plan_trigger_2: value,
      });
      expect(parameters).toMatchObject({ plan_trigger_1: value, plan_trigger_2: value });
      expect(invalidFields(recipe, parameters, []).map(field => field.key))
        .toEqual(['keyscale', 'timesignature', 'plan_caption']);
    }
  });

  test('native Flash permits line separators in captions but not single-line arrangement fields', () => {
    for (const separator of ['\r', '\n', '\u0085', '\u2028', '\u2029']) {
      const value = 'a' + separator + 'b';
      const parameters = recipeParameters(recipe, { plan_caption: value, keyscale: value, timesignature: value, language: value });
      expect(invalidFields(recipe, parameters, []).map(field => field.key))
        .toEqual(['keyscale', 'timesignature', 'language']);
    }
  });

  test('Flash transfers integer BPM and listed language in either direction only when both accept them', () => {
    const other = profile('other', 'Flash', { family: 'ace_music', fields: [
      { key: 'bpm', type: 'integer', default: -1, min: -1, max: 250, label: {} },
      { key: 'language', type: 'select', default: 'auto', options: ['auto', 'pt'], label: {} },
    ] }).recipe;
    for (const [target, source] of [[other, recipe], [recipe, other]]) {
      const transfer = (bpm: string, language: string) =>
        reuseRecipeInputs(target, source, { bpm, language }, '120', '0').parameters;
      expect(transfer('95', 'pt')).toEqual({ bpm: 95, language: 'pt' });
      expect(transfer('95.5', 'en')).toEqual({});
      expect(transfer('275', 'auto')).toEqual({});
    }
  });

  test('transfers explicit plan choices only between compatible profiles, never the LoRA', () => {
    const plan = { plan_caption: 'Verse\nChorus', plan_caption_prompt: true, plan_trigger_1: 'a', plan_trigger_2: 'b' };
    const draft = { ...plan, adapter: 'voice', adapter_plan: 0.6 };
    expect(reuseRecipeInputs(recipe, recipe, draft, '120', '0').parameters).toEqual(plan);
    expect(reuseRecipeInputs(recipe, { ...recipe, adapter_runtime: 'flash-corpus' }, draft, '120', '0').parameters).toEqual({});
    const partial = { ...recipe, fields: recipe.fields.filter(field => field.key !== 'plan_caption') };
    expect(reuseRecipeInputs(partial, recipe, draft, '120', '0').parameters).not.toHaveProperty('plan_caption_prompt');
  });
});

test('native Flash submits and reuses active plugins without replacing the saved sampler', () => {
  const group = 'flash_plugins';
  const scheduler = 'md_ht_scheduler v5.1';
  const legacy = profile('flash', 'HOT-Step', {
    family: 'ace_music', adapter_runtime: 'flash-server', fields: [
      { key: 'sampler_mode', type: 'select', default: 'ab3', options: ['ab3', 'euler'], label: {} },
      { key: 'steps', type: 'integer', default: 16, label: {} },
    ],
  }).recipe;
  const recipe: MusicRecipe = { ...legacy, fields: [
    ...legacy.fields,
    { group, key: 'flash_solver', type: 'select', default: 'native', options: ['native', 'heun', 'md_confluence_v3'], label: {} },
    { group, key: 'flash_scheduler', type: 'select', default: 'native', options: ['native', scheduler], label: {} },
    { group, key: 'flash_shift', type: 'number', default: 1, min: 0.01, max: 20, label: {} },
    { group, key: 'flash_t6_snr_space', type: 'boolean', default: false, when: { flash_scheduler: scheduler }, label: {} },
    { group, key: 'flash_s12_rk_order', type: 'select', default: 'auto', options: ['auto', '2'],
      when: { flash_solver: 'md_confluence_v3' }, label: {} },
  ] };
  const base = { sampler_mode: 'euler', steps: 23 };
  const native = { flash_solver: 'native', flash_scheduler: 'native' };
  const selected = { ...base, flash_solver: 'heun', flash_scheduler: scheduler, flash_shift: 2, flash_t6_snr_space: true };
  const draft = Object.freeze({ ...selected, steps: '23', flash_shift: '2', flash_s12_rk_order: '2' });
  const reset = { ...draft, ...native };
  expect(recipeParameters(recipe, reset)).toEqual({ ...base, ...native });
  expect(recipeParameters(recipe, draft)).toEqual(selected);
  expect(recipeParameters(recipe, { ...reset, flash_solver: 'md_confluence_v3' }).flash_s12_rk_order).toBe('2');
  expect(recipeParameters(recipe, { flash_scheduler: scheduler })).toMatchObject({ flash_shift: 1, flash_t6_snr_space: false });
  expect(invalidFields(recipe, selected, [])).toEqual([]);
  expect(invalidFields(recipe, { flash_solver: 'HEUN', flash_shift: 21 }, []).map(field => field.key))
    .toEqual(['flash_solver', 'flash_shift']);
  expect(reuseRecipeInputs(recipe, recipe, draft, '120', '0').parameters).toEqual(selected);
  expect(reuseRecipeInputs(recipe, recipe, reset, '120', '0').parameters).toEqual({ ...base, ...native });
  expect(recipeParameters(legacy, draft)).toEqual(base);
  expect(reuseRecipeInputs(legacy, recipe, draft, '120', '0').parameters).toEqual(base);
  const missing = { ...recipe, fields: recipe.fields.filter(field => field.key !== 'flash_scheduler') };
  expect(recipeParameters(missing, draft)).toEqual({ ...base, flash_solver: 'heun' });
});

test('an offline LoRA render omits streaming without overwriting the streaming preference', () => {
  const { recipe } = profile('q8', 'hotstep', {
    adapters: true, adapter_runtime: 'flash-corpus',
    fields: [
      { key: 'adapter', label: { en: 'LoRA' }, type: 'select', default: '' },
      { key: 'adapter_scale', label: { en: 'Strength' }, type: 'number', default: 1 },
      { key: 'stream', label: { en: 'Stream' }, type: 'boolean', default: true },
    ],
  });
  const draft = { adapter: 'demo', stream: true, adapter_scale: 0.7 };
  expect(recipeParameters(recipe, draft)).toEqual({ adapter: 'demo', adapter_scale: 0.7 });
  expect(recipeParameters(recipe, { ...draft, adapter: '' })).toEqual({ stream: true });
});

test('Flash LoRA omits hiss reduction but still validates the adapter and restores the draft', () => {
  const { recipe } = profile('flash', 'HOT-Step', {
    family: 'ace_music', adapters: true, adapter_runtime: 'flash-corpus',
    fields: [
      { key: 'adapter', label: { en: 'LoRA' }, type: 'select', default: 'demo' },
      { key: 'hissy_strength', label: { en: 'Hiss reduction' }, type: 'number', default: 0,
        min: 0, max: 1.5, step: 0.05, control: 'slider' },
    ],
  });
  const draft = Object.freeze({ hissy_strength: '0.65' });
  expect(recipeParameters(recipe, draft)).toEqual({ adapter: 'demo' });
  const missing = recipeParameters(recipe, { ...draft, adapter: 'missing' });
  expect(missing).toEqual({ adapter: 'missing' });
  expect(invalidFields(recipe, missing, ['demo'])).toEqual([recipe.fields[0]]);
  expect(recipeParameters(recipe, { ...draft, adapter: '' })).toEqual({ hissy_strength: 0.65 });
  expect(recipeParameters(recipe, { adapter: '' })).toEqual({ hissy_strength: 0 });
  for (const hissy_strength of [0, 1.5, -0.05, 1.55]) {
    const parameters = recipeParameters(recipe, { adapter: '', hissy_strength });
    expect(parameters).toEqual({ hissy_strength });
    expect(invalidFields(recipe, parameters, [])).toEqual(
      hissy_strength < 0 || hissy_strength > 1.5 ? [recipe.fields[1]] : []);
    expect(recipeParameters(recipe, { adapter: 'demo', hissy_strength })).toEqual({ adapter: 'demo' });
  }
  const selected = { adapter: 'demo', hissy_strength: 0.65 };
  expect(recipeParameters({ ...recipe, adapters: false }, selected)).toEqual({ hissy_strength: 0.65 });
  expect(recipeParameters({ ...recipe, adapter_runtime: 'other' }, selected)).toEqual(selected);
  expect(recipeParameters({ ...recipe, family: 'other' }, selected)).toEqual(selected);
});

test('a family defaults to Serveurperso Q8 without overriding an explicit selection', () => {
  const audio = profile('f16', 'audio.cpp');
  const q4 = profile('q4', 'HOT-Step');
  const q8 = profile('q8', 'Serveurperso', { default_for_family: true });
  const native = profile('bf16', 'Serveurperso');
  const family = groupRecipes([{ ...audio, ready: true }], [q4], [native, q8]).get('recipe:family')!;
  expect(family.routes).toHaveLength(3);
  const route = preferredRoute(family.routes);
  expect(preferredVariant(route).id).toBe('q8');
  expect(route.engine).toBe('acemusic-cpp');
  expect(preferredVariant(route, 'bf16').id).toBe('bf16');
  expect(preferredRoute(family.routes, family.routes[1].key).engine).toBe('hotstep');
});

test('a card recommendation beats a previously downloaded variant unless the user picked it', () => {
  const large = { ...profile('f16', 'audio.cpp'), ready: true };
  const small = { ...profile('q8', 'audio.cpp'), recommended: true };
  const route = groupRecipes([large, small], []).get('recipe:family')!.routes[0];
  expect(preferredVariant(route).id).toBe('q8');
  expect(preferredVariant(route, large.id).id).toBe('f16');
  route.profiles[1].installable = false;
  expect(preferredVariant(route).id).toBe('f16');
  expect(preferredVariant(route, small.id).id).toBe('f16');
  expect(preferredVariant(route, large.id).id).toBe('f16');
});

test('a refreshed family skips an unavailable remembered route but keeps one that can still be installed', () => {
  const makeRoutes = (installed: boolean, installable: boolean) => groupRecipes(
    [{ ...profile('audio', 'audio.cpp'), ready: installed, installable: installed }],
    [{ ...profile('hot', 'HOT-Step'), ready: false, installable }],
  ).get('recipe:family')!.routes;
  const unavailable = makeRoutes(true, false);
  const remembered = unavailable.find(route => route.engine === 'hotstep')!.key;
  expect(preferredRoute(unavailable, remembered).engine).toBe('audio.cpp');
  expect(preferredRoute(makeRoutes(true, true), remembered).engine).toBe('hotstep');
  const noAvailable = makeRoutes(false, false);
  expect(preferredRoute(noAvailable, remembered)).toBe(noAvailable[0]);
});

test('sampler defaults respect manual steps and multiline plans survive form submission', () => {
  const recipe = profile('int8', 'acemusic-cpp', { fields: [
    { key: 'steps', type: 'integer', default: 15, default_when: { key: 'sampler_mode', equals: 'euler', value: 16 }, label: { en: 'Steps' } },
    { key: 'sampler_mode', type: 'select', default: 'ab3', options: ['ab3', 'euler'], label: { en: 'Sampler' } },
    { key: 'plan', type: 'multiline', default: '', label: { en: 'Plan' } },
  ] }).recipe;
  expect(recipeParameters(recipe).steps).toBe(15);
  const euler = recipeFieldChange(recipe, { steps: 15 }, 'sampler_mode', 'euler');
  expect(euler).toEqual({ sampler_mode: 'euler', steps: 16 });
  expect(recipeFieldChange(recipe, euler, 'sampler_mode', 'ab3').steps).toBe(15);
  for (const steps of ['15', '27', 27]) {
    expect(recipeFieldChange(recipe, { steps }, 'sampler_mode', 'euler')).toEqual({ sampler_mode: 'euler' });
  }
  const draft = { sampler_mode: 'euler', plan: 'Intro\nVerse' };
  expect(recipeParameters(recipe, draft)).toEqual({ ...draft, steps: 16 });
  expect(recipeParameters(recipe, { ...draft, steps: '27' }).steps).toBe(27);
  expect(recipeParameters(recipe, { ...draft, steps: '' }).steps).toBe(16);
  expect(invalidFields(recipe, { plan: 'a\0b' }, [])).toHaveLength(1);
});

test('future engines sharing one protocol and display name are distinct, and new modes filter their options', () => {
  const one = profile('one-q8', 'Studio', { engine_key: 'one' });
  const two = profile('two-q8', 'Studio', {
    engine_key: 'two', groups: { mix: { en: 'Mix' } },
    fields: [
      { key: 'mode', type: 'select', options: ['song', 'remix'], default: 'song', label: { en: 'Mode' } },
      { key: 'width', group: 'mix', type: 'number', default: 0.75, max: 1, when: { mode: 'remix' }, label: { en: 'Width' } },
    ],
  });
  const routes = groupRecipes([], [], [], [one, two]).get('recipe:family')!.routes;
  expect(routes).toHaveLength(2);
  const recipe = preferredVariant(preferredRoute(routes, routes[1].key)).recipe;
  expect(activeRecipeFields(recipe, {}).map(f => f.key)).toEqual(['mode']);
  expect(recipeParameters(recipe, { width: 2 })).toEqual({ mode: 'song' });
  expect(recipeParameters(recipe, { mode: 'remix' })).toEqual({ mode: 'remix', width: 0.75 });
  expect(invalidFields(recipe, recipeParameters(recipe, { mode: 'remix', width: 2 }), [])).toEqual([recipe.fields[1]]);
});

test('memory policy retains explicit choices from boolean recipes', () => {
  const recipe = profile('q8', 'Serveurperso', { fields: [
    { key: 'low_vram', type: 'select', default: 'auto', options: ['auto', 'on', 'off'], label: { en: 'Low VRAM' } },
    { key: 'tile', type: 'integer', default: 128, when: { low_vram: 'on' }, label: { en: 'Tile' } },
  ] }).recipe;
  expect(recipeParameters(recipe, { low_vram: true }).tile).toBe(128);
  expect(recipeParameters(recipe, { low_vram: false, tile: 96 })).not.toHaveProperty('tile');
  expect(recipeParameters(recipe).low_vram).toBe('auto');
  expect(recipeParameters(recipe, { low_vram: false }).low_vram).toBe('off');
  expect(recipeParameters(recipe, { low_vram: true }).low_vram).toBe('on');
});

test('HOT-Step overlap follows streaming defaults and the Low VRAM preset without leaking into offline requests', () => {
  const recipe = profile('catalogue-only-profile', 'HOT-Step', {
    adapters: true, adapter_runtime: 'flash-corpus',
    fields: [
      { key: 'adapter', label: { en: 'LoRA' }, type: 'select', default: '' },
      { key: 'stream', label: { en: 'Stream' }, type: 'boolean', default: false },
      { key: 'redo', label: { en: 'Overlap' }, type: 'select', default: '16', options: ['12', '16', '32'], when: { adapter: '' } },
    ],
    presets: [{ label: { en: 'Low VRAM' }, parameters: { stream: false, redo: '32' } }],
  }).recipe;
  const preset = recipe.presets![0].parameters;
  expect(recipeParameters(recipe, preset)).toEqual({ stream: false });
  expect(activeRecipeFields(recipe, preset).map(field => field.key)).not.toContain('redo');
  expect(recipeParameters(recipe)).toEqual({ stream: false });
  expect(recipeParameters(recipe, { ...preset, stream: true })).toEqual({ stream: true, redo: '32' });
  expect(recipeParameters(recipe, { ...preset, stream: true, adapter: 'neutral' })).toEqual({ adapter: 'neutral' });

  const streamedRecipe: MusicRecipe = {
    ...recipe, fields: recipe.fields.map(field => field.key === 'stream' ? { ...field, default: true } : field),
  };
  expect(recipeParameters(streamedRecipe)).toEqual({ stream: true, redo: '16' });
  expect(recipeParameters(streamedRecipe, { redo: '32', stream: false })).toEqual({ stream: false });

  const otherRuntime = profile('another-engine', 'Serveurperso', {
    fields: [{ key: 'low_vram', type: 'select', default: 'auto', options: ['auto', 'on', 'off'], label: { en: 'Low VRAM' } }],
  }).recipe;
  expect(recipeParameters(otherRuntime, { ...preset, adapter: 'neutral', low_vram: false })).toEqual({ low_vram: 'off' });
});

describe('MusicRecipeControls', () => {
  const recipe = profile('catalogue-only-adapter-profile', 'HOT-Step', {
    adapters: true, adapter_runtime: 'flash-corpus',
    fields: [{ key: 'adapter', label: { en: 'LoRA' }, type: 'select', default: '' }],
  }).recipe;

  test('annotates LoRA names only with a slot returned by the backend', () => {
    const initial = {
      recipe, adapters: ['one', 'two', 'flash-dit-example'], invalid: [], control: '',
      adapterSlots: { one: 'lm', two: 'dit' } as const, onChange: vi.fn(), onRefresh: vi.fn(),
    };
    const control = (adapter: string) =>
      renderToStaticMarkup(createElement(MusicRecipeControls, { ...initial, draft: { adapter } }));

    expect(control('one')).toContain('value="one · LM (composition)"');
    expect(control('two')).toContain('value="two · DiT (sound)"');
    expect(control('flash-dit-example')).toContain('value="flash-dit-example"');
    const legacy = renderToStaticMarkup(createElement(MusicRecipeControls, {
      ...initial, adapterSlots: undefined, draft: { adapter: 'two' },
    }));
    expect(legacy).toContain('value="two"');
    expect(legacy).not.toContain('DiT (sound)');
  });

  test('a noninstallable variant is visible but does not replace a working manual choice', async () => {
    const working = { ...profile('manual', 'HOT-Step'), ready: true };
    const unavailable = { ...profile('not-installable', 'HOT-Step'), installable: false };
    const alternate = profile('installable', 'HOT-Step');
    const family = groupRecipes([], [unavailable, working, alternate]).get('recipe:family')!;
    const route = family.routes[0];
    const onSelect = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    try {
      await act(async () => root.render(createElement(RecipePicker, {
        routes: family.routes, route, selected: working.id, onSelect, control: '',
      })));
      await act(async () => host.querySelector<HTMLInputElement>('[role="combobox"]')!.click());
      const options = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')];
      const disabled = options.find(option => option.textContent?.includes(unavailable.id))!;
      expect(disabled.getAttribute('aria-disabled')).toBe('true');
      await act(async () => disabled.click());
      expect(onSelect).not.toHaveBeenCalled();
      await act(async () => options.find(option => option.textContent === alternate.id)!.click());
      expect(onSelect).toHaveBeenCalledExactlyOnceWith(route, alternate.id);
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  });
});
