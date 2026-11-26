import { useEffect, useRef, useState } from 'react';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { useI18n } from '../context/I18nContext';
import { rvcApplyStrings } from '../i18n/rvcApply';
import { poll } from '../services/poll';
import { responseJson } from '../services/rvcVoices';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';
import { WorkProgress } from './WorkProgress';

interface NativeRuntime {
  supported: boolean;
  installed: boolean;
  missing_bytes: number;
  reason: string | null;
  download: { downloaded_bytes: number; total_bytes: number; done: boolean; error?: string | null } | null;
}

export function RvcNativeRuntime({ onInstalled, disabled, metal = false }: {
  onInstalled: () => void;
  disabled: boolean;
  metal?: boolean;
}) {
  const url = metal ? '/v1/rvc/native/runtime?metal=true' : '/v1/rvc/native/runtime';
  const { language, t } = useI18n();
  const labels = rvcApplyStrings[language];
  const [status, setStatus] = useState<NativeRuntime | null>(null);
  const [pending, setPending] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<Failure>();
  const [statusError, setStatusError] = useState<Failure>();
  const [retry, setRetry] = useState(0);
  const reportedInstalled = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      try {
        const next = await responseJson<NativeRuntime | null>(await fetch(url, { signal: controller.signal }));
        if (!next || controller.signal.aborted) return;
        setStatusError(undefined);
        setStatus(next);
        if (next.installed && !reportedInstalled.current) {
          reportedInstalled.current = true;
          onInstalled();
        }
        if (pending) {
          if (next.installed || next.download?.done || next.download?.error) setPending(false);
        } else if (next.download && !next.download.done && !next.download.error) {
          setPending(true);
        }
      } catch (failure) {
        if (!controller.signal.aborted) setStatusError(failureOf('rvcSetup', failure));
      }
    }
    const stop = pending ? poll(refresh, 500) : undefined;
    if (!pending) void refresh();
    return () => { controller.abort(); stop?.(); };
  }, [pending, onInstalled, retry, url]);

  async function install() {
    setError(undefined);
    setStarting(true);
    try {
      await responseJson(await fetch(url, { method: 'POST' }));
      setPending(true);
    } catch (failure) {
      setError(failureOf('rvcInstall', failure));
    } finally {
      setStarting(false);
    }
  }

  async function cancel() {
    try {
      setStatus(await responseJson<NativeRuntime>(await fetch(url, { method: 'DELETE' })));
      setPending(false);
    } catch (failure) {
      setError(failureOf('componentCancel', failure));
    }
  }

  if (statusError && !pending) {
    return <FailureNote failure={statusError} action={{ label: labels.retry, run: () => { setStatusError(undefined); setRetry(value => value + 1); } }} />;
  }
  if (!status?.supported || status.installed) return null;
  const bytes = new Intl.NumberFormat(language, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 0 })
    .format(status.missing_bytes / 1_000_000);
  const download = status.download;
  return (
    <div className="space-y-1">
      {pending ? (
        <>
          <WorkProgress label={labels.installing} percent={download && download.total_bytes > 0
            ? Math.min(100, Math.floor(100 * download.downloaded_bytes / download.total_bytes)) : null} />
          <SecondaryButton className="mt-2" onClick={() => void cancel()}>{t('cancel')}</SecondaryButton>
        </>
      ) : (
        <PrimaryButton disabled={disabled || starting} onClick={() => void install()}>{labels.installNative} · {bytes}</PrimaryButton>
      )}
      {(error || statusError || download?.error) && <FailureNote failure={error || statusError || failureOf('component', download?.error)} />}
    </div>
  );
}
