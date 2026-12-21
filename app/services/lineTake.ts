export type TakeAudio = { sampleRate: number; channels: Float32Array[] };

function frameCount(audio: TakeAudio): number {
  if (!audio || !Number.isSafeInteger(audio.sampleRate) || audio.sampleRate <= 0
    || !Array.isArray(audio.channels) || ![1, 2].includes(audio.channels.length)) {
    throw new RangeError('Expected mono or stereo audio with a positive integer sample rate');
  }
  const frames = audio.channels[0]?.length;
  for (const channel of audio.channels) {
    if (!(channel instanceof Float32Array) || !frames || channel.length !== frames) {
      throw new RangeError('Expected nonempty Float32 channels of equal length');
    }
  }
  return frames;
}

function checkSamples(audio: TakeAudio): void {
  for (const channel of audio.channels) {
    for (let i = 0; i < channel.length; i++) {
      if (!Number.isFinite(channel[i])) throw new RangeError('Non-finite audio sample');
    }
  }
}

export function spliceTake(
  original: TakeAudio, take: TakeAudio, start: number, end: number, takeStart: number, fade: number,
): TakeAudio {
  const originalFrames = frameCount(original);
  const takeFrames = frameCount(take);
  const { sampleRate } = original;
  if (take.sampleRate !== sampleRate) throw new RangeError('Sample rates must match');
  if (![start, end, takeStart, fade].every(time => Number.isFinite(time) && time >= 0)) {
    throw new RangeError('Expected finite nonnegative times');
  }
  const first = Math.round(start * sampleRate);
  const last = Math.round(end * sampleRate);
  const offset = Math.round(takeStart * sampleRate);
  const length = last - first;
  const fadeFrames = Math.round(fade * sampleRate);
  if (last > originalFrames || length <= 0 || offset + length > takeFrames) {
    throw new RangeError('Selection must fit both recordings');
  }
  if (fadeFrames * 2 > length || (fade > 0 && fadeFrames < 2)) {
    throw new RangeError('Fades must be disabled or span two frames to half the selection');
  }
  checkSamples(original);
  checkSamples(take);

  const downmix = original.channels.length === 1 && take.channels.length === 2;
  const channels = original.channels.map((source, index) => {
    const output = source.slice();
    const input = take.channels[take.channels.length === 1 ? 0 : index];
    for (let i = 0; i < length; i++) {
      const distance = Math.min(i, length - 1 - i);
      if (fadeFrames && distance === 0) continue;
      const at = offset + i;
      const sample = downmix ? (input[at] + take.channels[1][at]) / 2 : input[at];
      if (distance < fadeFrames - 1) {
        const weight = (1 - Math.cos(Math.PI * distance / (fadeFrames - 1))) / 2;
        output[first + i] = source[first + i] * (1 - weight) + sample * weight;
      } else {
        output[first + i] = sample;
      }
    }
    return output;
  });
  return { sampleRate, channels };
}

export function encodeTakeWav(audio: TakeAudio): ArrayBuffer {
  const frames = frameCount(audio);
  const { channels, sampleRate } = audio;
  const blockAlign = channels.length * 3;
  const byteRate = sampleRate * blockAlign;
  const dataSize = frames * blockAlign;
  // RIFF counts the word-alignment pad, but the data chunk does not.
  const riffSize = 36 + dataSize + dataSize % 2;
  if (byteRate > 0xffffffff || riffSize > 0xffffffff) throw new RangeError('WAV size overflow');
  checkSamples(audio);

  const buffer = new ArrayBuffer(riffSize + 8);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const tag = (offset: number, name: string) => {
    for (let i = 0; i < name.length; i++) bytes[offset + i] = name.charCodeAt(i);
  };
  tag(0, 'RIFF');
  view.setUint32(4, riffSize, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels.length, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 24, true);
  tag(36, 'data');
  view.setUint32(40, dataSize, true);

  let cursor = 44;
  for (let i = 0; i < frames; i++) {
    for (const channel of channels) {
      const value = Math.max(-0x800000, Math.min(0x7fffff, Math.round(channel[i] * 0x800000)));
      bytes[cursor++] = value;
      bytes[cursor++] = value >> 8;
      bytes[cursor++] = value >> 16;
    }
  }
  return buffer;
}
