export type FlashPresetId = 'base' | 'hot-approved' | 'fast' | 'balanced' | 'thorough';

type FlashPresetEdits = Partial<Record<
  'steps' | 'save_every' | 'rank' | 'alpha' | 'lr' | 'wd' | 'warmup' | 'window' | 'depth' | 'seed' | 'holdout',
  number
>>;

const passes = { fast: 5, balanced: 10, thorough: 15 };

function validBudget(tokens: number, window: number, scoreEvery: number): boolean {
  return Number.isSafeInteger(tokens) && tokens > 0
    && Number.isSafeInteger(window) && window >= 2
    && Number.isSafeInteger(scoreEvery) && scoreEvery >= 0;
}

export function flashPresetEdits(id: FlashPresetId, tokens: number, window: number, scoreEvery = 0): FlashPresetEdits {
  if (id === 'base') {
    return {
      steps: 1000, save_every: 250, rank: 32, alpha: 32, lr: 0.00008, wd: 0,
      warmup: 25, window: 512, depth: 2, seed: 1, holdout: 0,
    };
  }
  if (id === 'hot-approved') {
    return { steps: 2000, save_every: 200, rank: 64, alpha: 64 };
  }
  if (!validBudget(tokens, window, scoreEvery)) return {};

  // Round the exact ratio half up, even when the scaled token count exceeds MAX_SAFE_INTEGER.
  const scaledTokens = BigInt(passes[id]) * BigInt(Math.max(tokens, window));
  const width = BigInt(window);
  const music = Number((scaledTokens + width / BigInt(2)) / width);
  // Split floor(music * S / (S - 1)) to avoid an unsafe product for large S.
  const budget = scoreEvery >= 2 ? music + Math.floor(music / (scoreEvery - 1)) : music;
  const steps = Math.min(3000, Math.max(300, budget));
  return { steps, save_every: Math.max(25, Math.round(steps / 100) * 25) };
}

export function flashPassesForSteps(tokens: number, window: number, steps: number, scoreEvery = 0): number | null {
  if (!validBudget(tokens, window, scoreEvery) || !Number.isSafeInteger(steps) || steps <= 0) return null;

  const scoreSteps = scoreEvery >= 2 ? Math.floor(steps / scoreEvery) : 0;
  return (steps - scoreSteps) * window / tokens;
}
