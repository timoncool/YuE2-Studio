import React, { useEffect, useId, useRef, useState } from 'react';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { FileUp, Loader2, Mic, Trash2, Wand2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { rvcVoiceStrings } from '../i18n/rvcVoices';
import { rvcApplyStrings } from '../i18n/rvcApply';
import { voicesPageStrings } from '../i18n/voicesPage';
import { responseJson, type Voice, voiceName } from '../services/rvcVoices';
import { chooseLastRvcVoice, clearLastRvcVoice, useLastRvcVoice } from '../services/rvcQuick';
import { SELF_READ, useLibrarySongs } from '../services/studioQueries';
import type { DjSeparationStatus } from '../services/djSeparation';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';
import Combobox from './kit/Combobox';
import { FIELD_CONTROL, FieldHint, FieldLabel } from './kit/FieldLabel';
import { Disclosure } from './kit/Disclosure';
import { toolsPageStrings } from '../i18n/toolsPage';
import { LibrarySongPicker } from './LibrarySongPicker';
import { ConfirmDialog } from './ConfirmDialog';
import { RvcCuratedVoices } from './RvcCuratedVoices';
import { RvcApplyVoice } from './RvcApplyVoice';
import { SeedVcApply, voiceModels, type Converter } from './SeedVcApply';
import { soundSourceStrings } from '../i18n/soundSource';
import { ToolModelPicker } from './ToolModelPicker';
import { TrainingPanel } from './TrainingPanel';

const URL = '/v1/rvc/voices';
const CARD = 'rounded-2xl border border-zinc-200 bg-white p-4 dark:border-white/10 dark:bg-white/[0.03]';
const CONTROL = `block ${FIELD_CONTROL}`;

type Tab = 'installed' | 'catalog' | 'apply' | 'training';

/** The RVC section: installed voices, the catalogue, putting a voice on a track and training one, like the LoRA page. */
export function VoicesPage({ initialSongId, onSaved }: { initialSongId?: string; onSaved?: () => void }) {
  const { language } = useI18n();
  const text = voicesPageStrings[language];
  const labels = rvcVoiceStrings[language];
  const [tab, setTab] = useState<Tab>(initialSongId ? 'apply' : 'installed');
  const [voices, setVoices] = useState<Voice[] | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<Voice | null>(null);
  const selected = useLastRvcVoice();
  const voice = voices?.find(item => item.id === selected);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(URL, { signal: controller.signal }).then(responseJson<Voice[]>)
      .then(list => { if (!controller.signal.aborted) { setVoices(list); setError(null); } })
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failureOf('voicesLoad', failure)); });
    return () => controller.abort();
  }, [reload]);

  const acceptVoice = (installed: Voice) => {
    setVoices(current => [...(current ?? []).filter(item => item.id !== installed.id), installed]
      .sort((a, b) => voiceName(a).localeCompare(voiceName(b), language)));
    chooseLastRvcVoice(installed.id);
  };
  const chooseInstalled = (id: string) => {
    chooseLastRvcVoice(id);
    if (!voices?.some(item => item.id === id)) setReload(count => count + 1);
  };
  async function removeVoice(target: Voice) {
    setRemoving(null);
    setBusy(true);
    setError(null);
    try {
      await responseJson(await fetch(`${URL}/${encodeURIComponent(target.id)}`, { method: 'DELETE' }));
      setVoices(current => current?.filter(item => item.id !== target.id) ?? null);
      clearLastRvcVoice(target.id);
    } catch (failure) {
      setError(failureOf('voiceDelete', failure));
    } finally {
      setBusy(false);
    }
  }

  const tabs: [Tab, string][] = [['installed', `${text.installed} · ${voices?.length ?? 0}`], ['catalog', text.catalog], ['apply', text.apply], ['training', text.training]];
  return (
    <div className="flex-1 overflow-y-auto bg-white px-5 py-6 dark:bg-suno md:px-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <div>
          <h1 className="text-2xl leading-8 font-bold text-zinc-950 dark:text-white">{text.heading}</h1>
          <p className="mt-2 max-w-3xl text-sm text-zinc-600 dark:text-zinc-400">{text.intro}</p>
        </div>

        <div role="tablist" className="flex rounded-lg bg-zinc-100 p-1 dark:bg-white/5">
          {tabs.map(([value, label]) => (
            <button key={value} type="button" role="tab" aria-selected={tab === value} onClick={() => setTab(value)}
              className={`min-h-9 flex-1 rounded-md px-2 py-1.5 text-xs font-semibold transition-all max-md:min-h-11 ${tab === value ? 'bg-white text-black shadow-xs dark:bg-zinc-800 dark:text-white' : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-300'}`}>
              {label}
            </button>
          ))}
        </div>

        {error && <FailureNote compact failure={error} action={!voices ? { label: labels.retry, run: () => setReload(count => count + 1) } : undefined}
          onClose={voices ? () => setError(null) : undefined} />}

        {tab === 'installed' && <div className="space-y-4">
          {voices && voices.length === 0 && <div className={`${CARD} text-sm text-zinc-600 dark:text-zinc-300`}>
            <p>{text.empty}</p>
            <PrimaryButton className="mt-3" onClick={() => setTab('catalog')}>{text.openCatalog}</PrimaryButton>
          </div>}
          {voices && voices.length > 0 && <ul className={`${CARD} divide-y divide-zinc-100 p-0 dark:divide-white/5`}>
            {voices.map(item => <li key={item.id} className="flex items-center gap-3 px-4 py-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-pink-500/10 text-pink-600 dark:text-pink-300"><Mic size={18} aria-hidden /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-zinc-900 dark:text-white">{voiceName(item)}</span>
                <span className="block truncate text-xs text-zinc-500 dark:text-zinc-400">
                  {item.model_name}{item.version ? ` · RVC v${item.version}` : ''} · {item.index_name ? text.withIndex : text.withoutIndex}
                </span>
              </span>
              <SecondaryButton disabled={busy} className="shrink-0" title={text.applyVoice} onClick={() => { chooseLastRvcVoice(item.id); setTab('apply'); }}>
                <Wand2 size={14} aria-hidden /><span className="max-sm:sr-only">{text.applyVoice}</span>
              </SecondaryButton>
              <button type="button" disabled={busy} onClick={() => setRemoving(item)} aria-label={`${labels.remove}: ${voiceName(item)}`} title={labels.remove}
                className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-zinc-500 max-md:size-11 hover:bg-rose-500/10 hover:text-rose-600 disabled:opacity-50 dark:text-zinc-400">
                <Trash2 size={16} aria-hidden />
              </button>
            </li>)}
          </ul>}
          <OwnVoiceFiles disabled={busy || !voices} onImported={acceptVoice} onError={message => setError(failureOf('voiceImport', message))} />
        </div>}

        {tab === 'catalog' && <RvcCuratedVoices onInstalled={acceptVoice} onChoose={chooseInstalled} disabled={!voices || busy}
          installedIds={new Set(voices?.map(item => item.id))} />}

        {tab === 'apply' && <ApplyToTrack voices={voices ?? []} voice={voice} initialSongId={initialSongId} onSaved={onSaved}
          onOpenCatalog={() => setTab('catalog')} />}

        {tab === 'training' && <TrainingPanel voices />}

        {removing && <ConfirmDialog isOpen title={labels.remove} confirmLabel={labels.remove}
          message={labels.confirmRemove.replace('{name}', () => voiceName(removing))}
          onConfirm={() => void removeVoice(removing)} onCancel={() => setRemoving(null)} />}
      </div>
    </div>
  );
}

