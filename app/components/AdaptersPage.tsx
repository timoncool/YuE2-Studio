import { NumberField } from './NumberField';
import { FIELD_CONTROL, FieldHint, FieldLabel } from './kit/FieldLabel';
import { Dialog } from './kit/Dialog';
import { saveFile } from '../services/saveFile';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, CheckSquare, ChevronDown, Download, ExternalLink, FileUp, FolderOpen, Heart, Layers, Loader2, Pencil, Search, Square, Trash2, X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { poll } from '../services/poll';
import { MUSIC_CATALOGUE_CHANGED } from '../services/nativeMusicProfiles';
import { openExternal } from '../services/externalLinks';
import { ConfirmDialog } from './ConfirmDialog';
import { TrainingPanel } from './TrainingPanel';
import { CatalogCard as KitCatalogCard } from './kit/Catalog';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';
import { Hint } from './kit/Hint';
import { WorkProgress } from './WorkProgress';
import { ErrorNote, FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { Notice } from './kit/Notice';
import {
  ADAPTER_FAMILIES,
  type AdapterFamily,
  AdapterSlot,
  AdapterState,
  DitFamily,
  InstalledAdapter,
  OfferedAdapter,
  HubListing,
  HUB_FAMILIES,
  type HubFamily,
  type HubFile,
  HubRepo,
  cancelAdapterDownload,
  hubFiles,
  installHubAdapters,
  looksLikeHubReference,
  searchHub,
  deleteAdapter,
  familyLabel,
  fetchAdapters,
  importAdapter,
  installCatalogAdapters,
  localized,
  megabytes,
  updateAdapter,
  importAdapterFolder,
} from '../services/adapters';

/**
 * The LoRA page: what is installed, what the catalogue offers, and the user's
 * own files. Picking adapters for a song happens on the create page; here they
 * are fetched, named and given the strength they start at.
 */

const CARD = 'rounded-2xl border border-zinc-200 bg-zinc-50 p-4 dark:border-white/10 dark:bg-white/3';
const CONTROL = FIELD_CONTROL;
const OUTLINE =
  'inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-semibold text-zinc-700 hover:border-pink-400 hover:text-pink-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10 dark:text-zinc-200';
const KIND_ORDER = ['trained', 'quality', 'style', 'artist', 'composition', 'sound', 'slider', 'other'];
const CATALOGUE_SOURCES = { hugging_face: 'Hugging Face', kaggle: 'Kaggle' } as const;

type Tab = 'installed' | 'catalog' | 'hub' | 'training';

const byKind = <T extends { kind: string }>(list: T[]) =>
  [...list].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));

function useStrings() {
  const { t, language } = useI18n();
  return { t, language, tt: t as unknown as (key: string) => string };
}

/** What a slot changes, in words: the engine names the slot, the role names what it does. */
function slotLabel(tt: (key: string) => string, slots: AdapterSlot[], id: string): string {
  const role = slots.find(slot => slot.id === id)?.role;
  return role ? tt(`adapterRole_${role}`) : id;
}

/** The DiT width an adapter fits, amber when the studio renders with the other one. */
const FamilyBadge: React.FC<{ model?: DitFamily | null; current?: DitFamily | null }> = ({ model, current }) => {
  if (!model) return null;
  const other = model !== 'lm' && current && current !== model;
  return (
    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold tracking-wide ${other ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300' : 'bg-zinc-200/70 text-zinc-600 dark:bg-white/10 dark:text-zinc-300'}`}>
      {familyLabel(model)}
    </span>
  );
};

/** Why an adapter will not apply to the model the studio renders with now. */
const FamilyNote: React.FC<{ model?: DitFamily | null; current?: DitFamily | null }> = ({ model, current }) => {
  const { t } = useStrings();
  if (!model || model === 'lm' || !current || current === model) return null;
  return (
    <div className="mt-2"><Notice variant="plain" role={null} text={t('adaptersFamilyOther').replace('{model}', familyLabel(model)).replace('{current}', familyLabel(current))} /></div>
  );
};

const Popularity: React.FC<{ likes: number; downloads: number }> = ({ likes, downloads }) => {
  const { t } = useStrings();
  return (
    <>
      {likes > 0 && <span className="inline-flex items-center gap-0.5" title={t('adaptersLikes')}><Heart size={10} />{likes}</span>}
      {downloads > 0 && <span className="inline-flex items-center gap-0.5" title={t('adaptersDownloads')}><Download size={10} />{downloads}</span>}
    </>
  );
};

const KindBadge: React.FC<{ kind: string }> = ({ kind }) => {
  const { tt } = useStrings();
  return (
    <span className="rounded-full bg-pink-500/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-pink-600 dark:text-pink-300">
      {tt(`adapterKind_${kind}`) || kind}
    </span>
  );
};

const SlotBadges: React.FC<{ ids: string[]; slots: AdapterSlot[] }> = ({ ids, slots }) => {
  const { t, tt } = useStrings();
  if (ids.length === 0) return <span className="text-[11px] text-zinc-400">{t('adaptersNotChecked')}</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {ids.map(id => (
        <span
          key={id}
          title={tt(`adapterRoleHint_${slots.find(slot => slot.id === id)?.role ?? ''}`)}
          className="rounded-md border border-zinc-200 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-600 dark:border-white/10 dark:text-zinc-300"
        >
          {slotLabel(tt, slots, id)}
        </span>
      ))}
    </span>
  );
};

