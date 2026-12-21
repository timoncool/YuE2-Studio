import { apiUrl } from './apiBase';

interface FlashPreviewOptions {
  isBusy: () => boolean;
  volume: () => number;
  onChange: (id: string | null, audio: HTMLAudioElement | null) => void;
}

const RETRY_DELAYS = [200, 400, 800];

export function createFlashPreview({ isBusy, volume, onChange }: FlashPreviewOptions) {
  let disposed = false;
  let sequence = 0;
  let token: number | null = null;
  const finishedWhilePending = new Set<string>();
  let current: HTMLAudioElement | null = null;
  let job: string | null = null;
  let audible = false;
  let release: (() => void) | null = null;

  function arm() {
    if (disposed || token !== null || isBusy()) return null;
    token = ++sequence;
    return token;
  }

  function stop(expected?: number) {
    if (token === null || (expected !== undefined && expected !== token)) return;
    const shown = audible;
    token = null;
    finishedWhilePending.clear();
    job = null;
    current = null;
    audible = false;
    release?.();
    release = null;
    if (shown) onChange(null, null);
  }

  function updateVolume() {
    if (current) current.volume = Math.min(1, Math.max(0, volume()));
  }

  function start(expected: number, jobId: string) {
    if (token === null || expected !== token || current) return;
    if (finishedWhilePending.has(jobId) || isBusy()) return stop(expected);
    finishedWhilePending.clear();
    const url = apiUrl('/v1/music/jobs/' + encodeURIComponent(jobId) + '/preview');
    const audio = new Audio();
    current = audio;
    job = jobId;
    updateVolume();
    let attempts = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let requested = false;

    const end = () => stop(expected);
    function playing() {
      if (current !== audio || !requested || audible) return;
      audible = true;
      onChange(jobId, audio);
    }

    function canPlay() {
      if (current !== audio || requested || retry !== undefined) return;
      if (isBusy()) return end();
      // canplay fires again after buffering, including while the user has paused.
      requested = true;
      try {
        void audio.play().then(playing, end);
      } catch {
        end();
      }
    }

    function error() {
      if (current !== audio || retry !== undefined) return;
      // Media errors don't expose the preview endpoint's HTTP status.
      if (requested || attempts >= RETRY_DELAYS.length || isBusy()) return end();
      audio.removeAttribute('src');
      audio.load();
      retry = setTimeout(() => {
        retry = undefined;
        if (current !== audio) return;
        if (isBusy()) return end();
        audio.src = url;
      }, RETRY_DELAYS[attempts++]);
    }

    audio.addEventListener('canplay', canPlay);
    audio.addEventListener('playing', playing);
    audio.addEventListener('ended', end);
    audio.addEventListener('error', error);
    release = () => {
      clearTimeout(retry);
      audio.removeEventListener('canplay', canPlay);
      audio.removeEventListener('playing', playing);
      audio.removeEventListener('ended', end);
      audio.removeEventListener('error', error);
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    };
    audio.preload = 'auto';
    audio.src = url;
  }

  /** Pass the submission's token when it ends before the first running notification. */
  function finish(jobId: string, failed: boolean, expected?: number) {
    if (token === null || (expected !== undefined && expected !== token)) return;
    if (job === null) {
      if (expected === token) return stop(expected);
      // Without a token the notification may belong to another submission.
      finishedWhilePending.add(jobId);
      return;
    }
    if (job === jobId && (failed || !audible)) stop();
  }

  function dispose() {
    disposed = true;
    stop();
  }

  return { arm, start, stop, finish, updateVolume, dispose };
}
