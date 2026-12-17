import React, { useEffect, useRef, useState, type SetStateAction } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ErrorNote } from './kit/ErrorNote';
import { serviceErrorStrings } from '../i18n/ruFixServiceErrors';
import type { YueRequest } from '../types';
import { useI18n } from '../context/I18nContext';
import { apiUrl } from '../services/apiBase';
import { queryClient, readJson, type CatalogueModel } from '../services/studioQueries';
import { musicSourceStrings, nativeMusicSourceStrings } from '../i18n/musicSource';
import { AudioCppModelInstall, useAudioInstallDevice, type AudioInstallAttempt } from './HeartMuLaControls';
import { Clapperboard, FileVideo } from 'lucide-react';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';
import { ActionReason, ActionRow, ToolCard, ToolState } from './kit/ToolCard';
import { ToolModelPicker } from './ToolModelPicker';
import { FieldHint, FieldLabel } from './kit/FieldLabel';
import { toolsPageStrings } from '../i18n/toolsPage';
import { formatSize } from '../services/fileSize';

const catalogueUrl = '/v1/tools/controlfoley/model';
const installAttemptKey = ['audio-install-attempt', catalogueUrl];

function setInstallAttempt(update: SetStateAction<AudioInstallAttempt | null>) {
  queryClient.setQueryData<AudioInstallAttempt | null>(installAttemptKey, current =>
    typeof update === 'function' ? update(current ?? null) : update);
}

const strings = {
  en: { description: 'Makes the sound for a video — steps, hits, ambience — from the picture itself and, if you like, a short description.', chooseVideo: 'Choose a video', heading: 'Sound from video', source: 'Original video', prompt: 'Sound description (optional)', limit: 'Seconds from the start of the video', create: 'Generate sound', error: 'Could not import the video.', ffmpeg: 'Install FFmpeg and make it available on the Studio computer’s PATH.' },
  ru: { description: 'Создаёт звук под видео — шаги, удары, фон — по самой картинке и, если нужно, по короткому описанию.', chooseVideo: 'Выбрать видео', heading: 'Звук для видео', source: 'Исходное видео', prompt: 'Описание звука (необязательно)', limit: 'Секунды от начала видео', create: 'Создать звук', error: 'Не удалось импортировать видео.', ffmpeg: 'Установите FFmpeg и добавьте его в PATH на компьютере со Studio.' },
  zh: { description: '根据画面本身（可附简短描述）为视频生成声音：脚步、撞击、环境声。', chooseVideo: '选择视频', heading: '为视频配音效', source: '源视频', prompt: '声音描述（可选）', limit: '从视频起始处截取的秒数', create: '生成音频', error: '无法导入视频。', ffmpeg: '请安装 FFmpeg 并将其加入 Studio 所在电脑的 PATH。' },
  ja: { description: '映像そのものと、必要なら短い説明から、足音・衝撃音・環境音などの音を作ります。', chooseVideo: '動画を選ぶ', heading: '動画の効果音', source: '元の動画', prompt: '音の説明（任意）', limit: '動画の先頭からの秒数', create: '音声を生成', error: '動画をインポートできませんでした。', ffmpeg: 'Studio が動くコンピューターで FFmpeg をインストールし、PATH に追加してください。' },
  ko: { description: '영상 자체와 원하면 짧은 설명으로 발소리, 타격음, 배경음 같은 소리를 만듭니다.', chooseVideo: '동영상 선택', heading: '동영상 효과음', source: '원본 동영상', prompt: '소리 설명(선택)', limit: '동영상 시작부터의 초', create: '소리 생성', error: '동영상을 가져오지 못했습니다.', ffmpeg: 'Studio 컴퓨터에 FFmpeg를 설치하고 PATH에 추가하세요.' },
  pt: { description: 'Cria o som de um vídeo — passos, impactos, ambiente — a partir da própria imagem e, se quiser, de uma breve descrição.', chooseVideo: 'Escolher vídeo', heading: 'Som para vídeo', source: 'Vídeo original', prompt: 'Descrição do som (opcional)', limit: 'Segundos desde o início do vídeo', create: 'Gerar som', error: 'Não foi possível importar o vídeo.', ffmpeg: 'Instale o FFmpeg e adicione-o ao PATH do computador do Studio.' },
  hu: { description: 'A képből és választható rövid leírásból elkészíti a videó hangját, például lépéseket, ütközést vagy környezeti hangot.', chooseVideo: 'Videó kiválasztása', heading: 'Hang videóhoz', source: 'Eredeti videó', prompt: 'Hang leírása (választható)', limit: 'Másodpercek a videó elejétől', create: 'Hang létrehozása', error: 'Nem sikerült importálni a videót.', ffmpeg: 'Telepítsd az FFmpeg-et, és vedd fel a stúdiót futtató gép PATH változójába.' },
  de: { description: 'Erzeugt aus dem Bild und auf Wunsch einer kurzen Beschreibung den Ton eines Videos, etwa Schritte, Aufpralle und Umgebungsgeräusche.', chooseVideo: 'Video wählen', heading: 'Ton zum Video', source: 'Originalvideo', prompt: 'Klangbeschreibung (optional)', limit: 'Sekunden ab Beginn des Videos', create: 'Ton erzeugen', error: 'Das Video konnte nicht importiert werden.', ffmpeg: 'Installiere FFmpeg und mach es im PATH des Studio-Computers verfügbar.' },
  sl: { description: 'Iz slike in po želji kratkega opisa ustvari zvok videa, na primer korake, udarce in zvoke okolja.', chooseVideo: 'Izberite video', heading: 'Zvok za video', source: 'Izvirni video', prompt: 'Opis zvoka (neobvezno)', limit: 'Sekunde od začetka videa', create: 'Ustvari zvok', error: 'Videa ni bilo mogoče uvoziti.', ffmpeg: 'Namestite FFmpeg in ga omogočite v PATH računalnika s studiem.' },
};