function OwnVoiceFiles({ disabled, onImported, onError }: { disabled: boolean; onImported: (voice: Voice) => void; onError: (error: string) => void }) {
  const { language } = useI18n();
  const labels = rvcVoiceStrings[language];
  const [model, setModel] = useState<File>();
  const [index, setIndex] = useState<File>();
  const [busy, setBusy] = useState(false);
  const modelInput = useRef<HTMLInputElement>(null);
  const indexInput = useRef<HTMLInputElement>(null);
  const modelHelpId = useId();
  const indexHelpId = useId();
  async function importVoice() {
    if (!model || busy) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.append('model', model);
      if (index) form.append('index', index);
      onImported(await responseJson<Voice>(await fetch(`${URL}/import`, { method: 'POST', body: form })));
      setModel(undefined);
      setIndex(undefined);
    } catch (failure) {
      onError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Disclosure title={labels.ownFiles} className={CARD}>
      <div className="grid gap-4 text-xs sm:grid-cols-2">
        <div className="grid content-start">
          <FieldLabel hidden>{labels.model}</FieldLabel>
          <FieldHint>{labels.modelHelp}</FieldHint>
          <SecondaryButton className="justify-start" disabled={disabled || busy} aria-describedby={modelHelpId}
            aria-label={`${labels.model}: ${model?.name ?? toolsPageStrings[language].chooseFile}`} onClick={() => modelInput.current?.click()}>
            <FileUp size={13} aria-hidden /><span className="truncate">{model?.name ?? toolsPageStrings[language].chooseFile}</span>
          </SecondaryButton>
          <input ref={modelInput} className="hidden" type="file" accept=".pth,.pt" onChange={event => { setModel(event.target.files?.[0]); event.target.value = ''; }} />
          <span id={modelHelpId} className="sr-only">{labels.modelHelp}</span>
        </div>
        <div className="grid content-start">
          <FieldLabel hidden>{labels.index}</FieldLabel>
          <FieldHint>{labels.indexHelp}</FieldHint>
          <SecondaryButton className="justify-start" disabled={disabled || busy} aria-describedby={indexHelpId}
            aria-label={`${labels.index}: ${index?.name ?? toolsPageStrings[language].chooseFile}`} onClick={() => indexInput.current?.click()}>
            <FileUp size={13} aria-hidden /><span className="truncate">{index?.name ?? toolsPageStrings[language].chooseFile}</span>
          </SecondaryButton>
          <input ref={indexInput} className="hidden" type="file" accept=".index" onChange={event => { setIndex(event.target.files?.[0]); event.target.value = ''; }} />
          <span id={indexHelpId} className="sr-only">{labels.indexHelp}</span>
        </div>
      </div>
      <PrimaryButton className="mt-4" onClick={() => void importVoice()} disabled={!model || busy || disabled}>
        {busy ? labels.importing : labels.import}
      </PrimaryButton>
    </Disclosure>
  );
}

