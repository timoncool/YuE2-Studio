import { expect, it, vi } from 'vitest';

class AudioNodeFixture {
  gain = { value: 1, setTargetAtTime: vi.fn() };
  frequency = { value: 0 };
  Q = { value: 0 };

  connect(destination: AudioNodeFixture): AudioNodeFixture {
    return destination;
  }
}

it('does not take over direct player audio if the graph cannot connect to the speakers', async () => {
  vi.useFakeTimers();
  const speakers = new AudioNodeFixture();
  const outputError = new Error('Could not connect the audio output');
  const connect = vi.spyOn(AudioNodeFixture.prototype, 'connect').mockImplementation((destination) => {
    if (destination === speakers) throw outputError;
    return destination;
  });
  const context = Object.assign(new EventTarget(), {
    state: 'running',
    sampleRate: 48000,
    currentTime: 0,
    destination: speakers,
    createGain: () => new AudioNodeFixture(),
    createBiquadFilter: () => new AudioNodeFixture(),
    createChannelSplitter: () => new AudioNodeFixture(),
    createChannelMerger: () => new AudioNodeFixture(),
    createMediaElementSource: vi.fn(() => new AudioNodeFixture()),
  });
  vi.stubGlobal('AudioContext', class { constructor() { return context; } });
  const reportError = vi.spyOn(console, 'error').mockImplementation(() => {});

  try {
    const { audioGraph, ensureAudioGraph, registerPlayer } = await import('../services/audioGraph');
    registerPlayer(new Audio());

    ensureAudioGraph();

    expect(connect).toHaveBeenCalledWith(speakers);
    expect(reportError).toHaveBeenCalledWith(expect.any(String), outputError);
    expect(audioGraph()).toBeNull();
    expect(context.createMediaElementSource).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
