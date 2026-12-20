import { compatibleNativeStems } from './separationStems';
import { libraryChanged } from './studioQueries';

export async function saveStemMaster(
  songId: string,
  revision: string,
  mix: { levels: Record<string, number>; pans: Record<string, number> },
): Promise<void> {
  if (typeof songId !== 'string' || !songId.trim() || songId === '.' || songId === '..') {
    throw new Error('Invalid source song ID.');
  }
  if (typeof revision !== 'string' || !revision.trim()) throw new Error('Missing stem revision.');

  const { levels, pans } = mix;
  const stems = Object.keys(levels);
  const panStems = Object.keys(pans);
  if (!stems.length || compatibleNativeStems(stems).length !== stems.length ||
      panStems.length !== stems.length || !stems.every(name => panStems.includes(name))) {
    throw new Error('Expected matching levels and pans for compatible stems.');
  }
  for (const name of stems) {
    const level = levels[name];
    const pan = pans[name];
    if (!Number.isFinite(level) || level < 0 || level > 2) throw new Error(`Invalid level for ${name}.`);
    if (!Number.isFinite(pan) || pan < -1 || pan > 1) throw new Error(`Invalid pan for ${name}.`);
  }
  if (!stems.some(name => levels[name] > 0)) throw new Error('All stems are silent.');

  const response = await fetch(`/v1/library/songs/${encodeURIComponent(songId)}/stems/master`, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision, levels, pans }),
  });
  const failure = `Could not save stem master (HTTP ${response.status})`;
  const text = await response.text();
  let body: { id?: unknown; error?: unknown } | null;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`${failure}: ${text.trim() || 'Empty response'}`);
  }
  if (response.status !== 201) {
    throw new Error(`${failure}: ${typeof body?.error === 'string' ? body.error : text}`);
  }
  if (typeof body?.id !== 'string' || !body.id.trim() || body.id === songId) {
    throw new Error(`${failure}: Expected a new song ID.`);
  }
  libraryChanged();
}
