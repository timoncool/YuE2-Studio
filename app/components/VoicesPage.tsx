import { useEffect, useMemo, useRef, useState } from 'react';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { useI18n } from '../context/I18nContext';
import { rvcVoiceStrings } from '../i18n/rvcVoices';
import { voicesPageStrings } from '../i18n/voicesPage';
import { voiceReplaceStrings } from '../i18n/voiceReplace';
import { responseJson, type Voice, voiceName } from '../services/rvcVoices';
import { chooseLastRvcVoice } from '../services/rvcQuick';
import { poll } from '../services/poll';
import { fetchTraining, type TrainingState } from '../services/training';
import { trainingPanelStrings } from '../i18n/training';
import { ErrorNote } from './kit/ErrorNote';
import { Tabs } from './kit/Tabs';
import { RvcReplace } from './RvcReplace';
import { VoiceTraining } from './VoiceTraining';
import { VoicesMine } from './VoicesMine';

const URL = '/v1/rvc/voices';

type Tab = 'replace' | 'pick' | 'train';

/** Vocal replacement: put another voice on a song, pick a voice, train one of your own. */
export function VoicesPage({ initialSongId, onSaved, onPlaySong, onDisplayedJobChange }: {
  initialSongId?: string;
  onSaved?: () => void;
  onPlaySong?: (songId: string) => void;
  onDisplayedJobChange?: (jobId: string | null) => void;
}) {
  const { language } = useI18n();
  const text = voicesPageStrings[language];
  const words = voiceReplaceStrings[language];
  const labels = rvcVoiceStrings[language];
  const [tab, setTab] = useState<Tab>('replace');
  const [voices, setVoices] = useState<Voice[] | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  const [reload, setReload] = useState(0);
  const [replaceKind, setReplaceKind] = useState<'voice' | 'sample'>('voice');
  const [training, setTraining] = useState<TrainingState | null>(null);
  const [trainingFailure, setTrainingFailure] = useState<string | null>(null);
  const [trainingReload, setTrainingReload] = useState(0);
  const trainingActive = Boolean(training?.active);
  const previousInstalls = useRef<Map<string, string> | null>(null);
  const initialListChecked = useRef(false);
  const pendingChanges = useRef<Map<string, Voice | null> | null>(null);

  // one read of the training state serves the warning on the first tab and the whole third tab
  useEffect(() => {
    let live = true;
    const stop = poll(async () => {
      try {
        const next = await fetchTraining();
        if (!live) return;
        setTraining(next);
        setTrainingFailure(null);
      } catch (failure) {
        if (live) setTrainingFailure(failure instanceof Error ? failure.message : String(failure));
      }
    }, 2500);
    return () => { live = false; stop(); };
  }, [trainingReload]);

  const trainingInstalls = useMemo(() => {
    if (!training?.runs) return null;
    const installed = new Map<string, string>();
    for (const run of training.runs) {
      if (run.engine === 'rvc-burn' && run.status === 'done' && run.rvc_voice_id && !run.install_error) {
        installed.set(run.id, run.rvc_voice_id);
      }
    }
    return installed;
  }, [training]);

  useEffect(() => {
    if (!trainingInstalls) return;
    const previous = previousInstalls.current;
    previousInstalls.current = trainingInstalls;
    // Record the baseline even while the initial list is pending. A later run can reinstall the same ID.
    if (!previous && !voices) return;
    const checkInitial = !initialListChecked.current && voices !== null;
    if (checkInitial) initialListChecked.current = true;
    if ([...trainingInstalls].some(([runId, id]) =>
      (checkInitial || previous?.get(runId) !== id) && !voices?.some(voice => voice.id === id))) {
      initialListChecked.current = true;
      setReload(count => count + 1);
    }
  }, [trainingInstalls, voices]);

  useEffect(() => {
    const controller = new AbortController();
    const changes = new Map<string, Voice | null>();
    pendingChanges.current = changes;
    void fetch(URL, { signal: controller.signal }).then(responseJson<Voice[]>)
      .then(list => {
        if (controller.signal.aborted) return;
        // Imports and deletions completed after this read started take precedence over its snapshot.
        if (changes.size) {
          list = list.filter(voice => !changes.has(voice.id));
          for (const voice of changes.values()) {
            if (voice) list.push(voice);
          }
        }
        setVoices(list);
        setError(null);
      })
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failureOf('voicesLoad', failure)); })
      .finally(() => { if (!controller.signal.aborted) pendingChanges.current = null; });
    return () => controller.abort();
  }, [reload]);

  const acceptVoice = (installed: Voice) => {
    pendingChanges.current?.set(installed.id, installed);
    setVoices(current => [...(current ?? []).filter(item => item.id !== installed.id), installed]
      .sort((a, b) => voiceName(a).localeCompare(voiceName(b), language)));
    chooseLastRvcVoice(installed.id);
  };
  const singWith = (id: string) => {
    chooseLastRvcVoice(id);
    if (!pendingChanges.current && !voices?.some(item => item.id === id)) setReload(count => count + 1);
    setReplaceKind('voice');
    setTab('replace');
  };
  const singFromSample = () => {
    setReplaceKind('sample');
    setTab('replace');
  };

  return (
    <div className="flex-1 overflow-y-auto bg-white px-5 py-6 dark:bg-suno md:px-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <h1 className="text-2xl leading-8 font-bold text-zinc-950 dark:text-white">{text.heading}</h1>

        <Tabs<Tab> value={tab} onChange={setTab} label={text.heading} options={[
          { value: 'replace', label: words.tabReplace },
          { value: 'pick', label: words.tabPick },
          { value: 'train', label: words.tabTrain },
        ]} />

        {error && <FailureNote compact failure={error} action={{ label: labels.retry, run: () => setReload(count => count + 1) }}
          onClose={voices ? () => setError(null) : undefined} />}

        {trainingFailure && <ErrorNote compact text={trainingPanelStrings[language].loadFailed} detail={trainingFailure}
          action={{ label: trainingPanelStrings[language].retry, run: () => setTrainingReload(count => count + 1) }} />}

        {tab === 'replace' && <RvcReplace voices={voices} initialSongId={initialSongId} onSaved={onSaved} onPlaySong={onPlaySong}
          initialKind={replaceKind} trainingActive={trainingActive} onOpenPick={() => setTab('pick')} onDisplayedJobChange={onDisplayedJobChange} />}

        {tab === 'pick' && <VoicesMine voices={voices} onChoose={singWith} onInstalled={acceptVoice}
          onRemoved={id => {
            pendingChanges.current?.set(id, null);
            setVoices(current => current?.filter(item => item.id !== id) ?? null);
            // This callback retains the installation snapshot from when DELETE started.
            const latest = previousInstalls.current;
            if (latest && [...latest].some(([runId, voiceId]) => voiceId === id && trainingInstalls?.get(runId) !== id)) {
              setReload(count => count + 1);
            }
          }}
          onOpenTraining={() => setTab('train')} />}

        {tab === 'train' && <VoiceTraining training={training} onSingWith={singWith} onSample={singFromSample}
          onRefresh={() => setTrainingReload(count => count + 1)} />}
      </div>
    </div>
  );
}
