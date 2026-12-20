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
