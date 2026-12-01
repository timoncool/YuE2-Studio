import { useId, useRef, useState } from 'react';
import { Ellipsis, FileUp } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { rvcVoiceStrings } from '../i18n/rvcVoices';
import { toolsPageStrings } from '../i18n/toolsPage';
import { voicesPageStrings } from '../i18n/voicesPage';
import { clearLastRvcVoice } from '../services/rvcQuick';
import { responseJson, type Voice, voiceName } from '../services/rvcVoices';
import { ConfirmDialog } from './ConfirmDialog';
import { RvcCuratedVoices } from './RvcCuratedVoices';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';
import { CatalogSegments } from './kit/Catalog';
import { Disclosure } from './kit/Disclosure';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { FieldHint } from './kit/FieldLabel';
import { PickerOption, PickerPill } from './kit/PickerPill';

const URL = '/v1/rvc/voices';
const CARD = 'rounded-2xl border border-zinc-200 bg-white dark:border-white/10 dark:bg-white/[0.03]';

export function VoicesMine({ voices, onChoose, onInstalled, onRemoved, onOpenTraining }: {
  voices: Voice[] | null;
  onChoose: (id: string) => void;
  onInstalled: (voice: Voice) => void;
  onRemoved: (id: string) => void;
  onOpenTraining: () => void;
}) {
  const { language, t } = useI18n();
  const labels = rvcVoiceStrings[language];
  const text = voicesPageStrings[language];
  const chooseFile = toolsPageStrings[language].chooseFile;
  const [segment, setSegment] = useState<'mine' | 'catalog'>('mine');
  const [error, setError] = useState<Failure | null>(null);
  const [removing, setRemoving] = useState<Voice | null>(null);
  const [operation, setOperation] = useState<'import' | 'delete' | null>(null);
  const [model, setModel] = useState<File>();
  const [index, setIndex] = useState<File>();
  const modelInput = useRef<HTMLInputElement>(null);
  const indexInput = useRef<HTMLInputElement>(null);
  const modelHelpId = useId();
  const indexHelpId = useId();
  const busy = operation !== null;

  async function removeVoice(target: Voice) {
    setRemoving(null);
    setOperation('delete');
    setError(null);
    try {
      await responseJson(await fetch(`${URL}/${encodeURIComponent(target.id)}`, { method: 'DELETE' }));
      clearLastRvcVoice(target.id);
      onRemoved(target.id);
    } catch (failure) {
      setError(failureOf('voiceDelete', failure));
    } finally {
      setOperation(null);
    }
  }

  async function importVoice() {
    if (!model || busy || !voices) return;
    setOperation('import');
    setError(null);
    try {
      const form = new FormData();
      form.append('model', model);
      if (index) form.append('index', index);
      onInstalled(await responseJson<Voice>(await fetch(`${URL}/import`, { method: 'POST', body: form })));
      setModel(undefined);
      setIndex(undefined);
    } catch (failure) {
      setError(failureOf('voiceImport', failure));
    } finally {
      setOperation(null);
    }
  }

  return (
    <div className="space-y-4">
      <CatalogSegments<'mine' | 'catalog'> value={segment} onChange={setSegment} label={labels.voice}
        options={[{ value: 'mine', label: text.installed }, { value: 'catalog', label: text.catalog }]} />

      {segment === 'catalog' ? (
        <RvcCuratedVoices onInstalled={onInstalled} onChoose={onChoose} disabled={!voices || busy}
          installedIds={new Set(voices?.map(voice => voice.id))} />
      ) : (
        <>
          {error && <FailureNote compact failure={error} onClose={() => setError(null)} />}
          {voices?.length === 0 && (
            <div className={`${CARD} space-y-3 p-4 text-sm text-zinc-600 dark:text-zinc-300`}>
              <div>{text.empty}</div>
              <div className="flex flex-wrap items-center gap-2">
                <PrimaryButton onClick={() => setSegment('catalog')}>{text.openCatalog}</PrimaryButton>
                <SecondaryButton onClick={onOpenTraining}>{text.training}</SecondaryButton>
              </div>
            </div>
          )}
          {voices && voices.length > 0 && (
            <ul className={`${CARD} divide-y divide-zinc-100 dark:divide-white/5`}>
              {voices.map(voice => (
                <li key={voice.id} className="flex flex-wrap items-center gap-2 px-4 py-3">
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold text-zinc-900 dark:text-white">{voiceName(voice)}</span>
                  <SecondaryButton disabled={busy} onClick={() => onChoose(voice.id)}>{text.applyVoice}</SecondaryButton>
                  <PickerPill label={`${t('moreActions')}: ${voiceName(voice)}`} align="right" icon={<Ellipsis size={16} aria-hidden />}>
                    {close => <PickerOption action selected={false} disabled={busy} name={t('delete')} onPick={() => {
                      close();
                      setRemoving(voice);
                    }} />}
                  </PickerPill>
                </li>
              ))}
            </ul>
          )}
          <Disclosure title={labels.ownFiles} className={`${CARD} p-4`}>
            <div className="grid gap-4 text-xs sm:grid-cols-2">
              <div className="grid content-start gap-1">
                <div id={modelHelpId}><FieldHint>{labels.modelHelp}</FieldHint></div>
                <SecondaryButton className="justify-start" disabled={busy || !voices} aria-describedby={modelHelpId}
                  aria-label={`${labels.model}: ${model?.name ?? chooseFile}`} onClick={() => modelInput.current?.click()}>
                  <FileUp size={13} aria-hidden /><span className="truncate">{model?.name ?? chooseFile}</span>
                </SecondaryButton>
                <input ref={modelInput} className="hidden" type="file" accept=".pth,.pt"
                  onChange={event => { setModel(event.target.files?.[0]); event.target.value = ''; }} />
              </div>
              <div className="grid content-start gap-1">
                <div id={indexHelpId}><FieldHint>{labels.indexHelp}</FieldHint></div>
                <SecondaryButton className="justify-start" disabled={busy || !voices} aria-describedby={indexHelpId}
                  aria-label={`${labels.index}: ${index?.name ?? chooseFile}`} onClick={() => indexInput.current?.click()}>
                  <FileUp size={13} aria-hidden /><span className="truncate">{index?.name ?? chooseFile}</span>
                </SecondaryButton>
                <input ref={indexInput} className="hidden" type="file" accept=".index"
                  onChange={event => { setIndex(event.target.files?.[0]); event.target.value = ''; }} />
              </div>
            </div>
            <SecondaryButton className="mt-4" onClick={() => void importVoice()} disabled={!model || busy || !voices}>
              {operation === 'import' ? labels.importing : labels.import}
            </SecondaryButton>
          </Disclosure>
        </>
      )}

      {removing && <ConfirmDialog isOpen title={labels.remove} confirmLabel={t('delete')}
        message={labels.confirmRemove.replace('{name}', () => voiceName(removing))}
        onConfirm={() => void removeVoice(removing)} onCancel={() => setRemoving(null)} />}
    </div>
  );
}
