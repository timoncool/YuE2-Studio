/**
 * Whether sound sent to an AudioContext's destination is heard on this
 * computer.
 *
 * On some Linux systems WebKitGTK renders every Web Audio output as silence:
 * the context runs, its PulseAudio/PipeWire stream runs, and every sample it
 * hands over is zero - a bare oscillator wired to the destination included -
 * while an analyser inside the graph still sees the sound and a plain media
 * element plays normally. Measured on WebKitGTK 2.52.6 (Ubuntu 24.04,
 * PipeWire), both with the system library and with the one the AppImage
 * carries. Nothing in the page can tell from the inside: the graph looks
 * healthy, only the speakers are quiet.
 *
 * Where the output is not heard, the studio plays its player straight from the
 * audio element, the visualisers read a mirrored copy of it (an analyser still
 * works), and the equalizer is left to the system. On WebKitGTK that is the
 * default; someone whose WebKitGTK does play Web Audio turns it back on, and
 * the choice is kept. It is read once per window: an element fed into a graph
 * can never be taken back out, so a change applies after the window reloads.
 */

export type WebAudioOutputChoice = 'auto' | 'on' | 'off';

const STORE = 'studio:web-audio-output';
const CHOICES: readonly WebAudioOutputChoice[] = ['auto', 'on', 'off'];

/** The GTK port can omit Safari; Chromium and DOM emulators also advertise AppleWebKit. */
export function isWebKitGtk(agent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): boolean {
  return /\bLinux\b/.test(agent) && /\bAppleWebKit\/\d+/.test(agent) &&
    !/\b(?:Chrome|Chromium|Android|Edg|HappyDOM|jsdom)\b/i.test(agent);
}

export function webAudioOutputChoice(): WebAudioOutputChoice {
  try {
    const saved = localStorage.getItem(STORE);
    return CHOICES.includes(saved as WebAudioOutputChoice) ? (saved as WebAudioOutputChoice) : 'auto';
  } catch {
    return 'auto';
  }
}

/** What a choice means on this engine: auto trusts Web Audio everywhere but WebKitGTK. */
export function webAudioOutputHeardFor(choice: WebAudioOutputChoice, agent?: string): boolean {
  if (choice === 'on') return true;
  if (choice === 'off') return false;
  return !isWebKitGtk(agent);
}

/** Decided when the window opened, and kept for its life. */
let lastNonpendingChoice = webAudioOutputChoice();
const heardThisSession = webAudioOutputHeardFor(lastNonpendingChoice);

export function webAudioOutputCancelChoice(): WebAudioOutputChoice {
  return lastNonpendingChoice;
}

/** Whether this window sends the player through Web Audio to the speakers. */
export function webAudioOutputHeard(): boolean {
  return heardThisSession;
}

const listeners = new Set<() => void>();

/** Saves the choice for the next time the window opens; `webAudioOutputPending` tells whether that changes anything. */
export function setWebAudioOutputChoice(choice: WebAudioOutputChoice): void {
  if (!CHOICES.includes(choice)) throw new Error(`web audio output is one of ${CHOICES.join(', ')}`);
  const saved = choice === 'auto' ? null : choice;
  if (saved === null) localStorage.removeItem(STORE);
  else localStorage.setItem(STORE, saved);
  if (localStorage.getItem(STORE) !== saved) throw new Error('Web Audio output choice was not saved.');
  if (webAudioOutputHeardFor(choice) === heardThisSession) lastNonpendingChoice = choice;
  listeners.forEach((listener) => listener());
}

/** The saved choice would play differently from this window: it takes effect when the window reloads. */
export function webAudioOutputPending(): boolean {
  return webAudioOutputHeardFor(webAudioOutputChoice()) !== heardThisSession;
}

export function onWebAudioOutput(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For reports and the agent: the choice, what this window does, and whether a reload is waiting. */
export function webAudioOutputReport() {
  return {
    choice: webAudioOutputChoice(),
    heard: heardThisSession,
    webkitgtk: isWebKitGtk(),
    reload_pending: webAudioOutputPending(),
  };
}