type Model = CatalogueModel & {
  name: string;
  missing: string[];
  missing_bytes: number;
  installable?: boolean;
  license_url: string;
  duration_seconds: { min: number; max: number; default: number };
};

export function ControlFoleyTool({ control, busy, onGenerate }: {
  control: string;
  busy: boolean;
  onGenerate: (request: YueRequest) => void;
}) {
  const { language } = useI18n();
  const text = strings[language];
  const modelText = nativeMusicSourceStrings[language];
  const common = musicSourceStrings[language];
  const { data: attempt = null } = useQuery<AudioInstallAttempt | null>({
    queryKey: installAttemptKey,
    enabled: false,
    gcTime: Infinity,
  }, queryClient);
  const catalogue = useQuery({
    queryKey: ['catalogue', catalogueUrl],
    // The first post-install read must be able to populate the cache after the pane closes.
    queryFn: async () => {
      const model = await readJson<Model>(apiUrl(catalogueUrl));
      if (model?.id !== 'controlfoley' || typeof model.ready !== 'boolean') {
        throw new Error('Invalid ControlFoley model catalogue');
      }
      return { models: [model] };
    },
    gcTime: Infinity,
    notifyOnChangeProps: 'all',
    refetchInterval: query => attempt || query.state.data?.models[0]?.installing ? 1_000 : false,
  }, queryClient);
  const deviceInstall = useAudioInstallDevice(catalogueUrl, catalogue.refetch);
  const [source, setSource] = useState<File>();
  const fileInput = useRef<HTMLInputElement>(null);
  const [description, setDescription] = useState('');
  const [duration, setDuration] = useState('');
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<{ detail: string; generating: boolean } | null>(null);
  const status = catalogue.data?.models[0];
  const installing = status?.installing;
  const page = toolsPageStrings[language];
  const limits = status?.duration_seconds;
  const filled = useRef(false);
  useEffect(() => { if (limits && !filled.current) { filled.current = true; setDuration(String(limits.default)); } }, [limits]);
  const seconds = Number(duration);
  const inRange = Boolean(limits && duration.trim() && seconds >= limits.min && seconds <= limits.max);
  const noFfmpeg = Boolean(status?.missing.includes('FFmpeg'));
  const reason = noFfmpeg ? text.ffmpeg : !source ? page.chooseVideo : limits && !inRange ? `${page.foleySeconds}: ${page.range(new Intl.NumberFormat(language).format(limits.min), new Intl.NumberFormat(language).format(limits.max))}` : busy ? page.otherGeneration : null;
  const canCreate = Boolean(status?.ready && inRange && !reason && !uploading);
  const canInstall = status && !status.ready && status.installable;
  const download = canInstall && status.missing_bytes > 0;
  const runtimeMissing = canInstall && status.missing.includes('audio.cpp runtime');
  const installFailed = !status?.ready && status?.download?.error && status.download.error !== 'cancelled';
  const installed = installing ? undefined : status?.ready && !noFfmpeg ? true : download || runtimeMissing ? false : undefined;
  const [queued, setQueued] = useState(false);

  async function generate(): Promise<boolean> {
    if (!source || !canCreate) return false;
    setUploading(true);
    setError(null);
    let generating = false;
    try {
      const ext = source.name.split('.').at(-1)?.toLowerCase();
      if (!ext || !['mp4', 'mov', 'webm', 'mkv'].includes(ext)) throw new Error(text.error);
      const name = `foley-${crypto.randomUUID()}.${ext}`;
      const response = await fetch(apiUrl(`/v1/videos?name=${encodeURIComponent(name)}`), {
        method: 'POST', body: source,
      });
      if (!response.ok) {
        const problem = await response.json().catch(() => null);
        throw new Error(problem?.error || text.error);
      }
      const imported = await response.json() as { name?: string };
      if (!imported.name) throw new Error(text.error);
      generating = true;
      onGenerate({ music_source: { kind: 'audio_cpp', model: 'controlfoley' }, controlfoley_video: imported.name,
        style: description.trim(), lyrics: '', duration_seconds: seconds, output_format: 'wav32' });
      return true;
    } catch (problem) {
      setError({ detail: problem instanceof Error ? problem.message : String(problem), generating });
      return false;
    } finally {
      setUploading(false);
    }
  }

  return <ToolCard icon={<Clapperboard size={17} />} title={text.heading}
    state={status && !installing && (status.ready && !noFfmpeg ? <ToolState tone="ready">{page.ready}</ToolState>
      : download || runtimeMissing ? <ToolState tone="missing">{download ? page.needsDownload(formatSize(status.missing_bytes, language)) : page.needsDownloadShort}</ToolState>
        : <ToolState tone="blocked">{page.unavailable}</ToolState>)}
    description={text.description}
    action={<>
      {status && (download || runtimeMissing || installing || installFailed || attempt) ? <>
          <AudioCppModelInstall model="controlfoley" bytes={status.missing_bytes} fit
            target={{ catalogue: catalogueUrl, installPath: '/v1/music/audio-cpp/models/install', label: status.name }}
            windowRow={{ model: status, attempt, setAttempt: setInstallAttempt, refreshCatalogue: catalogue.refetch, downloadedLabel: page.modelInstalled }}
            canInstall={Boolean(download || runtimeMissing)} installDisabled={deviceInstall.installDisabled}
            offline={catalogue.isError && !installing && !attempt}
            language={language} onInstalled={() => void catalogue.refetch()} />
          {noFfmpeg && <ActionReason>{text.ffmpeg}</ActionReason>}
        </>
      : catalogue.isError ? null
      : !status ? <p role="status" className="text-xs text-zinc-500 dark:text-zinc-400">{modelText.loading}</p>
      : !status.ready && !noFfmpeg ? <p role="status" className="text-xs">{modelText.unavailable}</p>
      : <ActionRow>
        <ActionReason>{reason ?? (queued ? page.inLibrary : '')}</ActionReason>
        <PrimaryButton disabled={!canCreate} onClick={() => void generate().then(ok => setQueued(ok))}>{text.create}</PrimaryButton>
      </ActionRow>}
      {catalogue.isError && <div className="flex flex-wrap items-center gap-2 text-xs">
        <ErrorNote compact text={modelText.error} action={{ label: common.refresh, run: () => void catalogue.refetch() }} />
      </div>}
    </>}
    error={error && <ErrorNote text={error.generating ? serviceErrorStrings[language].foleyGenerateFailed : text.error}
      detail={error.detail} onClose={() => setError(null)} />}>
    {status && <ToolModelPicker tool="foley" value="controlfoley" disabled={uploading} onDeviceSavePhase={deviceInstall.onDeviceSavePhase}
      models={[{ id: 'controlfoley', name: status.name, installed, bytes: installed === undefined ? undefined : status.missing_bytes }]} />}
    <div className="grid text-xs">
      <FieldLabel hidden>{text.source}</FieldLabel>
      <div className="flex min-w-0 items-center gap-2">
        <SecondaryButton disabled={uploading} aria-label={`${text.source}: ${source?.name ?? text.chooseVideo}`} onClick={() => fileInput.current?.click()}><FileVideo size={13} aria-hidden />{text.chooseVideo}</SecondaryButton>
        {source && <span className="min-w-0 truncate text-zinc-600 dark:text-zinc-300" title={source.name}>{source.name}</span>}
      </div>
      <input ref={fileInput} type="file" className="hidden" accept=".mp4,.mov,.webm,.mkv" aria-label={text.source}
        onChange={event => { setSource(event.target.files?.[0]); setQueued(false); event.target.value = ''; }} />
    </div>
    <label className="grid text-xs">
      <FieldLabel>{text.prompt}</FieldLabel>
      <textarea rows={2} className={control} value={description} onChange={event => setDescription(event.target.value)} />
    </label>
    <label className="grid text-xs">
      <FieldLabel>{page.foleySeconds}</FieldLabel>
      {limits && <FieldHint>{page.range(new Intl.NumberFormat(language).format(limits.min), new Intl.NumberFormat(language).format(limits.max))}</FieldHint>}
      <input type="number" className={`${control} max-w-32`} value={duration} min={limits?.min} max={limits?.max}
        step={0.1} onChange={event => setDuration(event.target.value)} />
    </label>
  </ToolCard>;
}
