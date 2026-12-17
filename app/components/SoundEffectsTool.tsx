import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ErrorNote } from './kit/ErrorNote';
import type { YueRequest } from '../types';
import { useI18n } from '../context/I18nContext';
import { queryClient, useCatalogue, type CatalogueModel } from '../services/studioQueries';
import { nativeMusicSourceStrings, musicSourceStrings } from '../i18n/musicSource';
import { AudioCppModelInstall, useAudioInstallDevice } from './HeartMuLaControls';
import { AudioWaveform } from 'lucide-react';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';
import { ActionReason, ActionRow, ToolCard, ToolState } from './kit/ToolCard';
import { ToolModelPicker } from './ToolModelPicker';
import { FieldHint, FieldLabel } from './kit/FieldLabel';
import { toolsPageStrings } from '../i18n/toolsPage';
import { formatSize } from '../services/fileSize';

const catalogueUrl = '/v1/tools/sound-effects/model';

const strings = {
  en: { heading: 'Sound effects', description: 'Sound description (English or Chinese)', create: 'Generate sound effect', checking: 'Checking MOSS-SoundEffect…', unavailable: 'MOSS-SoundEffect is unavailable.', saved: 'Sound effects are saved in the library.' },
  ru: { heading: 'Звуковые эффекты', description: 'Описание звука на английском или китайском', create: 'Создать звуковой эффект', checking: 'Проверяется MOSS-SoundEffect…', unavailable: 'MOSS-SoundEffect недоступен.', saved: 'Эффекты сохраняются в библиотеке.' },
  zh: { heading: '音效', description: '声音描述（英语或中文）', create: '生成音效', checking: '正在检查 MOSS-SoundEffect…', unavailable: 'MOSS-SoundEffect 不可用。', saved: '音效会保存到资料库。' },
  ja: { heading: '効果音', description: '音の説明（英語または中国語）', create: '効果音を生成', checking: 'MOSS-SoundEffect を確認しています…', unavailable: 'MOSS-SoundEffect は利用できません。', saved: '効果音はライブラリに保存されます。' },
  ko: { heading: '효과음', description: '소리 설명(영어 또는 중국어)', create: '효과음 생성', checking: 'MOSS-SoundEffect를 확인하는 중…', unavailable: 'MOSS-SoundEffect를 사용할 수 없습니다.', saved: '효과음은 라이브러리에 저장됩니다.' },
  pt: { heading: 'Efeitos sonoros', description: 'Descrição do som (inglês ou chinês)', create: 'Gerar efeito sonoro', checking: 'Verificando MOSS-SoundEffect…', unavailable: 'MOSS-SoundEffect está indisponível.', saved: 'Os efeitos são salvos na biblioteca.' },
  hu: { heading: 'Hangeffektek', description: 'A hang leírása (angolul vagy kínaiul)', create: 'Hangeffekt létrehozása', checking: 'MOSS-SoundEffect ellenőrzése…', unavailable: 'A MOSS-SoundEffect nem érhető el.', saved: 'Az effektek a könyvtárba kerülnek.' },
  de: { heading: 'Soundeffekte', description: 'Klangbeschreibung (Englisch oder Chinesisch)', create: 'Soundeffekt erzeugen', checking: 'MOSS-SoundEffect wird geprüft …', unavailable: 'MOSS-SoundEffect ist nicht verfügbar.', saved: 'Soundeffekte werden in der Bibliothek gespeichert.' },
  sl: { heading: 'Zvočni učinki', description: 'Opis zvoka (v angleščini ali kitajščini)', create: 'Ustvari zvočni učinek', checking: 'Preverjam MOSS-SoundEffect …', unavailable: 'MOSS-SoundEffect ni na voljo.', saved: 'Zvočni učinki se shranijo v knjižnico.' },
};

type Status = CatalogueModel & {
  name: string;
  missing?: string[];
  missing_bytes: number;
  installable?: boolean;
  license_url: string;
  duration_seconds: { min: number; max: number; default: number };
};

const subscribeToCatalogue = (notify: () => void) => queryClient.getQueryCache().subscribe(notify);
const readCatalogue = () => queryClient.getQueryState<{ models: Status[] }>(['catalogue', catalogueUrl]);

