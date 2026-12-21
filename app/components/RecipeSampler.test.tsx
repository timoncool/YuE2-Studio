import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { MusicRecipe, RecipeParameters } from '../services/musicRecipes';
import { MusicRecipeControls } from './MusicRecipeControls';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));
vi.mock('../services/training', () => ({ fetchTraining: async () => ({ trainers: [] }) }));

const { sets }: { sets: Record<string, { id: string; recipe: MusicRecipe }[]> } =
  JSON.parse(readFileSync('../distribution/components-src/ace-music.json', 'utf8'));

let host: HTMLDivElement;
let root: Root;
const onChange = vi.fn();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  root = createRoot(host);
  onChange.mockClear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

async function renderControls(recipe: MusicRecipe, draft: RecipeParameters) {
  await act(async () => root.render(<MusicRecipeControls recipe={recipe} draft={draft}
    adapters={['custom']} invalid={[]} control="" onRefresh={vi.fn()} onChange={onChange} />));
}

const sampler = () => host.querySelector<HTMLInputElement>('[role="combobox"][aria-label="Sampler"]');

async function openSampler() {
  await act(async () => sampler()!.click());
  return [...document.querySelectorAll<HTMLElement>('[role="listbox"][aria-label="Sampler"] [role="option"]')];
}

for (const engine of ['hotstep', 'audio.cpp', 'acemusic-cpp']) {
  test.each(sets[engine])(engine + ' $id shows only advertised samplers and preserves edited steps', async ({ recipe }) => {
    const labels = engine === 'hotstep' ? ['Midpoint (Mid)', 'AB3', 'Euler'] : ['AB3', 'Euler'];
    const field = recipe.fields.find(field => field.key === 'sampler_mode')!;
    const draft: RecipeParameters = { adapter: '', steps: '23' };
    await renderControls(recipe, draft);
    expect(sampler()!.value).toBe(labels[field.options!.indexOf(String(field.default))]);

    for (const [index, mode] of field.options!.entries()) {
      const options = await openSampler();
      expect(options.map(option => option.textContent)).toEqual(labels);
      await act(async () => options[index].click());
      expect(onChange).toHaveBeenCalledTimes(index + 1);
      expect(onChange).toHaveBeenLastCalledWith({ sampler_mode: mode });
      draft.sampler_mode = mode;
      await renderControls(recipe, draft);
      expect(sampler()!.value).toBe(labels[index]);
    }
  });
}

test.each(sets.hotstep)('$id hides the sampler when an adapter is selected', async ({ recipe }) => {
  await renderControls(recipe, { adapter: 'custom' });
  expect(sampler()).toBeNull();
});

