/** Normalize persisted or agent-supplied counts to the same bounds as the Create form. */
export function generationCount(value: unknown, maximum: number): number {
  const limit = Number.isFinite(maximum) ? Math.max(1, Math.floor(maximum)) : 1;
  const count = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(count) ? Math.max(1, Math.min(limit, Math.trunc(count))) : 1;
}

/** A blank, negative or non-exact JS integer is not a pinned seed. Zero is valid. */
export function pinnedGenerationSeed(value: unknown): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  if (typeof value === 'string' && !/^\d+$/.test(value.trim())) return undefined;
  const seed = Number(value);
  return Number.isSafeInteger(seed) && seed >= 0 ? seed : undefined;
}

/** Blank and -1 explicitly ask for a draw. Invalid manual values must not do so. */
export function validGenerationSeedInput(value: unknown): boolean {
  if (value == null || value === -1) return true;
  if (typeof value === 'string' && ['', '-1'].includes(value.trim())) return true;
  return pinnedGenerationSeed(value) !== undefined;
}

/** Keep unrepresentable legacy seeds visible for correction instead of replacing them. */
export function generationSeedText(value: unknown): string {
  if (value == null) return '';
  const text = String(value).trim();
  return text === '-1' || text.toLowerCase() === 'random' ? '' : text;
}

/** Prefer the saved request's length, then the recording's measured length for older rows. */
export function savedSongDuration(settings: Record<string, unknown> | null | undefined, recorded?: number): number | undefined {
  for (const raw of [settings?.duration_seconds, settings?.duration, recorded]) {
    const value = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN;
    if (Number.isFinite(value) && value > 0) return value;
  }
}

export type ReuseSeedMode = 'same' | 'random';

/** A fresh song keeps the textual prompt, not the previous composed score or audio codes. */
export function reuseGenerationSettings(settings: Record<string, unknown>, mode: ReuseSeedMode = 'same'): Record<string, unknown> {
  // These settings are persisted request data. The editable replay must not
  // share nested controls or adapter slots with the library record.
  const fresh = structuredClone(settings);
  if (mode === 'same') return fresh;
  delete fresh.seed;
  delete fresh.lm_seed;
  delete fresh.semantic_tokens;
  delete fresh.audio_codes;
  delete fresh.abc;
  delete fresh.input_abc;
  if (settings.recipe) {
    delete fresh.cover_of;
    delete fresh.plan;
    if (fresh.parameters && typeof fresh.parameters === 'object' && !Array.isArray(fresh.parameters)) {
      // The catalogue keeps explicit LM seeds and re-render inputs inside parameters.
      // Omitting them lets the selected profile draw/link its own seed again.
      const parameters = fresh.parameters as Record<string, unknown>;
      delete parameters.lm_seed;
      delete parameters.music_tokens;
      delete parameters.plan;
    }
  }
  delete fresh.abc_continue;
  delete fresh.transpose;
  return fresh;
}