export function SoundEffectsTool({ control, busy, onGenerate }: {
  control: string;
  busy: boolean;
  onGenerate: (request: YueRequest) => void;
}) {
  const { language } = useI18n();
  const text = strings[language];
  const model = nativeMusicSourceStrings[language];
  const common = musicSourceStrings[language];
  const [description, setDescription] = useState('');
  const [duration, setDuration] = useState('');
  const catalogueState = useSyncExternalStore(subscribeToCatalogue, readCatalogue);
  const [pendingInstalls, setPendingInstalls] = useState(0);
  const status = catalogueState?.data?.models[0];
  const installing = status?.installing;
  const canInstall = status && !status.ready && status.installable;
  const download = canInstall && status.missing_bytes > 0;
  const runtimeMissing = canInstall && status.missing?.includes('audio.cpp runtime');
  const installFailed = canInstall && status.download?.error && status.download.error !== 'cancelled';
  const showInstaller = download || runtimeMissing || installing || installFailed || pendingInstalls > 0;
  const catalogue = useCatalogue(catalogueUrl, { idleMs: showInstaller ? 1_000 : undefined });
  const deviceInstall = useAudioInstallDevice(catalogueUrl);
  const catalogueFailed = catalogueState?.status === 'error';
  const deviceValidated = catalogueState?.status === 'success' && !deviceInstall.installDisabled;

  const page = toolsPageStrings[language];
  const limit = status?.duration_seconds;
  const filled = useRef(false);
  useEffect(() => { if (limit && !filled.current) { filled.current = true; setDuration(String(limit.default)); } }, [limit]);
  const seconds = Number(duration);
  const inRange = Boolean(limit && duration.trim() && seconds >= limit.min && seconds <= limit.max);
  const reason = !description.trim() ? page.describeSound : limit && !inRange ? `${page.duration}: ${page.range(new Intl.NumberFormat(language).format(limit.min), new Intl.NumberFormat(language).format(limit.max))}` : busy ? page.otherGeneration : null;
  const canCreate = Boolean(deviceValidated && status?.ready && inRange && !reason);
  const installed = installing ? undefined : status?.ready ? true : download || runtimeMissing ? false : undefined;

  return <ToolCard icon={<AudioWaveform size={17} />} title={text.heading}
    state={status && !installing && (status.ready ? deviceValidated && <ToolState tone="ready">{page.ready}</ToolState>
      : download || runtimeMissing ? <ToolState tone="missing">{download ? page.needsDownload(formatSize(status.missing_bytes, language)) : page.needsDownloadShort}</ToolState>
        : <ToolState tone="blocked">{page.unavailable}</ToolState>)}
    description={page.sfxDescription}
    action={<>
      {status && showInstaller ? <AudioCppModelInstall model={status.id} bytes={status.missing_bytes} fit
          target={{ catalogue: catalogueUrl, installPath: '/v1/music/audio-cpp/models/install', label: status.name }}
          windowRow={{ model: status, setPendingInstalls, downloadedLabel: page.modelInstalled }}
          canInstall={Boolean(download || runtimeMissing)} installDisabled={deviceInstall.installDisabled}
          offline={catalogueFailed && !installing && pendingInstalls === 0}
          language={language} onInstalled={() => void catalogue.refetch()} />
      : catalogueFailed ? null
      : !status ? <p role="status" className="text-xs text-zinc-500 dark:text-zinc-400">{text.checking}</p>
      : !status.ready ? <p role="status" className="text-xs">{model.unavailable}</p>
      : <ActionRow>
        <ActionReason>{deviceValidated ? reason ?? page.inLibrary : text.checking}</ActionReason>
        <PrimaryButton disabled={!canCreate}
          onClick={() => {
            if (!canCreate) return;
            onGenerate({ music_source: { kind: 'audio_cpp', model: status.id }, style: description.trim(),
              lyrics: '', duration_seconds: seconds, output_format: 'wav32' });
          }}>{text.create}</PrimaryButton>
      </ActionRow>}
      {catalogueFailed && <div className="flex flex-wrap items-center gap-2 text-xs">
        <ErrorNote compact text={text.unavailable} action={{ label: common.refresh, run: () => void catalogue.refetch() }} />
      </div>}
    </>}>
    {status && <ToolModelPicker tool="effects" value={status.id} onDeviceSavePhase={deviceInstall.onDeviceSavePhase}
      models={[{ id: status.id, name: status.name, installed, bytes: installed === undefined ? undefined : status.missing_bytes }]} />}
    <label className="grid text-xs">
      <FieldLabel>{page.sfxPrompt}</FieldLabel>
      <FieldHint>{page.sfxPromptHint}</FieldHint>
      <textarea rows={3} value={description} className={control} onChange={event => setDescription(event.target.value)} />
    </label>
    <label className="grid text-xs">
      <FieldLabel>{page.duration}</FieldLabel>
      {limit && <FieldHint>{page.range(new Intl.NumberFormat(language).format(limit.min), new Intl.NumberFormat(language).format(limit.max))}</FieldHint>}
      <input type="number" className={`${control} max-w-32`} value={duration} min={limit?.min} max={limit?.max}
        step={0.1} onChange={event => setDuration(event.target.value)} />
    </label>
  </ToolCard>;
}
