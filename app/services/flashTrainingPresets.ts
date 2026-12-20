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

function lokrSplit(size: number, factor: number): [number, number] {
  if (factor > 0 && size % factor === 0) {
    const other = size / factor;
    return [Math.min(factor, other), Math.max(factor, other)];
  }
  const root = Math.floor(Math.sqrt(size));
  let divisor = factor === -1 ? root : Math.min(root, factor);
  while (size % divisor !== 0) divisor--;
  return [divisor, size / divisor];
}

// F32 checkpoint payload only, excluding the safetensors header.
export function flashLmAdapterBytes(input: {
  rank: number;
  adapter_type?: 'lora' | 'dora' | 'lokr';
  lokr_dim?: number;
  lokr_factor?: number;
}): number | null {
  const { rank, adapter_type: type = 'lora', lokr_dim: dim = rank, lokr_factor: factor = 8 } = input;
  if (!Number.isInteger(rank) || rank < 1 || rank > 256) return null;
  if (type !== 'lora' && type !== 'dora' && type !== 'lokr') return null;
  if (type === 'lokr') {
    if (!Number.isInteger(dim) || dim < 1 || dim > 65536) return null;
    if (factor !== -1 && (!Number.isInteger(factor) || factor < 1 || factor > 65536)) return null;
  }

  function siteFloats(width: number, output: number): number {
    if (type !== 'lokr') return rank * (width + output) + (type === 'dora' ? output : 0);

    const [m, n] = lokrSplit(width, factor);
    const [l, k] = lokrSplit(output, factor);
    const second = dim < Math.max(k, n) / 2 ? dim * (k + n) : k * n;
    return m * l + 1 + second;
  }

  // Loop visits reuse the same projections; count each block once.
  const delta = siteFloats(2048, 8192) + siteFloats(2048, 32) + siteFloats(2048, 2048);
  const attention = siteFloats(2048, 4096) + 2 * siteFloats(2048, 512) + siteFloats(2048, 2048);
  const mlp = 2 * siteFloats(2048, 6144) + siteFloats(6144, 2048);
  const fileScale = 1;
  return (fileScale + 18 * delta + 6 * attention + 24 * mlp) * Float32Array.BYTES_PER_ELEMENT;
}
