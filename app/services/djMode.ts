/** Shared DJ-mode visibility for both the player bar and the collapsed/expanded sidebar. */
let active = false;
const listeners = new Set<(value: boolean) => void>();

export const djModeOn = () => active;

export function setDjModeOn(value: boolean): void {
  if (active === value) return;
  active = value;
  listeners.forEach(listener => listener(active));
}

export function onDjMode(listener: (value: boolean) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export type DjLoad = { songId: string; deck: 'A' | 'B' };
export type DjDeckResume = { songId: string; seconds: number; nativeStem: boolean };

// Keep only the identity and playhead position from the previous DJ visit. The
// mixer, media elements and library records belong to the mounted view.
let previousDecks: Partial<Record<DjLoad['deck'], DjDeckResume>> = {};

export function rememberDjDecks(decks: typeof previousDecks): void {
  previousDecks = decks;
}

export function previousDjDeck(deck: DjLoad['deck']): DjDeckResume | undefined {
  return previousDecks[deck];
}

let pendingLoad: DjLoad | undefined;
const loadListeners = new Set<() => void>();

export function queueDjLoad(songId: string, deck: DjLoad['deck']): void {
  pendingLoad = { songId, deck };
  loadListeners.forEach(listener => listener());
}

export function takeDjLoad(): DjLoad | undefined {
  const load = pendingLoad;
  pendingLoad = undefined;
  return load;
}

export function onDjLoad(listener: () => void): () => void {
  loadListeners.add(listener);
  return () => { loadListeners.delete(listener); };
}
