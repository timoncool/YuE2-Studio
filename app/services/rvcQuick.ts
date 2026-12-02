import { useEffect, useState, useSyncExternalStore } from 'react';
import { responseJson, voiceName, type Voice } from './rvcVoices';

export const RVC_VOICE_STORAGE = 'studio.rvc.voiceId';
export const RVC_BACKEND_STORAGE = 'studio.rvc.backend';
export const RVC_QUICK_EVENT = 'yue:rvc-quick';
const SELECTION_CHANGED = 'yue:rvc-selection';
const SELECTION_URL = '/v1/rvc/selection';

export type RvcBackend = 'auto' | 'vocal-fast-rs' | 'vocal-fast-metal' | 'audio.cpp' | 'burn-cuda';

export type QuickStage = 'queued' | 'separating' | 'converting' | 'completed' | 'cancelled' | 'failed' | 'interrupted';
export type QuickWaiting = 'song' | 'score' | 'training' | 'engine' | 'replace' | 'separation';
export type SampleModel = 'seed_vc' | 'soulx_singer_svc';

export interface QuickReference {
  song_id: string;
  start_seconds?: number;
  end_seconds?: number;
  separate: boolean;
  title?: string;
  model: SampleModel;
}

/** What the window asks the queue for: a take or a fragment preview, by a voice or by a sample. */
export interface QuickRequest {
  kind?: 'take' | 'preview';
  song_id: string;
  voice_id?: string;
  reference?: QuickReference;
  backend?: RvcBackend;
  semitone_shift?: number;
  retrieval_blend?: number;
  start_seconds?: number;
  end_seconds?: number;
  reseparate?: boolean;
}

export interface QuickTake { song_id: string; audio_url: string; effective_backend?: string | null }

export interface QuickJob {
  id: string;
  kind: 'take' | 'preview';
  song_id: string;
  label: string;
  status: QuickStage;
  waiting?: QuickWaiting;
  take: QuickTake | null;
  existing_take_id: string | null;
  preview?: { before_url: string; after_url: string };
  code: string | null;
  detail: string | null;
  request: QuickRequest;
}

const QUICK_URL = '/v1/rvc/quick';
const JSON_HEADERS = { 'Content-Type': 'application/json' };

export const quickActive = (job: Pick<QuickJob, 'status'>) =>
  job.status === 'queued' || job.status === 'separating' || job.status === 'converting';

export async function startQuick(request: QuickRequest, signal?: AbortSignal): Promise<QuickJob> {
  return responseJson<QuickJob>(await fetch(QUICK_URL, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(request), signal }));
}

export async function readQuick(id: string, signal?: AbortSignal): Promise<QuickJob> {
  return responseJson<QuickJob>(await fetch(`${QUICK_URL}/${encodeURIComponent(id)}`, { signal }));
}

export async function cancelQuick(id: string): Promise<QuickJob> {
  return responseJson<QuickJob>(await fetch(`${QUICK_URL}/${encodeURIComponent(id)}`, { method: 'DELETE' }));
}
export interface RvcSelection { voice_id: string; backend: RvcBackend; semitone_shift?: number; retrieval_blend?: number }

export function readRvcBackend(): RvcBackend {
  const value = localStorage.getItem(RVC_BACKEND_STORAGE);
  return value === 'audio.cpp' || value === 'vocal-fast-rs' || value === 'vocal-fast-metal' ? value : 'auto';
}

function readLastVoice() {
  return localStorage.getItem(RVC_VOICE_STORAGE) ?? '';
}

function listenSelection(onChange: () => void) {
  window.addEventListener(SELECTION_CHANGED, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(SELECTION_CHANGED, onChange);
    window.removeEventListener('storage', onChange);
  };
}

export function useLastRvcVoice() {
  return useSyncExternalStore(listenSelection, readLastVoice);
}

let lastUpdate = Promise.resolve();
export function chooseLastRvcVoice(voiceId: string, backend = readRvcBackend()) {
  localStorage.setItem(RVC_VOICE_STORAGE, voiceId);
  window.dispatchEvent(new Event(SELECTION_CHANGED));
  const body: RvcSelection = { voice_id: voiceId, backend };
  const save = globalThis.fetch;
  lastUpdate = lastUpdate.then(async () => {
    await responseJson(await save(SELECTION_URL, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }));
  }).catch(() => { /* The local action still carries the chosen voice and backend. */ });
}

/** The name of the remembered voice, once the installed list has answered. */
export function useRvcVoiceName(voiceId: string): string {
  const [name, setName] = useState('');
  useEffect(() => {
    setName('');
    if (!voiceId) return;
    const controller = new AbortController();
    void fetch('/v1/rvc/voices', { signal: controller.signal }).then(responseJson<Voice[]>).then(list => {
      const found = list.find(item => item.id === voiceId);
      if (!controller.signal.aborted && found) setName(voiceName(found));
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) console.error('[ERROR] the voice list was not read:', error);
    });
    return () => controller.abort();
  }, [voiceId]);
  return name;
}

export function clearLastRvcVoice(voiceId: string) {
  if (readLastVoice() !== voiceId) return;
  localStorage.removeItem(RVC_VOICE_STORAGE);
  window.dispatchEvent(new Event(SELECTION_CHANGED));
}

export async function restoreLastRvcVoice(signal: AbortSignal) {
  const before = readLastVoice();
  try {
    const selection = await responseJson<RvcSelection | null>(await fetch(SELECTION_URL, { signal }));
    if (signal.aborted || readLastVoice() !== before) return;
    if (selection?.voice_id) {
      localStorage.setItem(RVC_VOICE_STORAGE, selection.voice_id);
      localStorage.setItem(RVC_BACKEND_STORAGE, selection.backend);
      window.dispatchEvent(new Event(SELECTION_CHANGED));
    } else if (before) {
      chooseLastRvcVoice(before);
    }
  } catch { /* Keep the locally remembered voice if the server is unavailable. */ }
}
