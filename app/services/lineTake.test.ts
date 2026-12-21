import { describe, expect, it } from 'vitest';
import { encodeTakeWav, spliceTake, type TakeAudio } from './lineTake';

function audio(...channels: number[][]): TakeAudio {
  return { sampleRate: 10, channels: channels.map(samples => new Float32Array(samples)) };
}

describe('spliceTake', () => {
  it('blends both edges inside the selection and preserves the rest of each channel', () => {
    const original = audio(
      [-1, -0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.5],
      [0.5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1],
    );
    const take = audio(
      [-1, 1, 1, 1, 1, 2, -2, 1, 1, 1, 1, 0],
      [1, -1, -1, -1, -1, 0, 0.5, -1, -1, -1, -1, 1],
    );
    const before = original.channels.map(channel => channel.slice());
    const takeBefore = take.channels.map(channel => channel.slice());
    const result = spliceTake(original, take, 0.2, 1.2, 0.1, 0.4);
    expect(result.sampleRate).toBe(10);
    expect(result.channels.map(channel => [...channel])).toEqual([
      [-1, -0, 0, 0.25, 0.75, 1, 2, -2, 1, 0.75, 0.25, 0, 0.5],
      [0.5, 1, 1, 0.5, -0.5, -1, 0, 0.5, -1, -0.5, 0.5, 1, -1],
    ]);
    expect(original.channels).toEqual(before);
    expect(take.channels).toEqual(takeBefore);
  });

  it('rounds endpoints independently and copies mono to both channels without fades', () => {
    const result = spliceTake(audio([1, 2, 3], [4, 5, 6]), audio([7, 8, 9]), 0.14, 0.26, 0.06, 0);
    expect(result).toEqual(audio([1, 8, 9], [4, 8, 9]));
  });

  it('averages stereo into mono with two touching fades', () => {
    const result = spliceTake(audio([1, 2, 3, 4]), audio([0, 1, -1, 0], [1, 0, 0, 1]), 0, 0.4, 0, 0.2);
    expect(result).toEqual(audio([1, 0.5, -0.5, 4]));
  });

  it.each([
    [-0.01, 0.4, 0, 0], [0, 0.5, 0, 0], [0.2, 0.21, 0, 0], [0.3, 0.1, 0, 0],
    [0, 0.4, 0.1, 0], [0, 0.4, -0.01, 0], [NaN, 0.4, 0, 0], [0, Infinity, 0, 0],
    [0, 0.4, NaN, 0], [0, 0.4, 0, NaN], [0, 0.4, 0, -0.1], [0, 0.4, 0, 0.01],
    [0, 0.4, 0, 0.1], [0, 0.4, 0, 0.3],
  ])('rejects start=%s end=%s takeStart=%s fade=%s', (start, end, offset, fade) => {
    const track = audio([1, 2, 3, 4]);
    expect(() => spliceTake(track, track, start, end, offset, fade)).toThrow(RangeError);
  });

  it('rejects a short or differently sampled take', () => {
    const track = audio([1, 2]);
    expect(() => spliceTake(track, audio([1]), 0, 0.2, 0, 0)).toThrow(RangeError);
    expect(() => spliceTake(track, { ...track, sampleRate: 20 }, 0, 0.2, 0, 0)).toThrow(RangeError);
  });
});

it.each([
  audio(), audio([]), audio([1], [1, 2]), audio([1], [2], [3]), audio([1, NaN]), audio([Infinity]),
  { ...audio([1]), sampleRate: 0 }, { ...audio([1]), sampleRate: NaN }, { ...audio([1]), sampleRate: 1.5 },
])('rejects malformed audio at either stage: %o', invalid => {
  const valid = audio([1]);
  expect(() => spliceTake(invalid, valid, 0, 0.1, 0, 0)).toThrow(RangeError);
  expect(() => spliceTake(valid, invalid, 0, 0.1, 0, 0)).toThrow(RangeError);
  expect(() => encodeTakeWav(invalid)).toThrow(RangeError);
});

describe('encodeTakeWav', () => {
  it('writes interleaved little-endian PCM24, preserving PCM16 and quiet samples', () => {
    const track = audio([32767 / 32768, -1 / 8388608, 2], [-1 / 32768, 1 / 8388608, -2]);
    const buffer = encodeTakeWav({ ...track, sampleRate: 48000 });
    const view = new DataView(buffer);
    const tag = (offset: number) => String.fromCharCode(...new Uint8Array(buffer, offset, 4));
    expect(buffer.byteLength).toBe(62);
    expect([tag(0), tag(8), tag(12), tag(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
    expect([4, 16, 24, 28, 40].map(at => view.getUint32(at, true))).toEqual([54, 16, 48000, 288000, 18]);
    expect([20, 22, 32, 34].map(at => view.getUint16(at, true))).toEqual([1, 2, 6, 24]);
    expect([...new Uint8Array(buffer, 44)]).toEqual([
      0, 255, 127, 0, 255, 255,
      255, 255, 255, 1, 0, 0,
      255, 255, 127, 0, 0, 128,
    ]);
    expect(track.channels[0][2]).toBe(2);
  });

  it('pads odd mono data without counting the pad as a sample', () => {
    const buffer = encodeTakeWav(audio([-0.5]));
    const view = new DataView(buffer);
    expect(view.getUint32(4, true)).toBe(40);
    expect(view.getUint32(40, true)).toBe(3);
    expect([...new Uint8Array(buffer, 44)]).toEqual([0, 0, 192, 0]);
  });

  it('rejects byte rate overflow', () => {
    expect(() => encodeTakeWav({ ...audio([0]), sampleRate: 0x80000000 })).toThrow(RangeError);
  });
});
