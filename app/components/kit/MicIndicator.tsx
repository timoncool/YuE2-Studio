import React, { useEffect, useState } from 'react';
import { Mic } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { errorNoteStrings } from '../../i18n/errorNote';
import { serviceErrorStrings } from '../../i18n/ruFixServiceErrors';
import { soundSourceStrings } from '../../i18n/soundSource';
import { MIC_FAILURE_EVENT, type MicFailureDetail } from '../../services/mic';
import { PERSON_ONLY, byPerson } from '../../services/person';
import { SecondaryButton } from './Buttons';
import { micProblemText, micRecordingTitle, readMicStatus, recordingTime, stopMic, type MicState } from './SoundSource';
import { Toast } from '../Toast';

export function MicIndicator() {
  const { language } = useI18n();
  const text = soundSourceStrings[language];
  const [mic, setMic] = useState<MicState | null>(null);
  const [stopping, setStopping] = useState(false);
  const [failure, setFailure] = useState<{ message: string; detail?: string; showDetails?: boolean } | null>(null);

  useEffect(() => {
    const reportFailure = (event: Event) => {
      const { problem } = (event as CustomEvent<MicFailureDetail>).detail;
      setFailure({ message: micProblemText(language, problem, '', 0), detail: problem.detail });
    };
    window.addEventListener(MIC_FAILURE_EVENT, reportFailure);
    return () => window.removeEventListener(MIC_FAILURE_EVENT, reportFailure);
  }, [language]);

  useEffect(() => {
    if (stopping) return;
    const controller = new AbortController();
    let reading = false;
    const readMic = async () => {
      if (reading) return;
      reading = true;
      try {
        const state = await readMicStatus(controller.signal);
        if (!controller.signal.aborted) setMic(state);
      } catch (failure) {
        if (!controller.signal.aborted) console.error('[ERROR] Could not read microphone state:', failure);
      } finally {
        reading = false;
      }
    };
    void readMic();
    const timer = window.setInterval(() => void readMic(), 1000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [stopping]);

  const seconds = mic?.seconds ?? 0;
  const statusText = mic?.full ? text.limitReached : text.recording;

  const stop = async (event: React.MouseEvent) => {
    if (!mic?.recording || !byPerson(event)) return;
    if (!mic.recording_id) {
      setFailure({ message: micProblemText(language, { code: 'recording_id_required' }, '', 0) });
      return;
    }
    try {
      const request = stopMic({ recording_id: mic.recording_id, title: micRecordingTitle(language) });
      if (!request) return;
      setStopping(true);
      setFailure(null);
      const { response, body } = await request;
      if (!response.ok) {
        const problem = { code: body.code ?? 'unavailable', detail: body.error ?? String(response.status) };
        if (body.code === 'recording_mismatch' || body.code === 'not_recording') {
          setMic(null);
          if (body.code === 'not_recording') window.dispatchEvent(new CustomEvent('yue:library-changed'));
          else setFailure({ message: micProblemText(language, problem, '', 0), detail: problem.detail });
          setMic(await readMicStatus());
          return;
        }
        const least = body.min_seconds;
        const message = micProblemText(language, problem, mic.devices[0]?.name ?? '', seconds, least ? { min: least, good: least, max: least } : undefined);
        const action = { label: (errorNoteStrings[language as keyof typeof errorNoteStrings] ?? errorNoteStrings.en).details, onClick: () => setFailure({ message, detail: problem.detail, showDetails: true }) };
        window.dispatchEvent(new CustomEvent('yue:toast', { detail: { message, type: 'error', action } }));
        return;
      }
      if (!body.song_id) {
        setFailure({ message: serviceErrorStrings[language].recordingSongMissing });
        return;
      }
      setMic(null);
      window.dispatchEvent(new CustomEvent('yue:library-changed'));
      window.dispatchEvent(new CustomEvent('yue:toast', { detail: { message: text.micSaved, type: 'success' } }));
    } catch (failure) {
      const detail = failure instanceof Error ? failure.message : String(failure);
      setFailure({ message: serviceErrorStrings[language].recordingFailed, detail });
    } finally {
      setStopping(false);
    }
  };

  return (
    <>
    {mic?.recording && <div className="fixed max-md:top-16 md:top-3 right-3 z-[90] flex items-center gap-2 rounded-full border border-rose-500 bg-white py-1 pr-1 pl-3 text-xs font-semibold text-rose-600 shadow-lg dark:bg-zinc-900 dark:text-rose-300">
      <span role="status" className="sr-only">{statusText}</span>
      <Mic size={14} className={mic.full ? undefined : 'animate-pulse'} aria-hidden />
      <span aria-hidden>{statusText}</span>
      {!mic.full && <span className="tabular-nums">{recordingTime(seconds)}</span>}
      <SecondaryButton {...PERSON_ONLY} className="rounded-full" disabled={stopping} onClick={event => void stop(event)}>{text.micStop}</SecondaryButton>
    </div>}
    {failure && <Toast message={failure.message} detail={failure.detail} showDetails={failure.showDetails}
      type="error" isVisible onClose={() => setFailure(null)} />}
    </>
  );
}
