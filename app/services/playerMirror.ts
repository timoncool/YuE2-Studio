/**
 * A silent copy of the player for the visualisers, where Web Audio output is
 * not heard (see webAudioOutput.ts).
 *
 * The player keeps playing straight from its own element, so it is heard; this
 * second element follows it - the same media, play and pause, position, speed
 * - and is the one fed into the Web Audio graph, whose output goes nowhere
 * audible. An analyser reads the copy exactly as it would read the player.
 * The copy never decides anything: every change comes from the player.
 */

/** How far the copy may drift from the player, in seconds, before it is put back. */
export const MIRROR_DRIFT_SECONDS = 0.12;

type Media = Pick<HTMLMediaElement,
  'currentSrc' | 'src' | 'paused' | 'currentTime' | 'playbackRate' | 'defaultPlaybackRate' | 'preservesPitch' | 'crossOrigin' | 'ended'
  | 'addEventListener' | 'removeEventListener'>;

export type MirrorElement = Pick<HTMLMediaElement,
  'src' | 'paused' | 'ended' | 'currentTime' | 'playbackRate' | 'defaultPlaybackRate' | 'preservesPitch' | 'crossOrigin' | 'preload' | 'volume'
  | 'play' | 'pause' | 'load' | 'removeAttribute'>;

export interface PlayerMirror {
  readonly element: MirrorElement;
  /** Brings the copy to the player now; called on every player event and on a timer. */
  sync: () => void;
  /** Stops following and empties the copy. */
  dispose: () => void;
}

const FOLLOWED = ['loadstart', 'emptied', 'durationchange', 'play', 'playing', 'pause', 'seeking', 'seeked', 'ratechange', 'timeupdate', 'ended'] as const;

export function mirrorPlayer(
  player: Media,
  element: MirrorElement,
  timers: { setInterval: typeof window.setInterval; clearInterval: typeof window.clearInterval } = window,
): PlayerMirror {
  element.crossOrigin = player.crossOrigin;
  element.preload = 'auto';
  element.volume = 1;
  let source = '';
  let retry = false;

  const playCopy = () => {
    const attempt = element.play();
    // the copy may be refused before a gesture: the next event or tick asks again
    if (attempt && typeof attempt.catch === 'function') {
      attempt.catch(() => {
        retry = true;
      });
    }
  };

  const sync = () => {
    const wanted = player.currentSrc || player.src || '';
    if (wanted !== source) {
      source = wanted;
      if (wanted) element.src = wanted;
      else {
        element.removeAttribute('src');
        element.load();
      }
    }
    if (!wanted) return;
    if (element.playbackRate !== player.playbackRate) element.playbackRate = player.playbackRate;
    if (element.defaultPlaybackRate !== player.defaultPlaybackRate) element.defaultPlaybackRate = player.defaultPlaybackRate;
    if (element.preservesPitch !== player.preservesPitch) element.preservesPitch = player.preservesPitch;
    const playing = !player.paused && !player.ended;
    // play() rewinds an ended element. Wait for the player to leave the end margin.
    if (element.ended && player.currentTime >= element.currentTime - MIRROR_DRIFT_SECONDS) return;
    const drift = Math.abs(element.currentTime - player.currentTime);
    // while playing the copy runs on its own clock and is put back past the margin; paused, it sits where the player does
    if (drift > MIRROR_DRIFT_SECONDS || (!playing && drift > 0.01)) {
      try {
        element.currentTime = player.currentTime;
      } catch {
        // not seekable yet: the next event puts it right
      }
    }
    if (playing && !element.ended && (element.paused || retry)) {
      retry = false;
      playCopy();
    } else if (!playing && !element.paused) {
      element.pause();
    }
  };

  FOLLOWED.forEach((kind) => player.addEventListener(kind, sync));
  // drift builds up between events, and a refused play is asked again
  const timer = timers.setInterval(sync, 500);
  sync();

  return {
    element,
    sync,
    dispose: () => {
      FOLLOWED.forEach((kind) => player.removeEventListener(kind, sync));
      timers.clearInterval(timer);
      element.pause();
      element.removeAttribute('src');
      element.load();
    },
  };
}
