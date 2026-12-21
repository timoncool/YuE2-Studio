import { useEffect, useRef, useState } from 'react';
import { flashRecordingWords } from '../i18n/flashRecordingWords';
import type { Language } from '../i18n/translations';
import { useCatalogueRevision, useProfileCatalog } from '../services/nativeMusicProfiles';
import { defaultsForFlashRecordings, flashRecordingDataset, flashRecordingSettings } from '../services/flashRecordingSettings';
import { installFlashTraining, startFlashRecordings, startFlashTraining, type Dataset, type FlashRecordingTarget, type TrainingState } from '../services/training';
import { FlashRecordingFields } from './FlashRecordingFields';
import { FlashRecordingInstall } from './FlashRecordingInstall';
import { sa3TrainingText } from './HotStepSa3Training';
import { Select } from './kit/Select';

const copy: Record<string, string[]> = {
  sl: ['Ustvari nove pesmi za treniranje iz sloga in besedila. Izvirni zvok se ne uporablja.', 'V razdelku Modeli namestite paket HOT-Step Flash.', 'Napredno', 'Rezerviraj za preverjanje', 'Shrani vsakih N korakov', 'Ogrevanje', 'Okno žetonov', 'Velikost bloka', 'Globina', 'Slog vsebuje', 'Ustrezne pesmi', 'Preverite slog, besedilo in trajanje', 'Upadanje uteži'],
  en: ['Generate new songs from styles and lyrics for training. Original audio is not used.', 'Install a HOT-Step Flash set in Models.', 'Advanced', 'Held out', 'Save every', 'Warmup', 'Token window', 'Chunk', 'Depth', 'Style contains', 'Matching songs', 'Check style, lyrics and length', 'Weight decay'],
  ru: ['Создать новые песни для обучения по стилю и тексту. Исходный звук не используется.', 'Установите набор Flash для HOT-Step в разделе «Модели».', 'Дополнительно', 'Отложить для проверки', 'Сохранять каждые N шагов', 'Разогрев', 'Окно токенов', 'Размер блока', 'Глубина', 'Стиль содержит', 'Подходит песен', 'Проверьте стиль, текст и длину', 'Затухание весов'],
  de: ['Neue Trainingssongs aus Stil und Text erzeugen, ohne Originalaufnahmen.', 'Installiere ein HOT-Step-Flash-Set unter Modelle.', 'Erweitert', 'Testtitel', 'Speicherintervall', 'Aufwärmen', 'Tokenfenster', 'Blockgröße', 'Tiefe', 'Stil enthält', 'Passende Titel', 'Stil, Text und Länge prüfen', 'Gewichtsabnahme'],
  pt: ['Gerar novas músicas para treino com estilo e letra, sem usar o áudio original.', 'Instale um conjunto Flash do HOT-Step em Modelos.', 'Avançado', 'Reservar', 'Salvar a cada', 'Aquecimento', 'Janela de tokens', 'Bloco', 'Profundidade', 'Estilo contém', 'Músicas compatíveis', 'Confira estilo, letra e duração', 'Decaimento dos pesos'],
  hu: ['Új tanítódalok létrehozása stílusból és szövegből, az eredeti hang nélkül.', 'Telepíts egy HOT-Step Flash készletet a Modellek alatt.', 'Haladó', 'Ellenőrzésre', 'Mentés ennyi lépésenként', 'Bemelegítés', 'Tokenablak', 'Blokkméret', 'Mélység', 'Stílusrészlet', 'Egyező dalok', 'Ellenőrizd a stílust, a szöveget és a hosszt', 'Súlycsökkentés'],
  zh: ['根据风格和歌词生成新歌用于训练，不使用原始音频。', '请在模型中安装 HOT-Step Flash 套件。', '高级', '验证歌曲数', '保存间隔', '预热', '令牌窗口', '块大小', '深度', '风格包含', '匹配歌曲', '检查风格、歌词和时长', '权重衰减'],
  ja: ['スタイルと歌詞から学習用の新曲を生成します。原曲の音声は使いません。', 'モデルで HOT-Step Flash セットをインストールしてください。', '詳細', '検証用の曲数', '保存間隔', 'ウォームアップ', 'トークン窓', 'ブロック', '深さ', 'スタイルに含む', '一致した曲', 'スタイル、歌詞、長さを確認', '重み減衰'],
  ko: ['스타일과 가사로 학습용 새 곡을 생성합니다. 원본 오디오는 쓰지 않습니다.', '모델에서 HOT-Step Flash 세트를 설치하세요.', '고급', '검증 곡 수', '저장 간격', '준비 단계', '토큰 창', '블록 크기', '깊이', '스타일 포함', '일치하는 곡', '스타일, 가사, 길이 확인', '가중치 감소'],
};

