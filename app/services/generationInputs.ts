/** Normalize persisted or agent-supplied counts to the same bounds as the Create form. */
export function generationCount(value: unknown, maximum: number): number {
  const limit = Number.isFinite(maximum) ? Math.max(1, Math.floor(maximum)) : 1;
  const count = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(count) ? Math.max(1, Math.min(limit, Math.trunc(count))) : 1;
}

/** A blank, negative or non-exact JS integer is not a pinned seed. Zero is valid. */
export function pinnedGenerationSeed(value: unknown): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  if (typeof value === 'string' && !value.trim()) return undefined;
  const seed = Number(value);
  return Number.isSafeInteger(seed) && seed >= 0 ? seed : undefined;
}

export type ReuseSeedMode = 'same' | 'random';

/** A fresh song keeps the textual prompt, not the previous composed score or audio codes. */
export function reuseGenerationSettings(settings: Record<string, unknown>, mode: ReuseSeedMode = 'same'): Record<string, unknown> {
  if (mode === 'same') return { ...settings };
  const fresh = { ...settings };
  delete fresh.seed;
  delete fresh.lm_seed;
  delete fresh.semantic_tokens;
  delete fresh.abc;
  delete fresh.input_abc;
  if (settings.recipe) delete fresh.cover_of;
  delete fresh.abc_continue;
  delete fresh.transpose;
  return fresh;
}
