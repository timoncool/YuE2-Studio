import { AUDIO_EXTENSIONS } from './audioFiles';
import { apiUrl } from './apiBase';
import { createNativePlaylist } from './nativeLibrary';

export interface AlbumFolder {
  path: string;
  name: string;
  files: File[];
}

/** The browser supplies paths relative to the selected directory. Group by the
 * containing folder, merging CD/Disc/Disk subfolders into their parent album. */
export function groupAlbumFolders(files: Iterable<File>): AlbumFolder[] {
  type AlbumTrack = { file: File; disc: number; path: string };
  const albums = new Map<string, { name: string; tracks: AlbumTrack[] }>();
  const extensions: readonly string[] = AUDIO_EXTENSIONS;
  const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  for (const file of files) {
    const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (!extensions.includes(extension)) continue;
    const relativePath = (file.webkitRelativePath || file.name).replace(/\\/g, '/');
    const parts = relativePath.split('/').filter(Boolean);
    parts.pop();
    const disc = parts.length > 1 ? /^(?:cd|disc|disk)[ _-]*(\d+)$/i.exec(parts[parts.length - 1]) : null;
    if (disc) parts.pop();
    const path = parts.join('/') || 'Imported album';
    let album = albums.get(path);
    if (!album) {
      album = { name: parts[parts.length - 1] || 'Imported album', tracks: [] };
      albums.set(path, album);
    }
    album.tracks.push({ file, disc: disc ? Number(disc[1]) : -1, path: relativePath });
  }
  return [...albums.entries()]
    .sort(([a], [b]) => compare.compare(a, b))
    .map(([path, { name, tracks }]) => ({
      path, name,
      files: tracks.sort((a, b) => a.disc - b.disc
        || compare.compare(a.file.name, b.file.name)
        || compare.compare(a.path, b.path)
        || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
        .map(track => track.file),
    }));
}

export interface AlbumImportResult {
  albums: number;
  tracks: number;
  errors: string[];
  cancelled: boolean;
}

export async function importAlbumFolders(
  folders: AlbumFolder[],
  cancelled: () => boolean,
  progress: (done: number, total: number, name: string) => void,
): Promise<AlbumImportResult> {
  const total = folders.reduce((count, folder) => count + folder.files.length, 0);
  let done = 0;
  const result: AlbumImportResult = { albums: 0, tracks: 0, errors: [], cancelled: false };
  for (const folder of folders) {
    if (cancelled()) break;
    const ids: string[] = [];
    for (const file of folder.files) {
      if (cancelled()) break;
      progress(done, total, file.name);
      try {
        const form = new FormData();
        form.append('audio', file, file.name);
        const response = await fetch(apiUrl('/v1/library/import'), { method: 'POST', body: form });
        const song = await response.json().catch(() => null);
        if (!response.ok || typeof song?.id !== 'string') throw new Error(song?.error || 'Import failed (HTTP ' + response.status + ')');
        ids.push(song.id);
        result.tracks++;
      } catch (error) {
        result.errors.push(folder.name + ' / ' + file.name + ': ' + (error instanceof Error ? error.message : String(error)));
      }
      done++;
      progress(done, total, file.name);
    }
    // Keep successful imports accessible even if cancellation or a bad file
    // interrupted this album. Never create an empty album.
    if (ids.length) {
      try {
        await createNativePlaylist(folder.name, '', ids, 'album');
        result.albums++;
      } catch (error) {
        result.errors.push(folder.name + ': album creation failed; imported tracks are still in All songs. ' + String(error));
      }
    }
  }
  result.cancelled = cancelled();
  return result;
}