const targetLabels: Record<string, [string, string, string]> = {
  sl: ['Cilj LoRA', 'Kopičenje gradientov', 'Okno okvirjev'],
  en: ['LoRA target', 'Gradient accumulation', 'Frame window'],
  ru: ['Что обучать', 'Накопление градиента', 'Окно кадров'],
  de: ['LoRA-Ziel', 'Gradientenakkumulation', 'Frame-Fenster'],
  pt: ['Alvo da LoRA', 'Acumulação de gradientes', 'Janela de quadros'],
  hu: ['LoRA célja', 'Gradiensgyűjtés', 'Keretablak'],
  zh: ['LoRA 训练目标', '梯度累积', '帧窗口'],
  ja: ['LoRA 学習対象', '勾配累積', 'フレーム窓'],
  ko: ['LoRA 학습 대상', '그래디언트 누적', '프레임 창'],
};

const holdoutHelp: Record<string, string> = {
  sl: 'Za treniranje pustite vsaj eno ustrezno pesem.',
  en: 'Leave at least one matching song for training.',
  ru: 'Оставьте для обучения хотя бы одну подходящую песню.',
  de: 'Mindestens ein passender Titel muss für das Training übrig bleiben.',
  pt: 'Reserve pelo menos uma música compatível para o treinamento.',
  hu: 'Legalább egy megfelelő dal maradjon a tanításhoz.',
  zh: '请至少保留一首符合条件的歌曲用于训练。',
  ja: '学習用に条件に合う曲を1曲以上残してください。',
  ko: '학습에 사용할 조건에 맞는 곡을 한 곡 이상 남겨 주세요.',
};

