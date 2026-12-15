import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ResourceMonitor } from './ResourceMonitor';
import { formatSize } from '../services/fileSize';

const resources = vi.hoisted(() => vi.fn());
const locale = vi.hoisted(() => ({ language: 'en' as 'en' | 'de' }));
vi.mock('../services/studioQueries', () => ({ useSystemResources: resources }));
vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key, language: locale.language }) }));

const integrated = { name: 'AMD Radeon 610M (0000:05:00.0)', vram_used_mb: 15, vram_total_mb: 512 };
const discrete = { name: 'Radeon RX 7800 XT (0000:03:00.0)', vram_used_mb: 4575, vram_total_mb: 16368 };

function readout(gpus: typeof integrated[] | undefined, name?: string, open = true) {
  resources.mockReturnValue({
    data: {
      monitor_gpu_name: name,
      resources: { gpus, ram_total_mb: 32768, ram_used_mb: 4096, cpu_percent: 10, studio_process_mb: 128 },
    },
  });
  return renderToStaticMarkup(<ResourceMonitor isOpen={open} />);
}

describe('resource monitor GPU selection', () => {
  it.each(['en', 'de'] as const)('renders %s without a snapshot or GPU statistics', language => {
    locale.language = language;
    try {
      resources.mockReturnValue({ data: undefined });
      expect(renderToStaticMarkup(<ResourceMonitor />)).toBe('');
      const partial = readout(undefined, 'RX 7800 XT');
      expect(partial).toContain('RAM');
      expect(partial).toContain('CPU');
      expect(partial).not.toContain('VRAM');
    } finally {
      locale.language = 'en';
    }
  });

  it('matches the Vulkan renderer to the DRM counter, not the first adapter', () => {
    const name = 'AMD Radeon RX 7800 XT (RADV NAVI32)';
    const panel = readout([integrated, discrete], name);
    expect(panel).toContain('RX 7800 XT');
    expect(panel).toContain(formatSize(4575 * 1024 ** 2, 'en'));
    expect(panel).not.toContain('610M');
    expect(readout([integrated, discrete], name, false)).toContain('RX 7800 XT');
  });

  it('respects a chosen smaller card and falls back to all counters on ambiguity', () => {
    const panel = readout([discrete, integrated], 'AMD Radeon 610M');
    expect(panel).toContain('610M');
    expect(panel).not.toContain('7800 XT');
    const other = { ...discrete, name: 'AMD Radeon RX 7800 XT (0000:04:00.0)' };
    const both = readout([discrete, other], 'AMD Radeon RX 7800 XT (RADV NAVI32)');
    expect(both).toContain('0000:03:00.0');
    expect(both).toContain('0000:04:00.0');
    expect(readout([integrated, discrete], 'unknown')).toContain('RX 7800 XT');
  });

  it('handles single-card and CPU-only snapshots without a selection hint', () => {
    expect(readout([discrete])).toContain('RX 7800 XT');
    expect(readout([])).not.toContain('VRAM');
    expect(readout([], undefined, false)).not.toContain('VRAM');
  });

  it('does not invent a VRAM counter when it is unavailable', () => {
    const unreadable = { ...discrete, vram_used_mb: 0, vram_total_mb: 0 };
    for (const open of [true, false]) {
      const card = readout([unreadable], 'Radeon RX 7800 XT', open);
      expect(card).toContain('RX 7800 XT');
      expect(card).not.toContain('VRAM');
      expect(readout(undefined, 'RX 7800 XT', open)).not.toContain('VRAM');
    }
  });

  it('does not attribute the only available counter to a different selected card', () => {
    const panel = readout([integrated], 'AMD Radeon RX 7800 XT (RADV NAVI32)');
    expect(panel).not.toContain('RX 7800 XT');
    expect(panel).toContain('AMD Radeon 610M (0000:05:00.0)');
    expect(panel).toContain(formatSize(512 * 1024 ** 2, 'en'));
    expect(panel).toContain('>Resources<');
  });

  it('keeps the renderer attribution independent of counter order and does not guess between identical names', () => {
    const other = { ...discrete, name: 'Radeon RX 7800 XT (0000:04:00.0)', vram_used_mb: 1800 };
    const selection = 'AMD Radeon RX 7800 XT (RADV NAVI32)';
    for (const cards of [[integrated, discrete], [discrete, integrated]]) {
      const panel = readout(cards, selection);
      expect(panel).toContain('0000:03:00.0');
      expect(panel).not.toContain('610M');
    }
    for (const cards of [[other, discrete], [discrete, other]]) {
      const panel = readout(cards, selection);
      expect(panel).toContain('>Resources<');
      expect(panel).toContain('0000:03:00.0');
      expect(panel).toContain('0000:04:00.0');
    }
    const absent = readout([], selection);
    expect(absent).not.toContain('VRAM');
    expect(absent).not.toContain('RX 7800 XT');
  });
});
