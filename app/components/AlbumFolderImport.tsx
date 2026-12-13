import React, { useRef, useState } from 'react';
import { FolderOpen, Loader2 } from 'lucide-react';
import { groupAlbumFolders, importAlbumFolders, type AlbumFolder, type AlbumImportResult } from '../services/albumFolderImport';
import { libraryChanged } from '../services/studioQueries';

export function AlbumFolderImport({ initialLocation, onImported }: { initialLocation?: string; onImported?: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);
  const [folders, setFolders] = useState<AlbumFolder[]>([]);
  const [working, setWorking] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0, name: '' });
  const [result, setResult] = useState<AlbumImportResult | null>(null);
  const [empty, setEmpty] = useState(false);
  const total = folders.reduce((count, album) => count + album.files.length, 0);
  const start = async () => {
    if (working || !total) return;
    cancelled.current = false;
    setWorking(true);
    setResult(null);
    setProgress({ done: 0, total, name: '' });
    try {
      const outcome = await importAlbumFolders(folders, () => cancelled.current, (done, total, name) => setProgress({ done, total, name }));
      setResult(outcome);
      setFolders([]);
      if (outcome.tracks) { libraryChanged(); onImported?.(); }
    } catch (error) {
      setResult({ albums: 0, tracks: 0, errors: [String(error)], cancelled: false });
      libraryChanged();
    } finally { setWorking(false); }
  };
  return <section className="space-y-3 rounded-lg border border-zinc-200 p-4 text-sm dark:border-white/10">
    <h3 className="font-semibold">Import album folders</h3>
    <p className="text-xs text-zinc-500">Choose an album folder or a parent folder containing albums. Audio is copied into Studio, and an album is created for each music folder. Original files are not modified. Importing the same folder again can create duplicates.</p>
    {initialLocation && <p className="break-all text-xs text-zinc-500">Current music location: {initialLocation}</p>}
    <input type="file" multiple hidden ref={node => {
      input.current = node;
      node?.setAttribute('webkitdirectory', '');
    }} onChange={event => {
      const groups = groupAlbumFolders(Array.from(event.target.files ?? []));
      setFolders(groups); setEmpty(!groups.length); setResult(null); event.target.value = '';
    }} />
    <button type="button" disabled={working} onClick={() => input.current?.click()} className="inline-flex items-center gap-2 rounded-lg border border-zinc-300 px-3 py-2 font-semibold hover:border-pink-400 disabled:opacity-50 dark:border-white/15"><FolderOpen size={16} /> Choose album folder</button>
    {empty && <p role="status" className="text-xs text-zinc-500">No supported audio files found.</p>}
    {folders.length > 0 && !working && <div className="space-y-2">
      <p className="font-semibold">{folders.length} album(s) · {total} track(s)</p>
      <ul className="max-h-44 space-y-1 overflow-y-auto text-xs text-zinc-500">{folders.map(folder => <li key={folder.path}>{folder.path} · {folder.files.length} tracks</li>)}</ul>
      <div className="flex gap-2"><button type="button" onClick={() => void start()} className="rounded-lg bg-pink-600 px-3 py-2 font-semibold text-white hover:bg-pink-500">Import albums</button>
        <button type="button" onClick={() => setFolders([])} className="rounded-lg px-3 py-2 text-zinc-500">Cancel</button></div>
    </div>}
    {working && <div role="status" className="space-y-2">
      <p className="flex items-center gap-2"><Loader2 size={14} className="animate-spin" />{progress.done} / {progress.total} · {progress.name}</p>
      <progress className="w-full accent-pink-500" value={progress.done} max={Math.max(1, progress.total)} />
      <button type="button" onClick={event => { cancelled.current = true; event.currentTarget.disabled = true; }} className="text-xs text-pink-500">Stop after current track</button>
    </div>}
    {result && <div role="status" className="space-y-1 text-xs">
      <p>{result.cancelled ? 'Stopped. ' : ''}Imported {result.tracks} track(s) into {result.albums} album(s).</p>
      {result.errors.length > 0 && <details><summary className="cursor-pointer text-amber-500">{result.errors.length} import problem(s)</summary><ul className="max-h-40 overflow-y-auto">{result.errors.map((error, i) => <li key={i} className="break-words">{error}</li>)}</ul></details>}
    </div>}
  </section>;
}