const CatalogCard: React.FC<{
  entry: OfferedAdapter;
  slots: AdapterSlot[];
  current?: DitFamily | null;
  selected: boolean;
  downloading: boolean;
  onToggle: () => void;
}> = ({ entry, slots, current, selected, downloading, onToggle }) => {
  const { t, language } = useStrings();
  return (
    <KitCatalogCard
      selected={selected}
      title={localized(entry.name, language)}
      meta={<>
        <span>{[entry.author, entry.trigger, ...(entry.sources ?? []).map(source => CATALOGUE_SOURCES[source])].filter(Boolean).join(' · ')}</span>
        <Popularity likes={entry.likes} downloads={entry.downloads} />
      </>}
      badges={<><FamilyBadge model={entry.model} current={current} /><KindBadge kind={entry.kind} /></>}
      description={localized(entry.description, language)}
      note={<FamilyNote model={entry.model} current={current} />}
      footer={<SlotBadges ids={entry.slots} slots={slots} />}
      page={entry.page} pageLabel={t('adaptersAuthorPage')} onOpenPage={openExternal}
      action={entry.installed ? (
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400"><Check size={13} />{t('adaptersInstalled')}</span>
          ) : downloading ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-pink-600 dark:text-pink-300"><Loader2 size={13} className="animate-spin" />{t('adaptersDownloading')}</span>
          ) : (
            <button type="button" role="checkbox" aria-checked={selected} onClick={onToggle} className={`${OUTLINE} ${selected ? 'border-pink-400 text-pink-600 dark:border-pink-500/60 dark:text-pink-300' : ''}`}>
              {selected ? <CheckSquare size={13} /> : <Square size={13} />}
              {megabytes(entry.bytes, language)}
            </button>
          )}
    />
  );
};

