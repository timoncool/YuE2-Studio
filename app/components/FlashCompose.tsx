import { useLayoutEffect, useRef, useState } from 'react';
import { flashCompose } from '../i18n/flashCompose';
import type { Language } from '../i18n/translations';
import { apiUrl } from '../services/apiBase';
import type { YueRequest } from '../types';

interface Props {
  engine: 'hotstep' | 'audio.cpp';
  model: string;
  language: Language;
  canScore: boolean;
  request: YueRequest | null;
}

interface Result {
  abc?: string;
  codes?: string;
  count?: number;
  limit?: 'length' | 'context';
}

const button = 'rounded-md border border-[var(--color-border)] px-2 py-1 hover:bg-[var(--color-overlay)] disabled:opacity-50';

function Output({ label, value, language }: { label: string; value: string; language: Language }) {
  const words = flashCompose[language];
  const [status, setStatus] = useState<'copying' | 'copied' | 'manual'>();

  async function copy() {
    setStatus('copying');
    try {
      await navigator.clipboard.writeText(value);
      setStatus('copied');
    } catch {
      setStatus('manual');
    }
  }

  return <div className="min-w-0 space-y-1">
    <label className="block">{label}
      <textarea readOnly rows={3} value={value} spellCheck={false}
        className="block w-full min-w-0 rounded-md border border-[var(--color-border)] bg-transparent p-2 font-mono text-xs" />
    </label>
    <button type="button" className={button} disabled={status === 'copying'}
      aria-label={words.copy + ': ' + label} onClick={copy}>{words.copy}</button>
    <span role="status" className="ml-2">{status === 'copied' || status === 'manual' ? words[status] : null}</span>
  </div>;
}

export function FlashCompose(props: Props) {
  return <ComposeSession key={props.engine + ':' + props.model} {...props} />;
}

function ComposeSession({ engine, model, language, canScore, request }: Props) {
  const words = flashCompose[language];
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<'failed' | 'invalidScore' | 'invalidCodes'>();
  const [result, setResult] = useState<Result>();

  useLayoutEffect(() => () => active.current?.abort(), []);

  function cancel() {
    active.current?.abort();
    active.current = null;
    setPending(false);
  }

  async function compose(stop_after: 'abc' | 'semantic') {
    if (!request || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setError(undefined);
    setResult(undefined);
    try {
      const response = await fetch(apiUrl('/v1/music/recipes/' + engine + '/compose'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model, stop_after,
          request: { ...request, parameters: { ...request.parameters, stream: false } },
        }),
      });
      if (!response.ok) throw new Error(response.statusText);
      const data = await response.json();
      if (controller.signal.aborted) return;
      const abc = typeof data?.abc === 'string' && data.abc.trim() ? data.abc : undefined;
      const end = data?.plan?.music_end;
      const next: Result = { abc, limit: end === 'length' || end === 'context' ? end : undefined };
      if (stop_after === 'abc') {
        if (!abc) return setError('invalidScore');
      } else {
        const codes = data?.semantic_codes;
        const parts: string[] = typeof codes === 'string' ? codes.split(',', 15001) : [];
        if (!parts.length || parts.length > 15000 || parts.some(part => {
          const match = /^\p{White_Space}*([0-9]+)\p{White_Space}*$/u.exec(part);
          return !match || Number(match[1]) > 32767;
        })) {
          return setError('invalidCodes');
        }
        next.codes = codes;
        next.count = parts.length;
      }
      setResult(next);
    } catch {
      if (!controller.signal.aborted) setError('failed');
    } finally {
      if (!controller.signal.aborted) {
        active.current = null;
        setPending(false);
      }
    }
  }

  return <details className="min-w-0 space-y-2 break-words text-xs">
    <summary className="cursor-pointer text-sm">{words.summary}</summary>
    <p>{words.hint}</p>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={button} disabled={!request || pending}
        onClick={() => compose('semantic')}>{words.getCodes}</button>
      {engine === 'audio.cpp' && canScore &&
        <button type="button" className={button} disabled={!request || pending}
          onClick={() => compose('abc')}>{words.scoreOnly}</button>}
      {pending && <>
        <span role="status">{words.wait}</span>
        <button type="button" className={button} onClick={cancel}>{words.cancel}</button>
      </>}
    </div>
    {error && <p role="alert">{words[error]}</p>}
    {result?.limit && <p role="status">{words[result.limit]}</p>}
    {result?.abc && <Output key="abc" label={words.score} value={result.abc} language={language} />}
    {result?.codes && result.count && <>
      <Output label={words.codes + ': ' + result.count} value={result.codes} language={language} />
      {engine === 'hotstep' && result.count <= 7500 && <p>{words.yue}</p>}
    </>}
  </details>;
}
