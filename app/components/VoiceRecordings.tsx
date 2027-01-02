import { useEffect, useState } from 'react';
import { Library, Mic, Trash2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { soundSourceStrings } from '../i18n/soundSource';
import { recordingCount } from '../i18n/voiceRecords';
import { voiceReplaceStrings } from '../i18n/voiceReplace';
import { voicesPageStrings } from '../i18n/voicesPage';
import { clock, type Dataset, type PickedFile } from '../services/training';
import { DropZone, LibraryPicker } from './TrainingSources';
import { SecondaryButton } from './kit/Buttons';
import { FIELD_CONTROL, FieldHint, FieldLabel } from './kit/FieldLabel';
import { Select } from './kit/Select';
import { SoundSource } from './kit/SoundSource';

const NEW_SET = 'new-set';
/** Ten minutes of clean singing is where a voice starts to come out well; more is better, and fewer is allowed. */
const ADVICE_AFTER_SECONDS = 600;

export const setLength = (dataset: Dataset) => dataset.items.reduce((sum, item) => sum + item.seconds, 0);

/** The recordings a voice is trained on: the set to work on, what is in it, and the three ways to add more. */
export function VoiceRecordings({ datasets, dataset, adding, disabled, newName, onSelect, onFiles, onLibrary, onRemove, onNewName, onRename, onDelete, onVoice }: {
  datasets: Dataset[];
  dataset: Dataset | null;
  adding: { done: number; total: number } | null;
  disabled: boolean;
  /** The name typed for the set that has not been made yet. */
  newName: string;
  onSelect: (id: string | null) => void;
  onFiles: (files: PickedFile[]) => void;
  onLibrary: (songIds: string[]) => void;
  onRemove: (itemId: string) => void;
  onNewName: (name: string) => void;
  onRename: (name: string) => void;
  onDelete: () => void;
  onVoice: (itemId: string) => void;
}) {
  const { t, language } = useI18n();
  const words = voiceReplaceStrings[language];
  const page = voicesPageStrings[language];
  const [picking, setPicking] = useState(false);
  const [recording, setRecording] = useState(false);
  const [setName, setSetName] = useState(dataset?.name ?? newName);
  useEffect(() => { setSetName(dataset?.name ?? newName); }, [dataset?.id, dataset?.name, newName]);
  const label = (set: Dataset) => [set.name, recordingCount(language, set.items.length), clock(setLength(set))].join(' · ');
  const items = dataset?.items ?? [];
  const total = dataset ? setLength(dataset) : 0;
  const busy = disabled || Boolean(adding);
  const sources = (
    <>
      <SecondaryButton aria-expanded={picking} disabled={busy} onClick={() => setPicking(open => !open)}><Library size={13} aria-hidden />{t('trainingAddLibrary')}</SecondaryButton>
      <SecondaryButton aria-expanded={recording} disabled={busy} onClick={() => setRecording(open => !open)}><Mic size={13} aria-hidden />{t('trainingRecordMic')}</SecondaryButton>
    </>
  );
  const taken = (ids: string[]) => { setPicking(false); onLibrary(ids); };

  return (
    <div className="grid gap-3">
      <div className="grid gap-1.5">
        <FieldLabel>{words.trainSet}</FieldLabel>
        <Select<string> label={words.trainSet} value={dataset?.id ?? NEW_SET} disabled={busy}
          onChange={id => onSelect(id === NEW_SET ? null : id)}
          options={[...datasets.map(set => ({ value: set.id, label: label(set) })), { value: NEW_SET, label: words.trainNewSet }]} />
      </div>
      <div className="mt-1 grid grid-cols-[1fr_auto] gap-2">
        <input type="text" className={FIELD_CONTROL} value={setName} maxLength={120}
          placeholder={words.trainNewSet} aria-label={words.trainSet} disabled={busy}
          onChange={event => { const value = event.target.value; setSetName(value); if (!dataset) onNewName(value); }}
          onBlur={event => { if (dataset) { const next = event.target.value.trim(); if (next && next !== dataset.name) onRename(next); } }} />
        {dataset && <SecondaryButton aria-label={t('trainingDeleteDataset')}
          title={t('trainingDeleteDataset')} disabled={busy} onClick={onDelete}><Trash2 size={13} aria-hidden /></SecondaryButton>}
      </div>

      {items.length > 0 && (
        <div className="grid gap-2">
          <p role="status" className="text-sm font-semibold text-zinc-900 dark:text-white">
            {(total >= ADVICE_AFTER_SECONDS ? words.trainGatheredGood : words.trainGathered).replace('{time}', clock(total))}
          </p>
          <ul aria-label={words.trainRecordings} className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 dark:divide-white/10 dark:border-white/10">
            {items.map(item => (
              <li key={item.id} className="flex items-center gap-3 px-3 py-1.5 text-sm">
                <span className="min-w-0 flex-1 truncate text-zinc-900 dark:text-zinc-100">{item.title}</span>
                <span className="shrink-0 text-xs tabular-nums text-zinc-500">{clock(item.seconds)}</span>
                {item.instrumental && <SecondaryButton aria-label={words.trainVoice} title={words.trainVoice} disabled={busy}
                  onClick={() => onVoice(item.id)}>{words.trainVoice}</SecondaryButton>}
                <SecondaryButton aria-label={words.trainRemove} title={words.trainRemove} disabled={busy} onClick={() => onRemove(item.id)}>
                  <Trash2 size={13} aria-hidden />
                </SecondaryButton>
              </li>
            ))}
          </ul>
        </div>
      )}
      <FieldHint>{words.trainClean}</FieldHint>

      <DropZone large={items.length === 0} onPicked={onFiles} disabled={busy}
        title={items.length === 0 ? page.trainingDropTitle : t('trainingDropMore')}
        hint={items.length === 0 ? page.trainingDropHint : undefined}>{sources}</DropZone>
      {adding && <p role="status" className="text-xs">{t('trainingUploading').replace('{done}', String(adding.done)).replace('{total}', String(adding.total))}</p>}
      {recording && (
        <div className="rounded-xl border border-zinc-200 p-3 dark:border-white/10">
          <SoundSource place="training-mic" label={t('trainingRecordMic')} sources={['mic']} need={{ min: 3, good: 30, max: 600 }} value={null}
            titleFor={() => `${soundSourceStrings[language].recordingTitle} · ${new Date().toLocaleString(language, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`}
            onChange={pick => { if (pick) onLibrary([pick.songId]); }} />
        </div>
      )}
      {picking && <LibraryPicker exclude={items.map(item => item.source.replace(/^song:/, ''))} onAdd={taken} onClose={() => setPicking(false)} />}
    </div>
  );
}