const InstalledCard: React.FC<{
  library: AdapterFamily;
  adapter: InstalledAdapter;
  slots: AdapterSlot[];
  current?: DitFamily | null;
  onDelete: () => void;
  onSaved: () => void;
  onError: (message: string) => void;
}> = ({ library, adapter, slots, current, onDelete, onSaved, onError }) => {
  const { t, tt, language } = useStrings();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [trigger, setTrigger] = useState('');
  const [scales, setScales] = useState<Record<string, number>>({});
  const range = adapter.range ?? [0, 1.5];

  // Editing starts from what is stored now, not from what was stored when the card first drew.
  const startEditing = () => {
    setName(localized(adapter.name, language));
    setTrigger(adapter.trigger ?? '');
    const start: Record<string, number> = {};
    for (const slot of adapter.slots) start[slot] = adapter.scales[slot] ?? 1;
    setScales(start);
    setEditing(true);
  };

  const save = async () => {
    try {
      await updateAdapter(adapter.id, { name, trigger, scales }, library);
      setEditing(false);
      onSaved();
    } catch (problem) {
      onError(problem instanceof Error ? problem.message : String(problem));
    }
  };

  const description = localized(adapter.description, language);
  return (
    <section className={CARD}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          {editing ? (
            <input value={name} onChange={event => setName(event.target.value)} aria-label={t('adaptersRename')} className={CONTROL} />
          ) : (
            <p className="flex items-center gap-2 truncate text-sm font-semibold text-zinc-900 dark:text-white">
              <Layers size={15} className="shrink-0 text-pink-500" />
              {localized(adapter.name, language)}
            </p>
          )}
          <p className="mt-1 text-[11px] text-zinc-500">
            {adapter.author ? `${adapter.author} · ` : ''}{megabytes(adapter.bytes, language)}
            {!editing && adapter.trigger ? ` · ${adapter.trigger}` : ''}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <FamilyBadge model={adapter.model} current={current} />
          <KindBadge kind={adapter.kind} />
          {adapter.page && (
            <button type="button" onClick={() => openExternal(adapter.page!)} className={OUTLINE} title={t('adaptersAuthorPage')}><ExternalLink size={13} /></button>
          )}
          {editing && (
            <button type="button" onClick={() => setEditing(false)} className={OUTLINE} title={t('adaptersCancel')}><X size={13} /></button>
          )}
          <button type="button" onClick={() => (editing ? void save() : startEditing())} className={OUTLINE} title={editing ? t('adaptersSave') : t('adaptersRename')}>
            {editing ? <Check size={13} /> : <Pencil size={13} />}
          </button>
          {library === 'yue2-cpp' && adapter.kind === 'trained' && (
            <button
              type="button"
              onClick={() => void saveFile(`${localized(adapter.name, language).replace(/[\\/:*?"<>|·]+/g, ' ').replace(/\s+/g, ' ').trim() || adapter.id} ComfyUI.safetensors`, { url: `/v1/adapters/${encodeURIComponent(adapter.id)}/comfyui` })}
              className={OUTLINE}
              title={t('adaptersExportComfyHint')}
            >
              <Download size={13} />ComfyUI
            </button>
          )}
          <button type="button" onClick={onDelete} className={`${OUTLINE} hover:border-rose-400 hover:text-rose-600`} title={t('adaptersDelete')}><Trash2 size={13} /></button>
        </div>
      </div>

      {description && <p className="mt-2 text-xs leading-5 text-zinc-600 dark:text-zinc-300">{description}</p>}
      <FamilyNote model={adapter.model} current={current} />
      {adapter.error && (
        <div className="mt-2"><ErrorNote compact text={t('adaptersBrokenFiles')} detail={adapter.error} /></div>
      )}

      <div className="mt-3"><SlotBadges ids={adapter.slots} slots={slots} /></div>

      {editing && (
        <div className="mt-3 space-y-3">
          <label className="block">
            <span className="text-[11px] font-bold uppercase tracking-wide text-zinc-500">{t('adaptersTrigger')}</span>
            <input value={trigger} onChange={event => setTrigger(event.target.value)} className={`${CONTROL} mt-1`} />
            <span className="mt-1 block text-[11px] leading-4 text-zinc-500">{t('adaptersTriggerHint')}</span>
          </label>
          {adapter.slots.length > 0 && (
            <div>
              <span className="text-[11px] font-bold uppercase tracking-wide text-zinc-500">{t('adaptersDefaultStrength')}</span>
              {adapter.slots.map(slot => (
                <div key={slot} className="mt-2">
                  <div className="flex items-baseline justify-between text-[11px] text-zinc-600 dark:text-zinc-300">
                    <span>{slotLabel(tt, slots, slot)}</span>
                    <NumberField value={scales[slot] ?? 1} min={range[0]} max={range[1]} step={0.05} label={slotLabel(tt, slots, slot)} onChange={value => setScales(current => ({ ...current, [slot]: value }))} />
                  </div>
                  <input
                    type="range"
                    min={range[0]}
                    max={range[1]}
                    step={0.05}
                    value={scales[slot] ?? 1}
                    aria-label={slotLabel(tt, slots, slot)}
                    onChange={event => setScales(current => ({ ...current, [slot]: Number(event.target.value) }))}
                    className="mt-1 h-1 w-full cursor-pointer accent-pink-500"
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
};

/**
 * Adapters on Hugging Face: a search over the ones tagged for this model, or a
 * link pasted straight in. A repository opens into its weight files; the
 * ticked ones download together, each becoming its own adapter.
 */
type HubProps = { current?: DitFamily | null; downloading: boolean };
const HubPanel: React.FC<HubProps & { families?: Record<string, string>; sequence?: number }> = ({ families = HUB_FAMILIES, sequence, ...props }) => {
  const [selected, setFamily] = useState<HubFamily>('yue2-cpp');
  const ids = Object.keys(families);
  const family = ids.includes(selected) ? selected : ids[0];
  if (!family) return null;
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {ids.map(id => (
          <button type="button" key={id} aria-pressed={family === id} onClick={() => setFamily(id)}
            className={`${OUTLINE} aria-pressed:border-pink-500 aria-pressed:bg-pink-500/10 aria-pressed:text-pink-600 dark:aria-pressed:text-pink-300`}>
            {families[id] || HUB_FAMILIES[id] || id}
          </button>
        ))}
      </div>
      <HubResults key={JSON.stringify([family, sequence])} family={family} {...props} />
    </>
  );
};

const selectable = (file: HubFile) => !file.installed && !file.built_in && !file.problem && !!file.slots?.length;

const HubResults: React.FC<HubProps & { family: HubFamily }> = ({ family, current, downloading }) => {
  const { t } = useStrings();
  const { language } = useI18n();
  const [query, setQuery] = useState('');
  const [error, setError] = useState<Failure | null>(null);
  const [repos, setRepos] = useState<HubRepo[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [open, setOpen] = useState<HubListing | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [starting, setStarting] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const serial = useRef(0);
  const openRepo = useCallback(async (reference: string) => {
    const request = ++serial.current;
    setOpening(reference);
    setOpen(null);
    setPicked([]);
    setSearching(false);
    setError(null);
    try {
      const { listing, file } = await hubFiles(reference, family);
      if (request !== serial.current) return;
      setOpen(listing);
      setPicked(file && listing.files.some(entry => entry.path === file && selectable(entry)) ? [file] : []);
    } catch (problem) {
      if (request === serial.current) setError(failureOf('hubOpen', problem));
    } finally {
      if (request === serial.current) setOpening(null);
    }
  }, [family]);

  const search = useCallback(async (text: string) => {
    if (looksLikeHubReference(text)) return openRepo(text.trim());
    const request = ++serial.current;
    setOpening(null);
    setSearching(true);
    setError(null);
    try {
      const rows = await searchHub(text, family);
      if (request === serial.current) setRepos(rows);
    } catch (problem) {
      if (request === serial.current) setError(failureOf('hubSearch', problem));
    } finally {
      if (request === serial.current) setSearching(false);
    }
  }, [family, openRepo]);

  useEffect(() => {
    setOpen(null);
    setPicked([]);
    setRepos(null);
    const timer = window.setTimeout(() => void search(query), query ? 400 : 0);
    return () => { ++serial.current; window.clearTimeout(timer); };
  }, [query, search]);

  const files = open?.files ?? [];
  const chosen = files.filter(file => selectable(file) && picked.includes(file.path));
  const download = async () => {
    if (!open || !chosen.length || starting || downloading) return;
    setStarting(true);
    setError(null);
    try {
      await trackInstall(
        installHubAdapters(open.repo, chosen.map(file => file.path), family, open.revision),
        chosen.map(file => file.adapter_id),
      );
      if (mounted.current) setPicked([]);
    } catch (problem) {
      if (mounted.current) setError(failureOf('loraDownload', problem));
    } finally {
      if (mounted.current) setStarting(false);
    }
  };

  return (
    <>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('adaptersHubHint')}{' '}<Hint text={t('adaptersHubHintMore')} /></p>
      <form onSubmit={event => { event.preventDefault(); void search(query); }} className="relative">
        <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
        <input value={query} onChange={event => setQuery(event.target.value)} placeholder={t('adaptersHubSearch')} aria-label={t('adaptersHubSearch')} className={`${CONTROL} pl-9 pr-9`} />
        {query && (
          <button type="button" onClick={() => setQuery('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200" aria-label={t('adaptersCancel')}>
            <X size={15} />
          </button>
        )}
      </form>
      {error && <FailureNote failure={error} onClose={() => setError(null)} />}
      {searching && <p className="flex items-center gap-2 text-sm text-zinc-500"><Loader2 size={14} className="animate-spin" />{t('adaptersHubSearching')}</p>}
      {repos && !searching && repos.length === 0 && !open && <p className="text-sm text-zinc-500">{t('adaptersHubEmpty')}</p>}
      <div className="space-y-3">
        {[...(open && !(repos ?? []).some(repo => repo.repo === open.repo) ? [{ repo: open.repo, author: open.repo.split('/')[0], likes: 0, downloads: 0, tags: [] } as HubRepo] : []), ...(repos ?? [])].map(repo => {
          const expanded = open?.repo === repo.repo;
          return (
            <section key={repo.repo} className={`${CARD} ${expanded ? 'border-pink-400 dark:border-pink-500/60' : ''}`}>
              <button type="button" onClick={() => (expanded ? setOpen(null) : void openRepo(repo.repo))} className="flex w-full items-start justify-between gap-3 text-left" aria-expanded={expanded}>
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-zinc-900 dark:text-white">{repo.repo.split('/')[1]}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-zinc-500">
                    <span>{repo.author}</span>
                    <Popularity likes={repo.likes} downloads={repo.downloads} />
                    {repo.updated && <span>{new Date(repo.updated).toLocaleDateString()}</span>}
                  </p>
                  {repo.tags.length > 0 && (
                    <span className="mt-1.5 flex flex-wrap gap-1">
                      {repo.tags.map(tag => <span key={tag} className="rounded-md border border-zinc-200 px-1.5 py-0.5 text-[10px] text-zinc-500 dark:border-white/10">{tag}</span>)}
                    </span>
                  )}
                </div>
                {opening === repo.repo ? <Loader2 size={15} className="mt-0.5 shrink-0 animate-spin text-pink-500" /> : <ChevronDown size={15} className={`mt-0.5 shrink-0 text-zinc-400 transition-transform ${expanded ? 'rotate-180' : ''}`} />}
              </button>
              {expanded && open && (
                <div className="mt-3 space-y-1.5 border-t border-zinc-200 pt-3 dark:border-white/10">
                  {files.length === 0 && <p className="text-xs text-zinc-500">{t('adaptersHubNoFiles')}</p>}
                  {/* said once for the repository, the amber size on each file marks which */}
                  {family === 'acestep-cpp' && <FamilyNote model={files.find(file => !file.problem && file.model && file.model !== 'lm' && file.model !== current)?.model} current={current} />}
                  {files.map(file => (
                    <div key={file.path} className="flex items-center justify-between gap-3">
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="min-w-0 truncate text-xs text-zinc-700 dark:text-zinc-200" title={file.path}>{file.path}</span>
                          {family === 'acestep-cpp' && <FamilyBadge model={file.model} current={current} />}
                          {!!file.slots?.length && <span className="shrink-0 text-xs uppercase">{file.slots.join(' + ')}</span>}
                          {file.format && <span className="shrink-0 text-[10px] uppercase text-zinc-400">{file.format}</span>}
                        </span>
                        {file.problem ? (
                          <span className="mt-0.5 block"><ErrorNote compact text={t('adaptersHubProblem')} detail={file.problem} /></span>
                        ) : file.model === 'lm' ? (
                          <span className="mt-0.5 block text-[11px] text-zinc-500">{t('adaptersHubPlanner')}</span>
                        ) : !file.model && !file.slots?.length ? (
                          <span className="mt-0.5 block text-[11px] text-zinc-500">{t('adaptersHubUnknown')}</span>
                        ) : null}
                      </span>
                      {file.built_in ? (
                        <span className="shrink-0 text-right text-[11px] text-zinc-500 dark:text-zinc-400">{t('adaptersHubBuiltIn')}</span>
                      ) : file.installed ? (
                        <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400"><Check size={13} />{t('adaptersInstalled')}</span>
                      ) : (
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={picked.includes(file.path)}
                          disabled={!selectable(file) || starting}
                          onClick={() => setPicked(current => (current.includes(file.path) ? current.filter(path => path !== file.path) : [...current, file.path]))}
                          className={`${OUTLINE} shrink-0 ${picked.includes(file.path) ? 'border-pink-400 text-pink-600 dark:border-pink-500/60 dark:text-pink-300' : ''}`}
                        >
                          {picked.includes(file.path) ? <CheckSquare size={13} /> : <Square size={13} />}
                          {megabytes(file.bytes, language)}
                        </button>
                      )}
                    </div>
                  ))}
                  <button type="button" onClick={() => openExternal(open.page)} className={`${OUTLINE} mt-2`}><ExternalLink size={13} />{t('adaptersHubOpen')}</button>
                </div>
              )}
            </section>
          );
        })}
      </div>
      {!downloading && chosen.length > 0 && (
        <div className="sticky bottom-0 -mx-1 bg-white/90 px-1 py-3 backdrop-blur-sm dark:bg-suno/90">
          <PrimaryButton onClick={() => void download()} disabled={starting}>
            {starting ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
            {t('adaptersDownloadSelected')} · {chosen.length} · {megabytes(chosen.reduce((sum, file) => sum + file.bytes, 0), language)}
          </PrimaryButton>
        </div>
      )}
    </>
  );
};

// The server has one download queue across families. Keep its poll alive across
// navigation only until a read started after the POST sees the queue idle.
let page: {
  library: AdapterFamily;
  update: (state: AdapterState) => void;
  progress: (download: AdapterState['download'], owner?: AdapterFamily | 'hub') => void;
  checking: (value: boolean) => void;
  fail: (problem: unknown) => void;
} | null = null;
let latestRefresh = 0;
let latestContentRead = 0;
let pollingLibrary: AdapterFamily = 'yue2-cpp';
let pendingDownload = false;
let queueLibrary: AdapterFamily = 'yue2-cpp';
type DownloadOwner = AdapterFamily | 'hub';
let downloadOwner: DownloadOwner | undefined;
type Submission = { ids: Set<string>; observed: boolean };
const submitting = new Set<Submission>();
let alreadyNotified = false;
let stopPoll: (() => void) | null = null;
let backgroundErrors = 0;
let lastContentLibrary: AdapterFamily = 'yue2-cpp';

function readLibrary(session: NonNullable<typeof page>) {
  const contentRead = ++latestContentRead;
  const read = fetchAdapters(session.library);
  void read.then(state => {
    if (contentRead === latestContentRead && session === page) {
      lastContentLibrary = session.library;
      session.update(state);
    }
  }, problem => {
    if (contentRead === latestContentRead && session === page) session.fail(problem);
  });
  return read;
}

async function refresh(readContent = true) {
  const request = ++latestRefresh;
  let source = pendingDownload ? queueLibrary : pollingLibrary;
  // A different library can be unavailable without interrupting the accepted download.
  const session = page;
  const content = session && session.library !== source && readContent ? readLibrary(session) : null;
  if (session?.library === source) ++latestContentRead;
  const endpoints = new Set<AdapterFamily>([source]);
  if (pendingDownload) {
    if (session) endpoints.add(session.library);
    endpoints.add('yue2-cpp');
    endpoints.add(lastContentLibrary);
  }

  // Only the shared queue can be read from a different endpoint.
  let next: AdapterState | undefined;
  let failure: unknown;
  for (const endpoint of endpoints) {
    try {
      next = await (endpoint === session?.library && content ? content : fetchAdapters(endpoint));
      source = endpoint;
      break;
    } catch (problem) {
      if (request !== latestRefresh) return;
      if (endpoint === page?.library && !content) page.fail(problem);
      failure = problem;
    }
  }
  if (request !== latestRefresh) return;
  if (!next) {
    if (!page && pendingDownload && ++backgroundErrors >= 3) {
      stopPoll?.();
      stopPoll = null;
      console.error('LoRA download status unavailable', failure);
    }
    return;
  }
  backgroundErrors = 0;
  if (page?.library === source && !content) {
    lastContentLibrary = source;
    page.update(next);
  }
  page?.checking(false);
  const progress = next.download;
  const active = progress !== null && !progress.done;
  if (active) {
    queueLibrary = source;
    if (!pendingDownload) downloadOwner = undefined;
    alreadyNotified = false;
    const installing = new Set(next.installing);
    for (const submission of submitting) {
      if (installing.size > 0 && installing.size === submission.ids.size &&
          next.installing.every(id => submission.ids.has(id))) {
        submission.observed = true;
      }
    }
  } else if (!progress?.error) {
    downloadOwner = undefined;
  }
  page?.progress(progress, downloadOwner);
  if (active !== pendingDownload) {
    pendingDownload = active;
    schedulePoll(true);
    if (!active) {
      if (page && page.library !== source) readLibrary(page);
      if (!alreadyNotified) window.dispatchEvent(new CustomEvent('yue:adapters-changed'));
      alreadyNotified = false;
    }
  }
}

function schedulePoll(afterRead = false) {
  stopPoll?.();
  let first = true;
  stopPoll = page || pendingDownload ? poll(async () => {
    if (afterRead) {
      afterRead = false;
      return;
    }
    await refresh(first);
    first = false;
  }, pendingDownload ? 1000 : 5000) : null;
}

async function trackInstall(post: Promise<void>, ids: string[], owner: DownloadOwner = 'hub') {
  const submission = { ids: new Set(ids), observed: false };
  submitting.add(submission);
  try {
    await post;
  } finally {
    submitting.delete(submission);
  }
  // Always read after acceptance, even if the poll already saw these assets finish.
  alreadyNotified = submission.observed && !pendingDownload;
  queueLibrary = owner === 'hub' ? 'yue2-cpp' : owner;
  downloadOwner = owner;
  pendingDownload = true;
  page?.checking(true);
  backgroundErrors = 0;
  schedulePoll();
}

export function AdaptersPage(): React.ReactElement {
  const [library, setLibrary] = useState<AdapterFamily>('yue2-cpp');
  const [tab, setTab] = useState<Tab>('installed');
  const [hub, setHub] = useState<Pick<AdapterState, 'hub_families' | 'catalogue_sequence' | 'model'>>({});
  const opened = useRef(false);
  const restoreFocus = useRef(false);
  const activeButton = useRef<HTMLButtonElement>(null);
  React.useLayoutEffect(() => {
    if (restoreFocus.current) activeButton.current?.focus();
    restoreFocus.current = false;
  }, [library]);
  return <LibraryPage key={library} library={library} tab={tab} hub={hub}
    activeButton={activeButton}
    onTab={next => {
      opened.current = true;
      setTab(next);
    }}
    onLibrary={next => {
      if (next === library) return;
      restoreFocus.current = true;
      opened.current = true;
      setLibrary(next);
    }}
    onRead={state => {
      const { hub_families, catalogue_sequence } = state;
      setHub(previous => ({ hub_families, catalogue_sequence, model: library === 'yue2-cpp' ? state.model : previous.model }));
      if (!opened.current) {
        opened.current = true;
        if (!state.installed.length) setTab('catalog');
      }
    }} />;
}

function LibraryPage({ library, tab, hub, activeButton, onTab: setTab, onLibrary, onRead }: {
  activeButton: React.Ref<HTMLButtonElement>;
  library: AdapterFamily;
  tab: Tab;
  hub: Pick<AdapterState, 'hub_families' | 'catalogue_sequence' | 'model'>;
  onTab: (tab: Tab) => void;
  onLibrary: (library: AdapterFamily) => void;
  onRead: (state: AdapterState) => void;
}): React.ReactElement {
  const { t, tt, language } = useStrings();
  const isYue = library === 'yue2-cpp';
  const [state, setState] = useState<AdapterState | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  const [importName, setImportName] = useState('');
  const [importing, setImporting] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [deleting, setDeleting] = useState<InstalledAdapter | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [starting, setStarting] = useState(false);
  const [checking, setChecking] = useState(pendingDownload);
  const [queue, setQueue] = useState<{ download: AdapterState['download']; owner?: DownloadOwner }>({ download: null });
  const [catalogQuery, setCatalogQuery] = useState('');
  const [family, setFamily] = useState<DitFamily | 'all'>('all');
  const filePicker = useRef<HTMLInputElement | null>(null);
  const update = useCallback((next: AdapterState) => {
    setState(next);
    setError(current => current?.key === 'loraLoad' ? null : current);
  }, []);

  useEffect(() => {
    const session: NonNullable<typeof page> = {
      library, update, checking: setChecking,
      progress: (download, owner) => setQueue({ download, owner }),
      fail: problem => setError(failureOf('loraLoad', problem)),
    };
    page = session;
    backgroundErrors = 0;
    const switched = pollingLibrary !== library;
    pollingLibrary = library;
    if (!stopPoll || switched) schedulePoll();
    else if (pendingDownload && queueLibrary !== library) readLibrary(session);
    const applied = () => {
      setSelected([]);
      void refresh().catch(session.fail);
    };
    window.addEventListener(MUSIC_CATALOGUE_CHANGED, applied);
    return () => {
      page = null;
      if (!pendingDownload) {
        ++latestRefresh;
        stopPoll?.();
        stopPoll = null;
      }
      window.removeEventListener(MUSIC_CATALOGUE_CHANGED, applied);
    };
  }, []);

  const { download } = queue;
  const downloading = Boolean(download && !download.done);

  useEffect(() => {
    if (state) onRead(state);
  }, [state]);

  const libraryChanged = () => {
    window.dispatchEvent(new CustomEvent('yue:adapters-changed'));
    if (page?.library === library) void refresh().catch(page.fail);
  };

  const importFolder = async () => {
    setImporting(true);
    setError(null);
    try {
      const answer = await importAdapterFolder();
      if (!answer.picked) return;
      if (page?.update === update) setTab('installed');
      const copied = answer.imported.filter(entry => entry.copied).map(entry => entry.name);
      const taken = answer.imported.filter(entry => !entry.already).length;
      const already = answer.imported.length - taken;
      const message = answer.imported.length === 0
        ? t('adaptersFolderNone')
        : [
          taken ? t('adaptersFolderImported').replace('{count}', String(taken)) : '',
          already ? t('adaptersFolderAlready').replace('{count}', String(already)) : '',
          copied.length ? t('adaptersFolderCopied').replace('{names}', copied.join(', ')) : '',
        ].filter(Boolean).join(' ');
      window.dispatchEvent(new CustomEvent('yue:toast', { detail: { message, type: answer.imported.length ? 'success' : 'info' } }));
      libraryChanged();
    } catch (problem) {
      setError(failureOf('loraImport', problem));
    } finally {
      setImporting(false);
    }
  };

  const importFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setImporting(true);
    setError(null);
    try {
      await importAdapter(importName.trim(), files);
      setImportName('');
      if (page?.update === update) setTab('installed');
      window.dispatchEvent(new CustomEvent('yue:toast', { detail: { message: t('adaptersImported'), type: 'success' } }));
      libraryChanged();
    } catch (problem) {
      setError(failureOf('loraImport', problem));
    } finally {
      setImporting(false);
      setImportOpen(false);
      if (filePicker.current) filePicker.current.value = '';
    }
  };

  const confirmDelete = async () => {
    const target = deleting;
    setDeleting(null);
    if (!target) return;
    try {
      await deleteAdapter(target.id, library);
      libraryChanged();
    } catch (problem) {
      setError(failureOf('loraDelete', problem));
    }
  };

  const slots = state?.slots ?? [];
  const current = isYue ? state?.model ?? null : null;
  const families = [...new Set((state?.catalog ?? []).map(entry => entry.model).filter((model): model is DitFamily => Boolean(model)))];
  const words = catalogQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  // the adapters that fit the model in use first, then by kind, the most liked and downloaded first within each
  const offered = (state?.catalog ?? [])
    .filter(entry => family === 'all' || entry.model === family)
    .filter(entry => {
      const sources = (entry.sources ?? []).map(source => CATALOGUE_SOURCES[source]);
      const text = [localized(entry.name, language), localized(entry.description, language), entry.author, entry.trigger, tt(`adapterKind_${entry.kind}`), ...sources].join(' ').toLowerCase();
      return words.every(word => text.includes(word));
    })
    .sort((a, b) =>
      Number(b.model === current) - Number(a.model === current)
      || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
      || b.likes - a.likes
      || b.downloads - a.downloads);
  // what is ticked goes down even when a search hides it
  const chosen = (state?.catalog ?? []).filter(entry => selected.includes(entry.id) && !entry.installed);
  const toggle = (id: string) => setSelected(current => (current.includes(id) ? current.filter(value => value !== id) : [...current, id]));
  const missing = offered.filter(entry => !entry.installed);
  const allChosen = missing.length > 0 && missing.every(entry => selected.includes(entry.id));
  const toggleAll = () => setSelected(allChosen ? [] : missing.map(entry => entry.id));

  const downloadSelected = async () => {
    setStarting(true);
    setError(null);
    try {
      const ids = chosen.map(entry => entry.id);
      await trackInstall(installCatalogAdapters(ids, library), ids, library);
      if (page?.update === update) setSelected([]);
    } catch (problem) {
      if (page?.update === update) setError(failureOf('loraDownload', problem));
    } finally {
      if (page?.update === update) setStarting(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-white px-5 py-6 dark:bg-suno md:px-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-pink-500">{t('adaptersEyebrow')}</p>
          <h1 className="mt-1 text-2xl font-bold text-zinc-950 dark:text-white">{t('adaptersHeading')}</h1>
          <p className="mt-2 max-w-3xl text-sm text-zinc-600 dark:text-zinc-400">{t('adaptersIntro')}</p>
        </div>

        <div role="tablist" className="flex rounded-lg bg-zinc-100 p-1 dark:bg-white/5">
          {(['installed', 'catalog', 'hub', 'training'] as Tab[]).map(value => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={tab === value}
              onClick={() => setTab(value)}
              className={`flex-1 rounded-md py-1.5 text-xs font-semibold transition-all ${tab === value ? 'bg-white text-black shadow-xs dark:bg-zinc-800 dark:text-white' : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-300'}`}
            >
              {value === 'installed' ? `${t('adaptersInstalledTab')} · ${state?.installed.length ?? 0}` : value === 'catalog' ? t('adaptersCatalogTab') : value === 'hub' ? t('adaptersHubTab') : t('trainingNav')}
            </button>
          ))}
        </div>

        {(tab === 'installed' || tab === 'catalog') && (
          <div className="flex flex-wrap gap-2">
            {ADAPTER_FAMILIES.map(id => (
              <button type="button" key={id} aria-pressed={library === id} onClick={() => onLibrary(id)}
                ref={library === id ? activeButton : undefined}
                className={`${OUTLINE} aria-pressed:border-pink-500 aria-pressed:bg-pink-500/10 aria-pressed:text-pink-600 dark:aria-pressed:text-pink-300`}>
                {HUB_FAMILIES[id]}
              </button>
            ))}
          </div>
        )}

        {download && !download.done && (
          <div className={CARD}>
            <WorkProgress label={`${t('adaptersDownloading')} · ${megabytes(download.downloaded_bytes, language)} / ${megabytes(download.total_bytes, language)}`}
              percent={Math.min(100, Math.floor((100 * download.downloaded_bytes) / Math.max(1, download.total_bytes)))} />
            <SecondaryButton onClick={() => void cancelAdapterDownload()} className="mt-3"><X size={13} />{t('adaptersCancel')}</SecondaryButton>
          </div>
        )}
        {download?.done && download.error && download.error !== 'cancelled' &&
          (queue.owner === 'hub' ? tab === 'hub' : queue.owner === library && tab !== 'hub') && (
          <FailureNote failure={{ key: 'loraDownload', detail: download.error }} />
        )}

        {tab === 'installed' && (
          <>
            {isYue && <>
            <div className="flex flex-wrap justify-end gap-2">
              <SecondaryButton onClick={() => setImportOpen(true)} disabled={importing}>
                {importing ? <Loader2 size={14} className="animate-spin" /> : <FileUp size={14} />}
                {importing ? t('adaptersImporting') : t('adaptersImport')}
              </SecondaryButton>
              <SecondaryButton onClick={() => void importFolder()} disabled={importing}>
                <FolderOpen size={14} />
                {t('adaptersFolder')}
              </SecondaryButton>
              <input
                ref={filePicker}
                type="file"
                multiple
                accept=".safetensors,.json"
                className="hidden"
                onChange={event => void importFiles(Array.from(event.target.files ?? []))}
              />
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              {t('adaptersFolderHint')}{' '}<Hint text={t('adaptersFolderHintMore')} />
            </p>
            {importOpen && (
              <Dialog title={t('adaptersImport')} closeLabel={t('adaptersCancel')} onClose={() => setImportOpen(false)}>
                <div className="px-5 py-4">
                  <label className="block">
                    <FieldLabel>{t('adaptersImportName')}</FieldLabel>
                    <FieldHint>{t('adaptersImportHint')}{' '}<Hint text={t('adaptersImportHintMore')} /></FieldHint>
                    <input
                      value={importName}
                      onChange={event => setImportName(event.target.value)}
                      className={CONTROL}
                    />
                  </label>
                  <PrimaryButton onClick={() => filePicker.current?.click()} disabled={importing} className="mt-4">
                    <FileUp size={14} />
                    {t('adaptersImport')}
                  </PrimaryButton>
                </div>
              </Dialog>
            )}

            {state && !state.engine_checked && state.installed.some(adapter => adapter.slots.length === 0) && (
              <Notice variant="plain" role={null} text={t('adaptersEngineOff')} />
            )}
            </>}
            {state && state.installed.length === 0 && <p className="text-sm text-zinc-500">{t('adaptersEmpty')}</p>}
            <div className="space-y-3">
              {byKind<InstalledAdapter>(state?.installed ?? []).map(adapter => (
                <InstalledCard
                  key={`${library}:${adapter.id}`}
                  library={library}
                  adapter={adapter}
                  slots={slots}
                  current={current}
                  onDelete={() => setDeleting(adapter)}
                  onSaved={libraryChanged}
                  onError={message => setError(failureOf('loraSave', message))}
                />
              ))}
            </div>
          </>
        )}

        {tab === 'catalog' && state && (
          <>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('adaptersSelectHint')}</p>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
                <input value={catalogQuery} onChange={event => setCatalogQuery(event.target.value)} placeholder={t('adaptersCatalogSearch')} aria-label={t('adaptersCatalogSearch')} className={`${CONTROL} pl-9`} />
              </div>
              {families.length > 1 && (
                <div role="radiogroup" className="flex shrink-0 rounded-lg bg-zinc-100 p-1 dark:bg-white/5">
                  {(['all', ...families] as Array<DitFamily | 'all'>).map(value => (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={family === value}
                      onClick={() => setFamily(value)}
                      className={`rounded-md px-3 py-1 text-xs font-semibold ${family === value ? 'bg-white text-black shadow-xs dark:bg-zinc-800 dark:text-white' : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-300'}`}
                    >
                      {value === 'all' ? t('adaptersFamilyAll') : value === current ? t('adaptersFamilyFits').replace('{model}', familyLabel(value)) : familyLabel(value)}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {offered.length === 0 && <p className="text-sm text-zinc-500">{t('adaptersCatalogEmpty')}</p>}
            <div className="grid gap-3 md:grid-cols-2">
              {offered.map(entry => (
                <CatalogCard
                  key={entry.id}
                  entry={entry}
                  slots={slots}
                  current={current}
                  selected={selected.includes(entry.id)}
                  downloading={downloading && queue.owner === library && state.installing.includes(entry.id)}
                  onToggle={() => toggle(entry.id)}
                />
              ))}
            </div>
            {!downloading && (
              <div className="sticky bottom-0 -mx-1 flex flex-wrap items-center gap-2 bg-white/90 px-1 py-3 backdrop-blur-sm dark:bg-suno/90">
                <button type="button" role="checkbox" aria-checked={allChosen} onClick={toggleAll} disabled={missing.length === 0} className={`${OUTLINE} ${allChosen ? 'border-pink-400 text-pink-600 dark:border-pink-500/60 dark:text-pink-300' : ''}`}>
                  {allChosen ? <CheckSquare size={13} /> : <Square size={13} />}
                  {t('adaptersSelectAll')}{missing.length > 0 ? ` · ${missing.length}` : ''}
                </button>
                <PrimaryButton onClick={() => void downloadSelected()} disabled={starting || checking || chosen.length === 0}>
                  {starting ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
                  {t('adaptersDownloadSelected')}{chosen.length > 0 ? ` · ${chosen.length} · ${megabytes(chosen.reduce((sum, entry) => sum + entry.bytes, 0), language)}` : ''}
                </PrimaryButton>
              </div>
            )}
          </>
        )}

        {tab === 'training' && <TrainingPanel />}

        {tab === 'hub' && <HubPanel families={hub.hub_families} sequence={hub.catalogue_sequence} current={hub.model} downloading={downloading || checking} />}

        {error && <FailureNote failure={error} onClose={() => setError(null)} />}
      </div>

      <ConfirmDialog
        isOpen={deleting !== null}
        title={t('adaptersDeleteTitle')}
        message={`${deleting ? localized(deleting.name, language) : ''}. ${t('adaptersDeleteMessage')}`}
        confirmLabel={t('adaptersDelete')}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
