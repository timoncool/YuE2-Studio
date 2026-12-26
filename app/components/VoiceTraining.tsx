import { useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { rvcCodeText } from '../i18n/rvcCodes';
import { rvcVoiceStrings } from '../i18n/rvcVoices';
import type { Language } from '../i18n/translations';
import { voiceReplaceStrings } from '../i18n/voiceReplace';
import {
  addLibrarySongs, addPicked, cancelRun, createDataset, deleteDataset, deleteInterruptedRvcRun, deleteItem,
  getRvcBurnTraining, installRvcBurnVoice, nameFromPicked, updateDataset, updateItem,
  type Dataset, type PickedFile, type TrainingRun, type TrainingState,
} from '../services/training';
import { ConfirmDialog } from './ConfirmDialog';
import { RvcBurnTraining } from './RvcBurnTraining';
import { RvcCodedNote, codedOf } from './RvcCodedNote';
import { VoiceRecordings } from './VoiceRecordings';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';
import { Disclosure } from './kit/Disclosure';
import { ErrorNote } from './kit/ErrorNote';

const CARD = 'rounded-2xl border border-zinc-200 bg-white p-4 dark:border-white/10 dark:bg-white/[0.03]';
const errorText = (problem: unknown) => (problem instanceof Error ? problem.message : String(problem));
/** A refusal told by its code in the window's language; any other failure by its own text. */
const told = (language: Language, problem: unknown) => {
  const failure = codedOf(problem);
  return rvcCodeText(language, failure.code, failure.detail) ?? errorText(problem);
};
const VOICE_ENGINE = 'rvc-burn';

/** One voice training: where it stands, and what to do with its result. */
function VoiceRun({ run, active, onChanged, onError, onSingWith, showProgress }: {
  run: TrainingRun;
  active: boolean;
  onChanged: () => void;
  onError: (message: string | null) => void;
  onSingWith: (voiceId: string) => void;
  showProgress: boolean;
}) {
  const { language, t } = useI18n();
  const words = voiceReplaceStrings[language];
  const tt = t as unknown as (key: string) => string;
  const [installing, setInstalling] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [removing, setRemoving] = useState(false);
  const labels = rvcVoiceStrings[language];
  const removable = !active && (run.status === 'cancelled' || run.status === 'interrupted');
  const last = run.steps[run.steps.length - 1];
  const planned = Number(run.recipe.steps) || 0;
  const retryInstall = () => {
    setInstalling(true);
    void installRvcBurnVoice(run.id).then(onChanged).catch(problem => onError(errorText(problem))).finally(() => setInstalling(false));
  };
  const stop = () => {
    setStopping(true);
    void cancelRun(run.id).then(onChanged).catch(problem => onError(errorText(problem))).finally(() => setStopping(false));
  };
  const removeRun = () => {
    setConfirmRemoval(false);
    if (!removable || removing) return;
    onError(null);
    setRemoving(true);
    void deleteInterruptedRvcRun(run.id).then(onChanged)
      .catch(problem => onError(`${labels.removeRunFailed} ${errorText(problem)}`))
      .finally(() => setRemoving(false));
  };
  const singable = run.status === 'done' && run.rvc_voice_id && !run.install_error;
  return (
    <div className="grid gap-2 text-sm">
      <p className="font-semibold text-zinc-900 dark:text-white">
        {run.status === 'running' ? <><Loader2 size={13} className="mr-1.5 inline animate-spin" aria-hidden />{run.name}</>
          : singable ? words.trainReady.replace('{name}', run.name) : run.name}
      </p>
      {run.status === 'running' && showProgress && (
        <div className="grid gap-1.5" role="status">
          {planned > 0 && last
            ? <progress className="w-full accent-pink-500" aria-label={run.name} value={Math.min(last.step, planned)} max={planned} />
            : <progress className="w-full accent-pink-500" aria-label={run.name} />}
          <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-600 dark:text-zinc-300">
            {last && planned > 0 && <span className="tabular-nums">{t('trainingStep')} {last.step} / {planned}</span>}
            <SecondaryButton disabled={stopping} onClick={stop}>{t('cancel')}</SecondaryButton>
          </div>
        </div>
      )}
      {run.status === 'running' && !showProgress && <p className="text-xs">{tt('trainingStatus_running')}</p>}
      {run.status === 'failed' && <RvcCodedNote failure={{ code: 'training_failed', detail: run.error ?? null }} name={run.name} />}
      {(run.status === 'cancelled' || run.status === 'interrupted') && <p className="text-xs">{tt(`trainingStatus_${run.status}`)}</p>}
      {run.status === 'done' && run.install_error && (
        <RvcCodedNote failure={{ code: 'voice_install_failed', detail: run.install_error.error }}
          action={{ label: words.retryInstall, run: retryInstall, disabled: installing }} />
      )}
      {singable && <div><SecondaryButton onClick={() => onSingWith(run.rvc_voice_id!)}>{words.singWith}</SecondaryButton></div>}
      {removable && <div><SecondaryButton disabled={removing} onClick={() => setConfirmRemoval(true)}>{labels.removeRun}</SecondaryButton></div>}
      <ConfirmDialog isOpen={confirmRemoval && removable} title={labels.removeRun}
        message={labels.confirmRemoveRun.replace('{name}', () => run.name)}
        confirmLabel={t('delete')} onCancel={() => setConfirmRemoval(false)} onConfirm={removeRun} />
    </div>
  );
}

/** The third tab: record a voice, train it, sing with it. The set of recordings is the same one the music LoRA trains on. */
export function VoiceTraining({ training, onRefresh, onSingWith, onSample }: {
  training: TrainingState | null;
  onRefresh: () => void;
  onSingWith: (voiceId: string) => void;
  onSample: () => void;
}) {
  const { language, t } = useI18n();
  const words = voiceReplaceStrings[language];
  const [selected, setSelected] = useState<string | null | undefined>(undefined);
  const [changed, setChanged] = useState<Dataset | null>(null);
  const [adding, setAdding] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newSetName, setNewSetName] = useState('');
  const [confirmSetDelete, setConfirmSetDelete] = useState(false);
  const [cuda, setCuda] = useState<boolean | null>(null);
  const [cudaFailure, setCudaFailure] = useState<string | null>(null);
  const [cudaRead, setCudaRead] = useState(0);

  useEffect(() => {
    let live = true;
    getRvcBurnTraining()
      .then(status => { if (live) { setCuda(status.cuda); setCudaFailure(null); } })
      .catch((problem: unknown) => { if (live) setCudaFailure(errorText(problem)); });
    return () => { live = false; };
  }, [cudaRead]);

  const datasets = training?.datasets ?? [];
  const newest = useMemo(() => [...datasets].sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null, [datasets]);
  const chosen = selected === undefined ? newest?.id ?? null : selected;
  const dataset = (changed && changed.id === chosen ? changed : datasets.find(set => set.id === chosen)) ?? null;

  const voiceRuns = (training?.runs ?? []).filter(run => run.engine === VOICE_ENGINE)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const mine = dataset ? voiceRuns.filter(run => run.dataset_id === dataset.id) : [];
  const headline = mine.find(run => run.status === 'running') ?? mine.find(run => run.status === 'done' || run.status === 'failed');
  const past = voiceRuns.filter(run => run !== headline);
  const running = training?.runs.find(run => run.id === training.active) ?? null;
  const elsewhere = running && running.dataset_id !== dataset?.id ? running : null;
  const trainingNow = Boolean(training?.active);

  const select = (id: string | null) => { setSelected(id); setChanged(null); setError(null); setNewSetName(''); };
  const take = (next: Dataset) => { setChanged(next); setSelected(next.id); setNewSetName(''); onRefresh(); };
  const fail = (problem: unknown) => setError(told(language, problem));

  const workingSet = async (name: string) => {
    if (dataset) return dataset;
    const made = await createDataset(name || newSetName || words.trainNewSet, '');
    setSelected(made.id);
    setChanged(made);
    return made;
  };
  const addFiles = async (files: PickedFile[]) => {
    setError(null);
    try {
      const target = await workingSet(nameFromPicked(files));
      const next = await addPicked(target.id, files, (done, total) => setAdding({ done, total }));
      if (next) take(next);
    } catch (problem) { fail(problem); } finally { setAdding(null); }
  };
  const addSongs = async (ids: string[]) => {
    setError(null);
    try {
      const target = await workingSet('');
      take(await addLibrarySongs(target.id, ids, true));
    } catch (problem) { fail(problem); }
  };
  const renameSet = (name: string) => {
    if (!dataset) return;
    void updateDataset(dataset.id, { name }).then(take).catch(fail);
  };
  const markVoice = (itemId: string) => {
    if (!dataset) return;
    void updateItem(dataset.id, itemId, { instrumental: false }).then(take).catch(fail);
  };
  const deleteSet = async () => {
    if (!dataset) return;
    setConfirmSetDelete(false);
    try {
      await deleteDataset(dataset.id);
      setSelected(null);
      setChanged(null);
      setNewSetName('');
      onRefresh();
    } catch (problem) { fail(problem); }
  };
  const remove = (itemId: string) => {
    if (!dataset) return;
    void deleteItem(dataset.id, itemId).then(take).catch(fail);
  };

  if (!training) return <Loading />;
  const placeholder: Dataset = { id: '', name: words.trainNewSet, trigger: '', created_at: '', items: [] };
  return (
    <div className="grid gap-4">
      {cudaFailure && <ErrorNote compact text={cudaFailure} action={{ label: rvcVoiceStrings[language].retry, run: () => setCudaRead(count => count + 1) }} />}
      {cuda === false ? (
        <div className={`${CARD} grid justify-items-start gap-3`}>
          <p className="text-sm">{words.trainNoNvidia}</p>
          <PrimaryButton onClick={onSample}>{words.trainSingBySample}</PrimaryButton>
        </div>
      ) : (
        <RvcBurnTraining key={dataset?.id ?? 'new'} dataset={dataset ?? placeholder}
          busy={trainingNow || Boolean(adding)}
          records={<VoiceRecordings datasets={datasets} dataset={dataset} adding={adding} disabled={Boolean(headline?.status === 'running')}
            newName={newSetName} onSelect={select} onFiles={files => void addFiles(files)} onLibrary={ids => void addSongs(ids)}
            onRemove={remove} onNewName={setNewSetName} onRename={renameSet} onDelete={() => setConfirmSetDelete(true)}
            onVoice={markVoice} />}
          onStarted={onRefresh} onError={setError} />
      )}
      {elsewhere && <RvcCodedNote failure={{ code: 'training_already_running', detail: null }} name={elsewhere.name} />}
      <ConfirmDialog isOpen={confirmSetDelete} title={t('trainingDeleteDataset')}
        message={t('trainingDeleteDatasetMessage')} confirmLabel={t('trainingDelete')}
        onCancel={() => setConfirmSetDelete(false)} onConfirm={deleteSet} />
      {headline && <section className={CARD}><VoiceRun key={headline.id} run={headline} active={training.active === headline.id} showProgress onChanged={onRefresh} onError={setError} onSingWith={onSingWith} /></section>}
      {error && <ErrorNote text={error} onClose={() => setError(null)} />}
      {past.length > 0 && (
        <Disclosure title={words.trainPast}>
          <ul className="grid gap-3">
            {past.map(run => <li key={run.id}><VoiceRun run={run} active={training.active === run.id} showProgress={false} onChanged={onRefresh} onError={setError} onSingWith={onSingWith} /></li>)}
          </ul>
        </Disclosure>
      )}
    </div>
  );
}

function Loading() {
  return <div role="status" aria-busy="true" className="h-24 animate-pulse rounded-2xl bg-zinc-100 dark:bg-white/5" />;
}
