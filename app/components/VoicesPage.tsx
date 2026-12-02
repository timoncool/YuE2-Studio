import { useEffect, useState } from 'react';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { useI18n } from '../context/I18nContext';
import { rvcVoiceStrings } from '../i18n/rvcVoices';
import { voicesPageStrings } from '../i18n/voicesPage';
import { voiceReplaceStrings } from '../i18n/voiceReplace';
import { responseJson, type Voice, voiceName } from '../services/rvcVoices';
import { chooseLastRvcVoice } from '../services/rvcQuick';
import { Tabs } from './kit/Tabs';
import { RvcReplace } from './RvcReplace';
import { TrainingPanel } from './TrainingPanel';
import { VoicesMine } from './VoicesMine';

const URL = '/v1/rvc/voices';

type Tab = 'replace' | 'pick' | 'train';

/** Vocal replacement: put another voice on a song, pick a voice, train one of your own. */
export function VoicesPage({ initialSongId, onSaved, onPlaySong }: {
  initialSongId?: string;
  onSaved?: () => void;
  onPlaySong?: (songId: string) => void;
}) {
  const { language } = useI18n();
  const text = voicesPageStrings[language];
  const words = voiceReplaceStrings[language];
  const labels = rvcVoiceStrings[language];
  const [tab, setTab] = useState<Tab>('replace');
  const [voices, setVoices] = useState<Voice[] | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  const [reload, setReload] = useState(0);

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
  const singWith = (id: string) => {
    chooseLastRvcVoice(id);
    if (!voices?.some(item => item.id === id)) setReload(count => count + 1);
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

        {error && <FailureNote compact failure={error} action={!voices ? { label: labels.retry, run: () => setReload(count => count + 1) } : undefined}
          onClose={voices ? () => setError(null) : undefined} />}

        {tab === 'replace' && <RvcReplace voices={voices} initialSongId={initialSongId} onSaved={onSaved} onPlaySong={onPlaySong}
          onOpenPick={() => setTab('pick')} />}

        {tab === 'pick' && <VoicesMine voices={voices} onChoose={singWith} onInstalled={acceptVoice}
          onRemoved={id => setVoices(current => current?.filter(item => item.id !== id) ?? null)}
          onOpenTraining={() => setTab('train')} />}

        {tab === 'train' && <TrainingPanel voices onSingWith={singWith} />}
      </div>
    </div>
  );
}
