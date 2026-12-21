import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { onDjMode } from './djMode';
import { createFlashPreview } from './flashPreview';
import { onWinamp } from './winamp';

interface FlashAudioOptions {
  player: { readonly current: HTMLAudioElement | null };
  playing: boolean;
  volume: number;
  blocked: () => boolean;
}

interface ActivePreview {
  jobId: string;
  audio: HTMLAudioElement;
  paused: boolean;
}

export function useFlashAudio(options: FlashAudioOptions) {
  const latest = useRef(options);
  const mounted = useRef(false);
  const [active, setActive] = useState<ActivePreview | null>(null);
  const current = useRef<HTMLAudioElement | null>(null);
  const toggleSequence = useRef(0);
  const listening = useRef<HTMLAudioElement | null>(null);

  const [{ preview, isBusy, yieldToPlayer }] = useState(() => {
    function yieldToPlayer(event: Event) {
      if (event.target === current.current) return;
      if (event.target === listening.current || event.target instanceof HTMLMediaElement) preview.stop();
    }

    function isBusy(): boolean {
      if (!mounted.current) return true;
      const { player, playing, blocked } = latest.current;
      const main = player.current;
      // arm() can run after a ref assignment but before the next effect.
      if (listening.current !== main) {
        listening.current?.removeEventListener('play', yieldToPlayer, true);
        listening.current = main;
        main?.addEventListener('play', yieldToPlayer, true);
      }
      if (playing || blocked()) return true;
      const occupied = (media: HTMLMediaElement) =>
        media !== current.current && !media.paused && !media.ended;
      if (main && occupied(main)) return true;
      return Array.from(document.querySelectorAll<HTMLMediaElement>('audio, video')).some(occupied);
    }

    function playbackChanged(event: Event) {
      const audio = current.current;
      if (!audio || event.target !== audio) return;
      const paused = event.type === 'pause';
      setActive(value => value?.audio === audio ? { ...value, paused } : value);
    }

    const preview = createFlashPreview({
      isBusy,
      volume: () => latest.current.volume,
      onChange(jobId, audio) {
        current.current?.removeEventListener('play', playbackChanged);
        current.current?.removeEventListener('pause', playbackChanged);
        current.current = audio;
        if (!mounted.current) return;
        if (jobId === null || !audio) {
          setActive(null);
          return;
        }
        audio.addEventListener('play', playbackChanged);
        audio.addEventListener('pause', playbackChanged);
        setActive({ jobId, audio, paused: audio.paused });
      },
    });
    return { preview, isBusy, yieldToPlayer };
  });

  const syncPlayer = useCallback(() => {
    if (!mounted.current) return;
    if (isBusy()) preview.stop();
  }, [isBusy, preview]);

  useLayoutEffect(() => {
    mounted.current = true;
    const unsubscribeDj = onDjMode(syncPlayer);
    const unsubscribeWinamp = onWinamp(syncPlayer);
    document.addEventListener('play', yieldToPlayer, true);
    return () => {
      mounted.current = false;
      unsubscribeDj();
      unsubscribeWinamp();
      document.removeEventListener('play', yieldToPlayer, true);
      listening.current?.removeEventListener('play', yieldToPlayer, true);
      listening.current = null;
      preview.stop();
      // StrictMode replays setup synchronously with the same controller.
      queueMicrotask(() => {
        if (!mounted.current) preview.dispose();
      });
    };
  }, [preview, syncPlayer, yieldToPlayer]);

  useLayoutEffect(() => {
    latest.current = options;
    syncPlayer();
  });

  useEffect(() => {
    syncPlayer();
    // The owning component may initialize the detached player in a later effect.
    queueMicrotask(syncPlayer);
  });

  useLayoutEffect(() => preview.updateVolume(), [preview, options.volume]);

  const toggle = useCallback(() => {
    const audio = current.current;
    if (!audio) return;
    const attempt = ++toggleSequence.current;
    if (isBusy()) return preview.stop();
    if (!audio.paused) return audio.pause();
    const failed = () => {
      if (current.current === audio && toggleSequence.current === attempt) preview.stop();
    };
    try {
      void audio.play().catch(failed);
    } catch {
      failed();
    }
  }, [isBusy, preview]);

  return { preview, active, toggle };
}
