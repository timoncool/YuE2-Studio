import React, { useEffect, useState } from 'react';
import { useI18n } from '../context/I18nContext';
import { Switch } from './kit/Switch';

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

export const RuntimeSettings: React.FC = () => {
  const { t } = useI18n();
  const invoke = (window as unknown as { __TAURI__?: { core?: { invoke?: Invoke } } }).__TAURI__?.core?.invoke;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (invoke) {
      void invoke('runtime_player')
        .then(value => { if (!cancelled) setEnabled(value === true); })
        .catch(reason => { if (!cancelled) setError(String(reason)); });
    }
    return () => { cancelled = true; };
  }, [invoke]);

  const change = async (next: boolean) => {
    if (!invoke) return;
    setError(null);
    setWorking(true);
    try {
      const saved = await invoke('set_runtime_player', { enabled: next });
      setEnabled(saved === true);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setWorking(false);
    }
  };

  return (
    <section className="max-w-xl space-y-3 text-sm">
      <Switch label={t('shellRuntimeEnabled')} hint={t('shellRuntimeHint')} checked={enabled === true}
        disabled={!invoke || enabled === null || working} onChange={next => void change(next)} />
      {!invoke && <p className="text-xs text-zinc-500">{t('shellRuntimeDesktopOnly')}</p>}
      {error && <p role="alert" className="text-xs text-rose-600 dark:text-rose-300">{error}</p>}
    </section>
  );
};
