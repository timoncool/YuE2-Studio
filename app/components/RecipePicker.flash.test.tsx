import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { groupRecipes, type MusicRecipe, type RecipeProfile } from '../services/musicRecipes';
import { RecipePicker } from './MusicRecipeControls';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));

function profile(family: string, variant: string, recipe: Partial<MusicRecipe> = {}): RecipeProfile {
  return {
    id: family + '-' + variant, label: variant, missing: [], total_bytes: 0, ready: false, installable: true,
    recipe: {
      family, title: family, variant, lyrics: true, abc: false, adapters: false,
      min_seconds: 30, default_seconds: 120, max_seconds: 600, fields: [], ...recipe,
    },
  };
}

test('only Flash shows available engine details and both families select the original route', async () => {
  const hot = profile('ace_music', 'BF16', { adapters: true });
  const families = groupRecipes(
    [profile('ace_music', 'F16', { abc: true }), profile('other', 'Q4')],
    [hot, { ...hot, id: 'duplicate' },
      { ...profile('ace_music', 'Q4'), ready: true, installable: false },
      profile('other', 'BF16', { engine_title: 'Night Runtime', adapters: true, abc: true })],
    [profile('ace_music', 'Q8'),
      { ...profile('ace_music', 'Q6', { adapters: true, abc: true }), installable: false }],
  );
  const host = document.createElement('div');
  const root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    for (const { value, routes } of families.values()) {
      const onSelect = vi.fn();
      await act(async () => root.render(<RecipePicker routes={routes} route={routes[0]}
        selected={routes[0].profiles[0].id} control="" onSelect={onSelect} />));
      const buttons = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
      if (value === 'recipe:ace_music') {
        expect(buttons.map(button => [button.firstChild?.textContent, button.querySelector('span')?.textContent]))
          .toEqual([['audio.cpp', 'F16 · ABC'], ['HOT-Step-CPP', 'BF16 · Q4 · LoRA'], ['acemusic.cpp', 'Q8']]);
      } else {
        expect(buttons.map(button => button.textContent)).toEqual(['audio.cpp', 'Night Runtime']);
      }
      await act(async () => buttons[1].click());
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onSelect.mock.calls[0][0]).toBe(routes[1]);
    }
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

test('Flash HOT-Step keeps full King choices but shows only quants and applicable capabilities', async () => {
  const quants = ['Q4_K_M', 'Q8_0', 'BF16'];
  const regular = quants.map(quant => profile('ace_music', quant, { adapters: true, abc: true }));
  const kings = ['Balance', 'Diverse'].flatMap(mode => quants.map(quant => ({
    ...profile('ace_music', `King ${mode} · ${quant}`, {
      abc: true, adapters: true, adapter_runtime: 'flash-server', trainer: 'flash-lm-train',
      fields: [{ key: 'generate_score', type: 'boolean', default: false, label: { en: 'Generate ABC' } }],
    }),
    id: `hotstep-flash-king-${mode}-${quant}`.toLowerCase(),
    installable: mode !== 'Diverse' || quant !== 'BF16',
  })));
  const { routes } = groupRecipes([profile('ace_music', 'F16')], [...regular, ...kings]).get('recipe:ace_music')!;
  const hot = routes[1];
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const onSelect = vi.fn();
  const render = (selected: string) => act(async () => root.render(
    <RecipePicker routes={routes} route={hot} selected={selected} control="" onSelect={onSelect} />,
  ));
  const detail = () => host.querySelectorAll('[role="radio"]')[1].querySelector('span')?.textContent;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    await render(regular[0].id);
    expect(detail()).toBe('Q4_K_M · Q8_0 · BF16 · LoRA · ABC');
    const select = host.querySelector<HTMLInputElement>('[role="combobox"]')!;
    await act(async () => select.click());
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.slice(3).map(option => option.textContent)).toEqual([
      'King Balance · Q4_K_M', 'King Balance · Q8_0', 'King Balance · BF16',
      'King Diverse · Q4_K_M', 'King Diverse · Q8_0', expect.stringContaining('King Diverse · BF16'),
    ]);
    expect(options[8].getAttribute('aria-disabled')).toBe('true');
    await act(async () => options[8].click());
    expect(onSelect).not.toHaveBeenCalled();
    await act(async () => options[7].click());
    expect(onSelect).toHaveBeenCalledWith(hot, 'hotstep-flash-king-diverse-q8_0');
    await render(onSelect.mock.calls[0][1]);
    expect(select.value).toBe('King Diverse · Q8_0');
    expect(detail()).toBe('Q4_K_M · Q8_0 · BF16 · LoRA · ABC');
    for (const king of kings.filter(candidate => candidate.installable)) {
      await render(king.id);
      expect(select.value).toBe(king.recipe.variant);
      expect(detail()).toBe('Q4_K_M · Q8_0 · BF16 · LoRA · ABC');
    }
    await act(async () => select.click());
    await act(async () => document.querySelector<HTMLElement>('[role="option"]')!.click());
    expect(onSelect).toHaveBeenLastCalledWith(hot, regular[0].id);
    await render(onSelect.mock.calls[1][1]);
    expect(detail()).toBe('Q4_K_M · Q8_0 · BF16 · LoRA · ABC');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

test('an older King profile without capabilities does not inherit LoRA or ABC from other variants', async () => {
  const legacy = { ...profile('ace_music', 'King Balance · Q8_0'), id: 'hotstep-flash-king-legacy' };
  const { routes } = groupRecipes([profile('ace_music', 'F16')], [
    profile('ace_music', 'BF16', { adapters: true, abc: true }), legacy,
  ]).get('recipe:ace_music')!;
  const host = document.createElement('div');
  const root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    await act(async () => root.render(<RecipePicker routes={routes} route={routes[1]}
      selected={legacy.id} control="" onSelect={vi.fn()} />));
    expect(host.querySelector('[role="radio"][aria-checked="true"] span')?.textContent).toBe('BF16 · Q8_0');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