test('native Flash displays plugin names but changes only the exact selected ID', async () => {
  const group = 'flash_plugins';
  const scheduler = 'md_ht_scheduler v5.1';
  const recipe: MusicRecipe = {
    ...sets.hotstep[0].recipe, adapter_runtime: 'flash-server', groups: { [group]: { en: 'Plugins' } },
    fields: [
      { group, key: 'flash_solver', type: 'select', label: { en: 'Solver' }, default: 'native',
        options: ['native', 'heun', 'HEUN'] },
      { group, key: 'flash_scheduler', type: 'select', label: { en: 'Scheduler' }, default: 'native',
        options: ['native', scheduler] },
      { group, key: 'flash_shift', type: 'number', label: { en: 'Shift' }, default: 1, min: 0.01, max: 20 },
      { group, key: 'flash_t6_kinetic_energy', type: 'number', control: 'slider', label: { en: 'Energy' },
        default: 0.3, min: 0, max: 3, step: 0.05, when: { flash_scheduler: scheduler } },
    ],
  };
  const draft: RecipeParameters = { sampler_mode: 'ab3', steps: '23', flash_shift: '2', flash_t6_kinetic_energy: '1.5' };
  const select = async (label: string, labels: string[], index: number, change: RecipeParameters) => {
    const input = host.querySelector<HTMLInputElement>(`[role="combobox"][aria-label="${label}"]`)!;
    await act(async () => input.click());
    const options = [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
    expect(options.map(option => option.textContent)).toEqual(labels);
    await act(async () => options[index].click());
    expect(onChange).toHaveBeenLastCalledWith(change);
    Object.assign(draft, change);
    await renderControls(recipe, draft);
    expect(input.value).toBe(labels[index]);
  };
  const solvers = ['Native', 'Heun (2 NFE)', 'HEUN'];
  const schedules = ['Native', 'MD HT Scheduler (HAP+TPT) v5.1'];
  const note = 'This solver replaces the main sampler.';
  await renderControls(recipe, draft);
  expect(host.textContent).not.toContain(note);
  expect(host.querySelector('[aria-label="Shift"]')).toBeNull();
  await select('Solver', solvers, 1, { flash_solver: 'heun' });
  expect(host.textContent).toContain(note);
  await select('Scheduler', schedules, 1, { flash_scheduler: scheduler });
  expect(host.querySelector<HTMLInputElement>('[aria-label="Shift"]')?.value).toBe('2');
  expect(host.querySelector<HTMLInputElement>('input[type=range][aria-label="Energy"]')?.value).toBe('1.5');
  await select('Solver', solvers, 0, { flash_solver: 'native' });
  expect(host.textContent).not.toContain(note);
  await select('Scheduler', schedules, 0, { flash_scheduler: 'native' });
  expect(host.querySelector('[aria-label="Shift"], [aria-label="Energy"]')).toBeNull();
});

test('Flash restores the hiss slider after removing LoRA and only explains advertised controls', async () => {
  const recipe: MusicRecipe = {
    ...sets.hotstep[0].recipe,
    fields: [
      { key: 'adapter', type: 'select', label: { en: 'LoRA' }, default: 'custom' },
      { key: 'hissy_strength', type: 'number', label: { en: 'Hiss reduction' }, default: 0,
        min: 0, max: 1.5, step: 0.05, control: 'slider' },
    ],
  };
  const slider = () => host.querySelector<HTMLInputElement>('input[type="range"][aria-label="Hiss reduction"]');
  const hint = 'Hiss reduction is unavailable with LoRA.';
  const draft = Object.freeze({ hissy_strength: '0.65' });
  await renderControls(recipe, { ...draft, adapter: '' });
  expect(slider()?.value).toBe('0.65');
  expect(host.textContent).not.toContain(hint);
  for (const selected of [draft, { ...draft, adapter: 'custom' }]) {
    await renderControls(recipe, selected);
    expect(slider()).toBeNull();
    expect(host.textContent).toContain(hint);
  }
  await renderControls(recipe, { ...draft, adapter: '' });
  expect(slider()?.value).toBe('0.65');
  expect(host.textContent).not.toContain(hint);
  await renderControls({ ...recipe, fields: [recipe.fields[0]] }, { adapter: 'custom' });
  expect(slider()).toBeNull();
  expect(host.textContent).not.toContain(hint);
  expect(onChange).not.toHaveBeenCalled();
});

test('keeps future sampler names verbatim and stale values disabled', async () => {
  const { recipe } = sets['audio.cpp'][0];
  const fields = recipe.fields.map(field => field.key === 'sampler_mode'
    ? { ...field, options: [...field.options!, 'future-mode'] } : field);
  await renderControls({ ...recipe, fields }, { sampler_mode: 'retired' });
  const options = await openSampler();
  expect(options.map(option => option.textContent)).toEqual(['retired', 'AB3', 'Euler', 'future-mode']);
  expect(options[0].getAttribute('aria-disabled')).toBe('true');
  await act(async () => options[0].click());
  expect(onChange).not.toHaveBeenCalled();
  await act(async () => options[3].click());
  expect(onChange).toHaveBeenCalledWith({ sampler_mode: 'future-mode' });
});
