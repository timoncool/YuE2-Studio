import React, { useEffect, useState } from 'react';
import { Hint } from './kit/Hint';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { useI18n } from '../context/I18nContext';

/** Settings: whether a track's file carries its note, style and generation settings. */
export const FileTagSettings: React.FC = () => {
  const { t } = useI18n();
  const [settings, setSettings] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);

  useEffect(() => {
    fetch('/v1/library/file-tags')
      .then(async response => {
        const body = await response.json();
        if (!response.ok) throw new Error(body?.error || String(response.status));
        setSettings(Boolean(body.settings));
      })
      .catch((failure: Error) => setError(failureOf('settingsRead', failure)));
  }, []);

  const change = async (next: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch('/v1/library/file-tags', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings: next }) });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error || String(response.status));
      setSettings(Boolean(body.settings));
    } catch (failure) {
      setError(failureOf('settingsSave', failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-3 text-sm">
      <h3 className="font-semibold">{t('fileTagsTitle')}</h3>
      <p className="text-zinc-500 dark:text-zinc-400">{t('fileTagsWhy')}{' '}<Hint text={t('fileTagsWhyMore')} /></p>
      <label className="flex cursor-pointer items-center gap-3">
        <input type="checkbox" className="h-4 w-4 accent-pink-500" checked={Boolean(settings)} disabled={settings === null || busy}
               onChange={(event) => { void change(event.target.checked); }} />
        <span>{t('fileTagsCheckbox')}</span>
      </label>
      {error && <FailureNote compact failure={error} onClose={() => setError(null)} />}
    </section>
  );
};
