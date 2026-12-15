import { knownStemKey } from './stemName';

/** A run of a tool as the service reports it: the song it works on and whether it has ended. */
export interface ToolRun {
  song_id: string | null;
  done: boolean;
}

/**
 * The songs the Tools list draws: the first `limit` matches, with the chosen one always among them - first, when it
 * would otherwise be past the limit - so the song the tools work on is never out of sight.
 */
export function shownSongs<T extends { id: string }>(matches: T[], chosen: string, limit: number): T[] {
  const first = matches.slice(0, limit);
  if (!chosen || first.some(song => song.id === chosen)) return first;
  const picked = matches.find(song => song.id === chosen);
  return picked ? [picked, ...first.slice(0, limit - 1)] : first;
}

/**
 * The song the Tools tab opens on when nothing chose one: the song a stems or MIDI run is still working on, so its
 * progress is in view at once, else the first song of the library.
 */
export function toolsSongOnOpen(playable: string[], runs: (ToolRun | null | undefined)[]): string {
  const working = runs.find(run => run && !run.done && run.song_id && playable.includes(run.song_id));
  return working?.song_id ?? playable[0] ?? '';
}

interface Derived {
  id: string;
  metadata?: unknown;
}

interface Derivation {
  from?: unknown;
  tool?: unknown;
  settings?: { stem?: unknown };
}

const derivation = (song: Derived | undefined): Derivation | null => {
  const derived = (song?.metadata as { derived?: unknown } | null | undefined)?.derived;
  return derived && typeof derived === 'object' ? (derived as Derivation) : null;
};

/** Whether a library track was made by `tool` (the service's `metadata.derived.tool`). */
export function derivedBy(song: Derived | undefined, tool: string): boolean {
  return derivation(song)?.tool === tool;
}

/** The track a restoration of `songId` made, which restoring it again replaces. */
export function restoredOf(songs: Derived[], songId: string): string | null {
  if (!songId) return null;
  return songs.find(song => {
    const derived = derivation(song);
    return derived?.tool === 'restore' && derived.from === songId;
  })?.id ?? null;
}

/** The covers made of `songId` (Create - Cover with that track), newest first: what Re-back lays its vocals over. */
export function coversOf<T extends Derived & { created_at?: string }>(songs: T[], songId: string): T[] {
  if (!songId) return [];
  return songs
    .filter(song => {
      const derived = derivation(song);
      return derived?.tool === 'cover' && derived.from === songId;
    })
    .sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
}

export function stemForRestore(songs: Derived[], chosenId: string, label: (key: string) => string): { stem: string | null; sourceId: string | null } {
  const chosen = derivation(songs.find(song => song.id === chosenId));
  if (chosen?.tool !== 'stems') return { stem: null, sourceId: null };

  const stem = chosen.settings?.stem;
  const name = typeof stem === 'string' && stem ? stem : 'other';
  const key = knownStemKey(name);
  const text = key === null ? '' : label(key);
  const stemLabel = text === key ? '' : text;

  const visited = new Set([chosenId]);
  let from = chosen.from;
  while (typeof from === 'string' && from && !visited.has(from)) {
    const source = songs.find(song => song.id === from);
    if (!source) break;
    const parent = derivation(source);
    if (parent?.tool !== 'stems') {
      return { stem: stemLabel, sourceId: parent?.tool === 'restore' ? null : source.id };
    }
    visited.add(source.id);
    from = parent.from;
  }
  return { stem: stemLabel, sourceId: null };
}

/** Why the library did not answer: its status, and its body only when it said something. */
export function libraryFailure(status: number, body: string): string {
  const said = body.trim();
  return said ? `${status} ${said}` : String(status);
}