export function FlashTraining({ dataset, state, busy, language, labels, card, control, primary, onStarted, onRefresh, onError }: {
  dataset: Dataset; state: TrainingState; busy: boolean; language: Language;
  labels: Record<'start' | 'rank' | 'steps' | 'alpha' | 'lr' | 'seed', string>;
  card: string; control: string; primary: string; onStarted: () => void; onRefresh: () => void; onError: (text: string) => void;
}) {
  const text = copy[language] ?? copy.en;
  const words = flashRecordingWords[language];
  const [prompts, setPrompts] = useState(false);
  const [recordingTarget, setRecordingTarget] = useState<FlashRecordingTarget>('lm');
  const [drafts, setDrafts] = useState(() => ({
    lm: defaultsForFlashRecordings('lm'), dit: defaultsForFlashRecordings('dit'),
  }));
  const shared = sa3TrainingText[language] ?? sa3TrainingText.en;
  const revision = useCatalogueRevision();
  const refreshKey = `${revision}:${!!state.flash_trainer_ready}`;
  const response = useProfileCatalog('hotstep', refreshKey);
  // The hook clears its previous response only after commit. Reject it from the first render of a new key.
  const [refresh, setRefresh] = useState({ key: refreshKey, stale: undefined as typeof response });
  if (refresh.key !== refreshKey) setRefresh({ key: refreshKey, stale: response });
  const catalog = refresh.key === refreshKey && response !== refresh.stale ? response : undefined;
  const profiles = catalog?.data?.profiles.filter(p => p.recipe?.trainer === 'flash-lm-train' && p.ready);
  const [target, setTarget] = useState<'lm' | 'dit'>('lm');
  const dit = target === 'dit';
  const [targetLabel, accumLabel, windowLabel] = targetLabels[language] ?? targetLabels.en;
  const [choice, choose] = useState('');
  const [confirmedAt, setConfirmedAt] = useState<number | null>(null);
  const confirmed = confirmedAt === revision;
  const confirm = (accepted: boolean) => setConfirmedAt(accepted ? revision : null);
  const [sending, setSending] = useState(false);
  const pending = useRef(false);
  const preferred = profiles?.find(p => p.recipe?.default_for_family) ?? profiles?.[0];
  useEffect(() => {
    if (!choice && preferred) choose(preferred.id);
  }, [choice, preferred]);
  const selected = profiles?.find(p => p.id === choice) ?? (prompts || !choice ? preferred : undefined);
  const profile = selected?.id ?? '';
  const supportsDit = selected?.recipe?.dit_adapter_format === 'flash-dit-lora-v1';
  const [settings, set] = useState({ steps: 2000, rank: 16, alpha: 16, lr: 0.0001, seed: 1, holdout: 3,
    save_every: 250, warmup: 50, window: 512, accum: 1, chunk: 1024, depth: 2, wd: 0, caption_filter: '' });
  useEffect(() => {
    if (prompts && profile && !supportsDit && dit) {
      setTarget('lm');
      set(previous => ({ ...previous, window: 512 }));
      setConfirmedAt(null);
    }
  }, [prompts, profile, supportsDit, dit]);
  const limits = state.flash_limits;
  const draft = drafts[recordingTarget];
  const recordings = !prompts && limits && state.card_trains && profiles?.length
    ? flashRecordingDataset(dataset.items, limits, draft) : undefined;
  const validated = recordings && flashRecordingSettings(draft, recordings.tracks);
  const recordingDownload = !!state.flash_recording_download && !state.flash_recording_download.done;
  const locked = busy || sending || recordingDownload || (!!state.download && !state.download.done);
  const compatible = !!profile && (recordingTarget === 'lm' || supportsDit);
  const ready = limits?.recordings?.[recordingTarget]?.ready;
  const canRecord = compatible && ready && !locked && !recordings?.invalid && validated?.ok;
  const matching = prompts ? dataset.items.filter(item => item.style.includes(settings.caption_filter)) : [];
  const maxHoldout = matching.length - 1;
  const invalidHoldout = dit ? !matching.length : !Number.isInteger(settings.holdout) || settings.holdout < 0 || settings.holdout > maxHoldout;
  const invalid = matching.find(item => !item.style.trim() || (!item.instrumental && !item.lyrics.trim())
    || (limits && Math.floor(Math.min(item.seconds, limits.max_seconds) * limits.frames_per_second)
      < (dit ? limits.dit_min_frames : settings.window)));
  const perform = async (install: boolean) => {
    if (pending.current || locked) return;
    pending.current = true;
    setSending(true);
    try {
      if (!prompts) {
        if (!canRecord || !validated?.ok) return;
        await startFlashRecordings(dataset, profile, validated.settings);
        onStarted();
      } else if (install) { await installFlashTraining(); onRefresh(); }
      else {
        const { accum, holdout, chunk, ...common } = settings;
        await startFlashTraining(dataset, profile, { ...common, target, ...(dit ? { accum } : { holdout, chunk }) }, confirmed);
        onStarted();
      }
    } catch (e) { onError(e instanceof Error ? e.message : String(e)); }
    finally { pending.current = false; setSending(false); }
  };
  const field = (key: Exclude<keyof typeof settings, 'caption_filter'>, label: string, min = 1, step: number | 'any' = 1) =>
    <label className="block text-xs">{label}<input required className={control} type="number" min={min}
      aria-invalid={key === 'holdout' && invalidHoldout ? true : undefined}
      max={key === 'seed' ? 4294967295 : key === 'depth' ? 3 : key === 'holdout' ? Math.max(0, maxHoldout) : step === 1 ? 2147483647 : undefined}
      step={step} value={Number.isNaN(settings[key]) ? '' : settings[key]} onChange={e => set({ ...settings, [key]: e.target.valueAsNumber })} /></label>;
  if (!state.card_trains) return <p>{shared[2]}</p>;
  const catalogMessage = !catalog ? <p role="status">HOT-Step…</p>
    : catalog.error || !profiles ? <p role="alert">{shared[3]}</p>
    : !profiles.length ? <p>{text[1]}</p> : null;
  const switchMode = <button type="button" className="block max-w-full break-words text-left text-xs underline"
    disabled={sending} onClick={() => { confirm(false); setPrompts(!prompts); }}>
    {prompts ? words.own : text[0]}
  </button>;
  const profileField = profiles && <Select<string> label="ACE Music V1 Flash · HOT-Step" inputClassName={control + ' min-w-0 w-full'}
      value={profile} disabled={sending} className="min-w-0"
      options={profiles.map(p => {
        const variant = p.recipe?.variant?.trim();
        const label = variant && !profiles.some(other => other !== p && other.recipe?.variant?.trim() === variant)
          ? variant : p.label;
        return { value: p.id, label };
      })} onChange={id => {
        choose(id);
        if (prompts && dit && profiles.find(p => p.id === id)?.recipe?.dit_adapter_format !== 'flash-dit-lora-v1') {
          setTarget('lm');
          set({ ...settings, window: 512 });
        }
        confirm(false);
      }} />;
  const formClass = card + ' min-w-0 max-w-full space-y-3 break-words';
  const recordingHeader = !prompts && <>
    <div className="text-sm"><strong>{words.own}</strong><p className="text-xs">{words.ownHint}</p></div>
    {catalogMessage ?? <>
      {profileField}
      <Select<FlashRecordingTarget> label={words.target} inputClassName={control + ' min-w-0 w-full'}
        className="min-w-0" value={recordingTarget} disabled={sending}
        options={[{ value: 'lm', label: words.lm }, ...(supportsDit || recordingTarget === 'dit'
          ? [{ value: 'dit' as const, label: words.dit, disabled: !supportsDit }] : [])]}
        onChange={setRecordingTarget} />
      {!compatible && <p role="alert" className="text-xs">{choice} · {words[recordingTarget]} · {text[1]}</p>}
    </>}
  </>;
  const recordingFields = !prompts && <>
    {recordings && <>
      <FlashRecordingFields draft={draft} onChange={next => setDrafts({ ...drafts, [recordingTarget]: next })}
        tracks={recordings.tracks} tokens={recordings.tokens} disabled={locked}
        language={language} labels={labels} control={control} />
      <p role="status" className="text-xs">{words.count}: {recordings.tracks}
        {recordings.invalid && <> · {words.check}: {recordings.invalid.title}</>}</p>
    </>}
    {!catalogMessage && ready && <button className={primary} disabled={!canRecord}>{labels.start}</button>}
  </>;
  const downloading = state.download && !state.download.done;
  const canTrain = state.flash_trainer_ready && !catalogMessage && confirmed && (!dit || supportsDit)
    && !locked && !invalid && !invalidHoldout && !!profile;
  const promptFields = prompts && (catalogMessage ?? (!state.flash_trainer_ready ? <>
    <p className="text-sm">{text[0]}</p>
    <button type="button" disabled={locked} className={primary}
      onClick={() => void perform(true)}>{shared[downloading ? 5 : 4]}</button>
  </> : <>
    {profileField}
    {(supportsDit || dit) && <Select<'lm' | 'dit'> label={targetLabel} inputClassName={control} value={target}
      options={supportsDit ? [{ value: 'lm', label: 'LM' }, { value: 'dit', label: 'DiT' }] : [{ value: 'lm', label: 'LM' }]}
      onChange={value => {
        if (value === target) return;
        setTarget(value);
        set({ ...settings, window: value === 'dit' ? 768 : 512 });
        confirm(false);
      }} />}
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {field('steps', labels.steps)}{field('rank', labels.rank)}{field('alpha', labels.alpha, 1e-9, 'any')}
      {field('lr', labels.lr, 1e-12, 'any')}{field('seed', labels.seed, 0)}{dit ? field('accum', accumLabel) : field('holdout', text[3], 0)}
    </div>
    <details><summary className="cursor-pointer text-sm">{text[2]}</summary>
      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {field('save_every', text[4])}{field('warmup', text[5], 0)}{field('window', dit ? windowLabel : text[6], dit ? 8 : 2)}
        {!dit && field('chunk', text[7])}{field('depth', text[8])}{field('wd', text[12], 0, 'any')}
        <label className="text-xs">{text[9]}<input className={control} value={settings.caption_filter} onChange={e => set({ ...settings, caption_filter: e.target.value })} /></label>
      </div>
    </details>
    <p className="text-xs" role="status">{text[10]}: {matching.length}{!dit && <> · {text[3]}: {Number.isFinite(settings.holdout) ? settings.holdout : '—'}</>}
      {invalidHoldout && <> · {holdoutHelp[language] ?? holdoutHelp.en}</>}
      {invalid && <> · {text[11]}: {invalid.title}</>}</p>
    <label className="flex items-center gap-2 text-sm"><input required type="checkbox" checked={confirmed} onChange={e => confirm(e.target.checked)} />{text[0]}</label>
    <button className={primary} disabled={!canTrain}>{labels.start}</button>
  </>));
  return <form className={formClass} onSubmit={event => {
    event.preventDefault();
    if (prompts ? canTrain : canRecord) void perform(false);
  }}>
    {recordingHeader}
    <div hidden={prompts} className="empty:hidden">
      <FlashRecordingInstall state={state} target={recordingTarget} language={language} busy={locked || !compatible}
        primary={primary} onRefresh={onRefresh} onError={onError} />
    </div>
    {recordingFields}
    {promptFields}
    {(prompts || !catalogMessage) && switchMode}
  </form>;
}