function ApplyToTrack({ voices, voice, initialSongId, onSaved, onOpenCatalog }: {
  voices: Voice[]; voice?: Voice; initialSongId?: string; onSaved?: () => void; onOpenCatalog: () => void;
}) {
  const { language } = useI18n();
  const text = voicesPageStrings[language];
  const labels = rvcVoiceStrings[language];
  const library = useLibrarySongs();
  const songs = library.data ?? [];
  const [songId, setSongId] = useState(initialSongId ?? '');
  const [stems, setStems] = useState<string[] | null>(null);
  const [stemsError, setStemsError] = useState<Failure | null>(null);
  const [splitting, setSplitting] = useState(false);
  const splitRequest = useRef<AbortController | null>(null);
  const stemsUrl = `/v1/library/songs/${encodeURIComponent(songId)}/stems`;
  const take = soundSourceStrings[language];
  useEffect(() => {
    setStems(null);
    setStemsError(null);
    setSplitting(false);
    if (!songId) return;
    const controller = new AbortController();
    void fetch(stemsUrl, { headers: SELF_READ, signal: controller.signal })
      .then(responseJson<{ stems: string[] }>)
      .then(body => { if (!controller.signal.aborted) setStems(body.stems); })
      .catch((failure: Error) => { if (!controller.signal.aborted) setStemsError(failureOf('stemsRead', failure)); });
    return () => {
      controller.abort();
      splitRequest.current?.abort();
      splitRequest.current = null;
    };
  }, [songId, stemsUrl]);
  const hasVocals = Boolean(stems?.includes('vocals'));
  // the form needs the song's vocal apart from its music, whichever model replaces it: separated here, not elsewhere
  const split = async () => {
    const controller = new AbortController();
    const { signal } = controller;
    splitRequest.current = controller;
    setSplitting(true);
    setStemsError(null);
    try {
      await fetch(stemsUrl, { method: 'POST', signal }).then(responseJson);
      while (!signal.aborted) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        if (signal.aborted) return;
        const { stems: savedStems, run } = await fetch(stemsUrl, { headers: SELF_READ, signal })
          .then(responseJson<{ stems: string[]; run: DjSeparationStatus['run'] }>);
        if (signal.aborted) return;
        if (run?.song_id === songId) {
          if (!run.done) continue;
          if (run.error === 'cancelled') return;
          if (run.error) throw new Error(run.error);
        } else if (!savedStems.includes('vocals')) {
          continue;
        }
        setStems(savedStems);
        return;
      }
    } catch (failure) {
      if (!signal.aborted) setStemsError(failureOf('separate', failure));
    } finally {
      if (!signal.aborted) {
        splitRequest.current = null;
        setSplitting(false);
      }
    }
  };
  const song = songs.find(entry => entry.id === songId);
  const [model, setModel] = useState<'rvc' | Converter>('rvc');
  return (
    <div className={`${CARD} space-y-3`}>
      <div className="grid content-start text-xs">
        {library.isSuccess && songs.length === 0 ? <><FieldLabel>{text.track}</FieldLabel><p className="text-zinc-500 dark:text-zinc-400">{text.noTracks}</p></>
          : <LibrarySongPicker label={text.track} value={songId} placeholder={text.chooseTrack} controlClassName={CONTROL} onChange={setSongId} />}
      </div>
      {song && stems && !hasVocals && (
        <div className="flex flex-wrap items-center gap-2 text-[13px] leading-[18px] text-zinc-600 dark:text-zinc-400">
          <span>{rvcApplyStrings[language].stemsNeeded}</span>
          <SecondaryButton disabled={splitting} onClick={() => void split()}>
            {splitting ? <><Loader2 size={13} className="animate-spin" />{take.splitting}</> : take.splitVocals}
          </SecondaryButton>
        </div>
      )}
      <ToolModelPicker<'rvc' | Converter> tool="voice" value={model} onChange={setModel} models={voiceModels(language)} showDevice={model !== 'rvc'} />
      {model === 'rvc' && (
        <div className="grid content-start text-xs">
          <FieldLabel hidden>{labels.voice}</FieldLabel>
          <Combobox label={labels.voice} value={voice?.id ?? ''} placeholder={labels.none} onChange={id => chooseLastRvcVoice(id)}
            inputClassName={`${CONTROL} font-semibold placeholder:font-normal`}
            options={voices.map(item => ({ value: item.id, label: voiceName(item), cover: null,
              hint: `${item.model_name} · ${item.index_name ? text.withIndex : text.withoutIndex}` }))} />
          <button type="button" onClick={onOpenCatalog} className="mt-1.5 justify-self-start text-xs font-semibold text-pink-600 hover:underline dark:text-pink-300">＋ {text.addVoice}</button>
        </div>
      )}
      {stemsError && <FailureNote compact failure={stemsError} onClose={() => setStemsError(null)} />}
      {song && stems && model === 'rvc' && <RvcApplyVoice key={song.id} song={{ id: song.id, title: song.title, stems }} voice={voice} control={CONTROL} onSaved={onSaved} />}
      {song && stems && model !== 'rvc' && <SeedVcApply key={`${model}:${song.id}`} song={{ id: song.id, title: song.title, stems }} converter={model} onSaved={onSaved} />}
    </div>
  );
}
