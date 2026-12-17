import React, { useEffect, useState } from 'react';
import { Notice } from './kit/Notice';
import { FieldError } from './kit/FieldLabel';
import { SoundSource } from './kit/SoundSource';
import { soundSourceStrings } from '../i18n/soundSource';
import { Ear, ListChecks, Loader2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { studioAdditions } from '../i18n/studioAdditions';
import { apiUrl } from '../services/apiBase';
import { CHOICE, CONTROL, Field, LABEL, ditKind } from './AceStudioFields';
import { splitDit } from './AceDitSwitcher';
import { Select } from './kit/Select';
import { SliderField } from './kit/SliderField';

/**
 * ACE-Step Studio 4.0.1's source card, carried over: the song a task works on, with a listen and a file upload, the
 * tasks it can run (cover, cover without FSQ, repaint, add track, extract, complete), their settings and the tracks
 * the base-model tasks act on, the engine describing the source or handing its audio codes, and the timbre reference.
 */

const TASKS = ['text2music', 'cover', 'cover-nofsq', 'repaint', 'lego', 'extract', 'complete'] as const;
type AceTask = typeof TASKS[number];
const baseOnly = (task: string) => task === 'lego' || task === 'extract' || task === 'complete';
export const ACE_TRACKS = ['vocals', 'backing_vocals', 'drums', 'bass', 'guitar', 'keyboard', 'percussion', 'strings', 'synth', 'fx', 'brass', 'woodwinds'];

export type AceCreateOptions = {
  task_type?: AceTask;
  source_song_id?: string;
  reference_song_id?: string;
  audio_cover_strength?: number;
  cover_noise_strength?: number;
  repainting_start?: number;
  repainting_end?: number;
  track?: string;
  guidance_scale?: number;
  adapters?: { name: string; scale: number }[];
};
type AceTaskField = 'audio_cover_strength' | 'cover_noise_strength' | 'repainting_start' | 'repainting_end';
export type AceTaskDraft = { task: string; source: string; reference: string; tracks?: string[] } & Partial<Record<AceTaskField, string>>;
export const newAceTask: AceTaskDraft = { task: 'text2music', source: '', reference: '' };

const coverFields = ['audio_cover_strength', 'cover_noise_strength'] as const;
const repaintFields = ['repainting_start', 'repainting_end'] as const;

function taskFields(task: string): readonly AceTaskField[] {
  if (task === 'repaint' || task === 'lego') return repaintFields;
  if (task === 'cover' || task === 'cover-nofsq') return coverFields;
  return [];
}

export function restoreAceTask(settings: Record<string, unknown>): AceTaskDraft {
  const text = (value: unknown) => typeof value === 'string' ? value : '';
  const parameters = [...coverFields, ...repaintFields].flatMap(key =>
    typeof settings[key] === 'number' ? [[key, key === 'repainting_end' && settings[key] === -1 ? '' : String(settings[key])]] : []);
  const tracks = text(settings.track).split('|').map(track => track.trim().toLowerCase()).filter(track => ACE_TRACKS.includes(track));
  return {
    task: text(settings.task_type) || 'text2music',
    source: text(settings.source_song_id),
    reference: text(settings.reference_song_id),
    ...(tracks.length ? { tracks } : {}),
    ...Object.fromEntries(parameters),
  };
}

export function aceTaskOptions(draft: AceTaskDraft): AceCreateOptions | undefined {
  const task = TASKS.find(value => value === draft.task);
  if (!task || (task !== 'text2music' && !draft.source)) return undefined;
  const options: AceCreateOptions = {
    ...(task !== 'text2music' ? { task_type: task, source_song_id: draft.source } : {}),
    ...(draft.reference ? { reference_song_id: draft.reference } : {}),
  };
  for (const key of taskFields(task)) {
    const text = draft[key]?.trim();
    if (!text) continue;
    const value = Number(text);
    if (!Number.isFinite(value) || value < 0 || (!['repaint', 'lego'].includes(task) && value > 1)) return undefined;
    options[key] = value;
  }
  if (options.repainting_end !== undefined && options.repainting_end <= (options.repainting_start ?? 0)) return undefined;
  if (baseOnly(task)) {
    const tracks = draft.tracks ?? [];
    if (!tracks.length) return undefined;
    // complete names its tracks in capitals, as ACE-Step Studio sent them
    options.track = tracks.map(track => (task === 'complete' ? track.toUpperCase() : track)).join(' | ');
  }
  return options;
}

const local = {
  en: { invalid: 'Choose a source and use valid values for the selected task.', installBase: 'This task needs a base DiT. Download one in the DiT list above (Base or Base XL), then pick it here.' },
  ru: { invalid: 'Выберите источник и заполните допустимые значения для задачи.', installBase: 'Этой задаче нужен base DiT. Скачайте его в списке DiT выше (Base или Base XL), затем выберите здесь.' },
  zh: { invalid: '请选择源歌曲并填写有效的任务参数。', installBase: '此任务需要基础 DiT。请在上方的 DiT 列表中下载（Base 或 Base XL），然后在此选择。' },
  ja: { invalid: '元の曲と有効なタスク設定を指定してください。', installBase: 'このタスクには base DiT が必要です。上の DiT 一覧でダウンロードし（Base または Base XL）、ここで選んでください。' },
  ko: { invalid: '원본 곡을 선택하고 유효한 작업 값을 입력하세요.', installBase: '이 작업에는 base DiT가 필요합니다. 위 DiT 목록에서 내려받은 뒤(Base 또는 Base XL) 여기서 고르세요.' },
  pt: { invalid: 'Selecione uma origem e use valores válidos para a tarefa.', installBase: 'Esta tarefa precisa de um DiT base. Baixe um na lista de DiT acima (Base ou Base XL) e escolha-o aqui.' },
  hu: { invalid: 'Válassz forrást, és adj meg érvényes értékeket a feladathoz.', installBase: 'Ehhez a feladathoz Base DiT kell. Tölts le egyet a fenti DiT-listából (Base vagy Base XL), majd válaszd ki itt.' },
  de: { invalid: 'Wähle eine Quelle und gültige Werte für die gewählte Aufgabe.', installBase: 'Für diese Aufgabe brauchst du ein Base-DiT. Lade eines aus der DiT-Liste oben herunter (Base oder Base XL) und wähle es hier aus.' },
  sl: { invalid: 'Izberite vir in veljavne vrednosti za izbrano nalogo.', installBase: 'Za to nalogo potrebujete Base-DiT. Prenesite enega s seznama DiT zgoraj (Base ali Base XL) in ga izberite tukaj.' },
};

const ACTION = 'inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-[11px] font-semibold text-zinc-600 hover:border-pink-400 hover:text-pink-600 disabled:opacity-50 dark:border-white/10 dark:text-zinc-300';

type SavedVoiceReference = { id: string; name: string; songId: string };
const VOICE_REFERENCES_KEY = 'studio.aceStepVoiceReferences.v1';

function readVoiceReferences(): SavedVoiceReference[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(VOICE_REFERENCES_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((entry): entry is SavedVoiceReference =>
      entry && typeof entry.id === 'string' && typeof entry.name === 'string' && typeof entry.songId === 'string') : [];
  } catch { return []; }
}

export function AceTaskControls({ value, onChange, profileReady, dit, onPickDit, listening, onListen, card }: {
  value: AceTaskDraft;
  onChange: (value: AceTaskDraft) => void;
  profileReady: boolean;
  /** The DiT the song renders with. */
  dit?: string;
  onPickDit: (file: string) => void;
  listening: 'describe' | 'codes' | null;
  onListen: (what: 'describe' | 'codes') => void;
  card: (title: string, body: React.ReactNode, actions?: React.ReactNode) => React.ReactNode;
}) {
  const { t, language } = useI18n();
  const extra = studioAdditions[language];
  const tt = t as unknown as (key: string) => string;
  const own = local[language];
  const [baseDits, setBaseDits] = useState<string[] | null>(null);
  const [voiceReferences, setVoiceReferences] = useState(readVoiceReferences);
  const [voiceName, setVoiceName] = useState('');
  const [voiceId, setVoiceId] = useState<string>();
  const [voiceError, setVoiceError] = useState('');
  const saveVoiceReferences = (next: SavedVoiceReference[]) => {
    try {
      localStorage.setItem(VOICE_REFERENCES_KEY, JSON.stringify(next));
      setVoiceReferences(next);
      setVoiceError('');
      return true;
    } catch { setVoiceError(extra.saveError); return false; }
  };
  const matchingVoices = voiceReferences.filter(entry => entry.songId === value.reference);
  const selectedVoice = matchingVoices.find(entry => entry.id === voiceId) ?? matchingVoices[0];
  const saveVoice = () => {
    const name = voiceName.trim();
    if (!name || !value.reference) return;
    const existing = voiceReferences.find(entry => entry.name.toLowerCase() === name.toLowerCase());
    if (existing) { setVoiceError(extra.duplicate); return; }
    const id = globalThis.crypto?.randomUUID?.() ?? String(Date.now());
    if (saveVoiceReferences([...voiceReferences, { id, name, songId: value.reference }])) {
      setVoiceId(id);
      setVoiceName('');
    }
  };
  const task = value.task;
  const kind = ditKind(dit);
  const needsBase = baseOnly(task) && kind !== 'base';

  useEffect(() => {
    if (!needsBase) return;
    void fetch(apiUrl('/v1/ace/dits'))
      .then(response => response.json() as Promise<{ dits?: { file: string; installed: boolean }[] }>)
      .then(body => setBaseDits((body.dits ?? []).filter(entry => entry.installed && ditKind(entry.file) === 'base').map(entry => entry.file)))
      .catch(() => setBaseDits([]));
  }, [needsBase]);

  const recordingTitle = () => `${soundSourceStrings[language].recordingTitle} · ${new Date().toLocaleString(language, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`;
  const chooseSource = (id: string) => onChange({ ...value, source: id, task: id ? (task === 'text2music' ? 'cover' : task) : 'text2music' });

  const tracks = value.tracks ?? [];
  const setTracks = (track: string) => {
    const on = tracks.includes(track);
    const next = task === 'complete' ? (on ? tracks.filter(item => item !== track) : [...tracks, track]) : (on ? [] : [track]);
    onChange({ ...value, tracks: next });
  };
  const invalid = profileReady && (task === 'text2music' || value.source) && !aceTaskOptions(value);

  return <>{card(tt('aceSourceSection'), <div className="space-y-3">
    <SoundSource place="ace-source" label={tt('aceSource')} none={tt('aceChooseTrack')} value={value.source ? { songId: value.source, title: '', origin: 'library' } : null}
      onChange={pick => chooseSource(pick?.songId ?? '')} titleFor={recordingTitle} />
    {!value.source ? (
      <p className="text-[11px] leading-4 text-zinc-500">{tt('aceSourceEmpty')}</p>
    ) : (
      <>
        <div className="grid grid-cols-3 gap-1.5">
          {TASKS.filter(entry => entry !== 'text2music').map(entry => (
            <button key={entry} type="button" aria-pressed={task === entry} onClick={() => onChange({ ...value, task: entry })}
              className={CHOICE(task === entry)} title={tt(`aceTaskHint_${entry}`)}>{tt(`aceTask_${entry}`)}</button>
          ))}
        </div>
        <p className="text-[11px] leading-4 text-zinc-500">{tt(`aceTaskHint_${task}`)}</p>
        {needsBase && (
          <Notice role={null} text={baseDits?.length ? tt('aceBaseOnlyPick') : own.installBase}>
            {baseDits && baseDits.length > 0 && (
              <Select label={tt('aceChooseBase')} value="" onChange={file => file && onPickDit(file)} className="mt-2" inputClassName={CONTROL}
                options={[{ value: '', label: tt('aceChooseBase') }, ...baseDits.map(file => ({ value: file, label: `${tt(`aceVariant_${splitDit(file).variant}`)} · ${file.replace(/\.gguf$/, '')}` }))]} />
            )}
          </Notice>
        )}
        {(task === 'cover' || task === 'cover-nofsq') && (
          <div className="space-y-3">
            <SliderField label={tt('aceCoverStrength')} value={value.audio_cover_strength ?? ''} fallback={1} min={0} max={1} step={0.05} onChange={next => onChange({ ...value, audio_cover_strength: next })} />
            <SliderField label={tt('aceCoverNoise')} value={value.cover_noise_strength ?? ''} fallback={0} min={0} max={1} step={0.05} onChange={next => onChange({ ...value, cover_noise_strength: next })} />
            <p className="text-[11px] leading-4 text-zinc-500">{tt('aceCoverHint')}</p>
          </div>
        )}
        {(task === 'repaint' || task === 'lego') && (
          <>
            <div className="grid grid-cols-2 gap-2">
              <Field label={tt('aceRepaintStart')}><input value={value.repainting_start ?? ''} onChange={event => onChange({ ...value, repainting_start: event.target.value })} placeholder="0" inputMode="decimal" aria-label={tt('aceRepaintStart')} className={CONTROL} /></Field>
              <Field label={tt('aceRepaintEnd')}><input value={value.repainting_end ?? ''} onChange={event => onChange({ ...value, repainting_end: event.target.value })} placeholder={tt('aceToTheEnd')} inputMode="decimal" aria-label={tt('aceRepaintEnd')} className={CONTROL} /></Field>
            </div>
            <p className="text-[11px] leading-4 text-zinc-500">{tt('aceRepaintHint')}</p>
          </>
        )}
        {baseOnly(task) && (
          <div>
            <span className={LABEL}>{task === 'extract' ? tt('aceTrackExtract') : task === 'lego' ? tt('aceTrackAdd') : tt('aceTrackComplete')}</span>
            <div className="flex flex-wrap gap-1.5">
              {ACE_TRACKS.map(track => (
                <button key={track} type="button" aria-pressed={tracks.includes(track)} onClick={() => setTracks(track)}
                  className={`rounded-full border px-2.5 py-1 text-[11px] ${tracks.includes(track) ? 'border-pink-500 bg-pink-500/10 text-pink-600 dark:text-pink-300' : 'border-zinc-200 text-zinc-600 dark:border-white/10 dark:text-zinc-300'}`}>
                  {tt(`aceTrack_${track}`)}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="flex flex-wrap gap-1.5">
          <button type="button" onClick={() => onListen('describe')} disabled={listening !== null || !profileReady} className={ACTION}>
            {listening === 'describe' ? <Loader2 size={12} className="animate-spin" /> : <Ear size={12} />}{tt('aceDescribeSource')}
          </button>
          <button type="button" onClick={() => onListen('codes')} disabled={listening !== null || !profileReady} className={ACTION}>
            {listening === 'codes' ? <Loader2 size={12} className="animate-spin" /> : <ListChecks size={12} />}{tt('aceSourceCodes')}
          </button>
        </div>
      </>
    )}
    <div className="border-t border-zinc-100 pt-3 dark:border-white/5">
      <div className="space-y-2">
        <span className={LABEL}>{extra.saved}</span>
        <p className="text-[11px] leading-4 text-zinc-500">{extra.voiceHint}</p>
        {voiceReferences.length > 0 && <div className="flex items-end gap-2">
          <Select<string> label={extra.saved} value={selectedVoice?.id ?? ''} onChange={id => {
            const picked = voiceReferences.find(entry => entry.id === id);
            setVoiceId(picked?.id);
            onChange({ ...value, reference: picked?.songId ?? '' });
          }} options={[{ value: '', label: extra.none }, ...voiceReferences.map(entry => ({ value: entry.id, label: entry.name }))]} />
          {selectedVoice && <button type="button" className={ACTION} onClick={() => saveVoiceReferences(voiceReferences.filter(entry => entry.id !== selectedVoice.id))}>{t('remove')}</button>}
        </div>}
        <SoundSource place="ace-reference" label={tt('aceReference')} hint={tt('aceReferenceHint')} none={tt('aceNoReference')}
          value={value.reference ? { songId: value.reference, title: '', origin: 'library' } : null}
          onChange={pick => { onChange({ ...value, reference: pick?.songId ?? '' }); setVoiceName(pick?.title ?? ''); setVoiceError(''); }} titleFor={recordingTitle} />
        {value.reference && <div className="flex items-end gap-2">
          <Field label={extra.referenceName}><input className={CONTROL} maxLength={80} value={voiceName} onChange={event => setVoiceName(event.target.value)} placeholder={extra.referenceName} /></Field>
          <button type="button" className={ACTION} onClick={saveVoice} disabled={!voiceName.trim()}>{t('save')}</button>
        </div>}
        {voiceError && <FieldError>{voiceError}</FieldError>}
      </div>
    </div>
    <div role="status">{baseOnly(task) && value.source && tracks.length === 0 && <Notice variant="plain" role={null} text={tt('aceTrackRequired')} />}</div>
    {invalid && !(baseOnly(task) && tracks.length === 0) && <FieldError>{own.invalid}</FieldError>}
  </div>)}</>;
}
