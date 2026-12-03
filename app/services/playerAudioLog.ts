const ROUTE = '/v1/diagnostics/player-audio';
const MAX_PER_EVENT = 10;

const sent = new Map<string, number>();

/**
 * A line in the studio's log about what the player's audio path does: the
 * log is where a silent player is traced from, since the window's console is
 * gone once it closes.
 */
export function reportPlayerAudio(event: string, detail: Record<string, unknown>): void {
  const count = sent.get(event) ?? 0;
  if (count >= MAX_PER_EVENT) return;
  sent.set(event, count + 1);
  void fetch(ROUTE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event, detail }),
  }).catch((problem: unknown) => console.error('[ERROR] the studio did not get the player audio note:', event, problem));
}

export function describeContext(context: AudioContext, audio: HTMLMediaElement): Record<string, unknown> {
  return {
    state: context.state,
    sampleRate: context.sampleRate,
    currentTime: context.currentTime,
    baseLatency: context.baseLatency,
    outputLatency: context.outputLatency,
    sinkId: JSON.stringify((context as AudioContext & { sinkId?: unknown }).sinkId ?? null),
    paused: audio.paused,
    muted: audio.muted,
    volume: audio.volume,
    playbackRate: audio.playbackRate,
    elementTime: audio.currentTime,
    readyState: audio.readyState,
  };
}
