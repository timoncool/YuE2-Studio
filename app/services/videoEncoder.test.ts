import { describe, expect, it, vi } from 'vitest';
import videoGeneratorSource from '../components/VideoGeneratorModal.tsx?raw';
import { createHardwareEncoder } from './videoEncoder';

describe('WASM video export', () => {
  it('keeps buffered JPEGs at the previous quality and improves the final H.264 encode', () => {
    expect(videoGeneratorSource).toContain("output.toDataURL('image/jpeg', 0.85)");
    expect(videoGeneratorSource).toContain("'-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18'");
  });
});

describe('createHardwareEncoder', () => {
  it.each([
    { label: 'default', options: {}, expectedBitrate: 12_441_600 },
    { label: 'explicit', options: { bitrate: 8_000_000 }, expectedBitrate: 8_000_000 },
  ])('probes for variable bitrate and quality latency with a $label bitrate', async ({ options, expectedBitrate }) => {
    const isConfigSupported = vi.fn(async () => ({ supported: true }));
    class TestEncoder {
      static isConfigSupported = isConfigSupported;

      configure() {}
      close() {}
    }

    vi.stubGlobal('VideoEncoder', TestEncoder);
    vi.stubGlobal('VideoFrame', class {});

    try {
      const encoder = await createHardwareEncoder({ width: 1920, height: 1080, fps: 30, ...options });
      encoder?.close();
      expect(encoder).not.toBeNull();
      expect(isConfigSupported).toHaveBeenCalledWith(expect.objectContaining({
        bitrate: expectedBitrate,
        bitrateMode: 'variable',
        latencyMode: 'quality',
      }));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('fails instead of waiting forever when the frame queue stops draining', async () => {
    vi.useFakeTimers();
    class StalledEncoder {
      static async isConfigSupported() {
        return { supported: true };
      }

      encodeQueueSize = 13;

      configure() {}
      close() {}
    }

    vi.stubGlobal('VideoEncoder', StalledEncoder);
    vi.stubGlobal('VideoFrame', class {});

    try {
      const encoder = await createHardwareEncoder({ width: 640, height: 480, fps: 30 });
      expect(encoder).not.toBeNull();

      const pendingEncode = encoder!.encode(document.createElement('canvas'), 0);
      const assertion = expect(pendingEncode).rejects.toThrow('stopped processing frames');
      await vi.advanceTimersByTimeAsync(15_000);
      await assertion;
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
  it('closes once and refuses to finish a canceled export', async () => {
    const close = vi.fn();
    class TestEncoder {
      static async isConfigSupported() {
        return { supported: true };
      }

      configure() {}
      close = close;
    }

    vi.stubGlobal('VideoEncoder', TestEncoder);
    vi.stubGlobal('VideoFrame', class {});
    try {
      const encoder = await createHardwareEncoder({ width: 640, height: 480, fps: 30 });
      expect(encoder).not.toBeNull();
      encoder!.close();
      encoder!.close();
      await expect(encoder!.finish()).rejects.toMatchObject({ name: 'AbortError' });
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
