import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { webAudioOutputStrings } from '../../i18n/webAudioOutput';

const commands: Record<string, (args: Record<string, unknown>) => unknown> = {};
vi.mock('../../services/mcpBridge', () => ({
  useBridgeCommand: (name: string, handler: typeof commands[string]) => { commands[name] = handler; },
}));
vi.mock('../../context/I18nContext', () => ({
  useI18n: () => ({ language: 'en', t: (key: string) => key }),
}));
vi.mock('./VisualizerAudioControls', () => ({ useServeVisualizerAudio: vi.fn() }));
vi.mock('./VisualizerPanel', () => ({}));
vi.mock('./VisualizerView', () => ({}));
vi.mock('./WinampMode', () => ({ restoreWindowAfterReload: async () => {} }));
vi.mock('./DjMode', () => ({}));
vi.mock('./ImmersiveVisualizer', () => ({}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const labels = webAudioOutputStrings.en;
const key = 'studio:web-audio-output';
let root: Root;
let host: HTMLDivElement;
const reload = vi.fn();

beforeEach(() => {
  vi.resetModules();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  reload.mockClear();
  vi.spyOn(window.location, 'reload').mockImplementation(reload);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function mount(gtk: boolean, choice: 'auto' | 'on' | 'off' = 'auto') {
  if (gtk) vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Linux AppleWebKit/605.1.15');
  if (choice !== 'auto') localStorage.setItem(key, choice);
  const graph = await import('../../services/audioGraph');
  graph.setEqualizer({ enabled: true, mono: true, balance: 0.5, preamp: 3, preset: 'Rock' });
  const { setEqualizerPanelOpen } = await import('../../services/playerPanels');
  setEqualizerPanelOpen(true);
  const { PlayerExtras } = await import('./PlayerExtras');
  const props = { queue: [], library: [], playlists: [] } as unknown as React.ComponentProps<typeof PlayerExtras>;
  act(() => root.render(<PlayerExtras {...props} />));
  return graph;
}

function click(label: string) {
  const button = Array.from(host.querySelectorAll('button')).find(item => item.textContent === label);
  expect(button, label).toBeDefined();
  act(() => button!.click());
}

it('moves immediately from the visible edge of a displaced panel at 150% scale', async () => {
  const previousZoom = document.documentElement.style.zoom;
  document.documentElement.style.zoom = '1.5';
  try {
    localStorage.setItem('fl:equalizer:pos', JSON.stringify({ x: 2000, y: 2000 }));
    await mount(true);
    const header = host.querySelector('button[title=close]')!.parentElement!;
    const frame = header.parentElement!.parentElement!;
    expect(frame.style.transform).toContain('var(--vw)');
    expect(frame.style.transform).toContain('var(--vh)');
    vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue(new DOMRect(300, 150, 570, 600));
    header.setPointerCapture = vi.fn();
    act(() => {
      header.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, clientX: 330, clientY: 165 }));
    });
    act(() => {
      header.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 324, clientY: 162 }));
    });
    expect(frame.style.left).toBe('196px');
    expect(frame.style.top).toBe('98px');
  } finally {
    document.documentElement.style.zoom = previousZoom;
  }
});

it('names the preamp and bands and shows signed half-decibels without padding whole gains', async () => {
  const graph = await mount(false);
  const gains = [0.5, -0.5, 11.5, -11.5, 12, -12, 3, -3, 0, -0];
  act(() => { graph.setEqualizer({ preamp: 11.5, gains }); });
  const names = ['eqPreampHint', ...graph.EQ_BANDS.map(hz => `${hz} Hz`)];
  const shown = ['+11.5', '+0.5', '-0.5', '+11.5', '-11.5', '+12', '-12', '+3', '-3', '0', '0'];
  names.forEach((name, index) => {
    const field = host.querySelector<HTMLInputElement>(`input[role=spinbutton][aria-label="${name}"]`);
    const range = host.querySelector<HTMLInputElement>(`input[type=range][aria-label="${name}"]`);
    expect(field?.value).toBe(shown[index]);
    expect(range?.getAttribute('aria-valuetext')).toBe(`${shown[index]} dB`);
    expect(range?.step).toBe('0.5');
  });
});

it('raises 60 Hz by half a decibel on ArrowUp and resets it on double click', async () => {
  const graph = await mount(false);
  act(() => { graph.setEqualizer({ gains: graph.EQ_BANDS.map(() => 0) }); });
  const field = host.querySelector<HTMLInputElement>('input[role=spinbutton][aria-label="60 Hz"]')!;
  const range = host.querySelector<HTMLInputElement>('input[type=range][aria-label="60 Hz"]')!;
  expect(range.classList.contains('[direction:rtl]')).toBe(true);
  expect(range.classList.contains('[writing-mode:vertical-lr]')).toBe(true);
  act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); });
  expect(graph.equalizer().gains[0]).toBe(0.5);
  expect(field.value).toBe('+0.5');
  expect(range.value).toBe('0.5');
  act(() => { range.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  expect(graph.equalizer().gains[0]).toBe(0);
  expect(field.value).toBe('0');
  expect(range.getAttribute('aria-valuetext')).toBe('0 dB');
});

it('keeps normal controls active and shows a bridge change pending in the open panel', async () => {
  await mount(false);
  expect(host.querySelector('[role=status]')).toBeNull();
  expect(host.textContent).toContain('eqOn');
  expect(host.textContent).toContain('MONO');
  expect(host.querySelector('input[type=range]:disabled')).toBeNull();
  act(() => {
    expect(commands.equalizer_set({ web_audio_output: 'off' })).toMatchObject({
      heard: true, web_audio_output: { choice: 'off', heard: true, webkitgtk: false, reload_pending: true },
    });
  });
  expect(host.textContent).toContain(labels.pendingDirect);
  expect(host.textContent).toContain(labels.reload);
  click('cancel');
  expect(localStorage.getItem(key)).toBeNull();
  expect(reload).not.toHaveBeenCalled();
});

it('bypasses controls without overwriting saved EQ and cancels after reopening', async () => {
  const graph = await mount(true);
  const saved = graph.equalizer();
  expect(host.textContent).toContain(labels.direct);
  expect(host.textContent).toContain(labels.warning);
  expect(host.textContent).toContain('eqOff');
  expect(host.textContent).toContain('STEREO');
  expect(host.querySelectorAll('input[type=range]:disabled')).toHaveLength(12);
  expect(host.querySelectorAll('input[role=spinbutton]:disabled')).toHaveLength(11);
  expect(host.querySelector<HTMLInputElement>('[title=eqBalance]')!.value).toBe('0');
  for (const title of ['eqReset', 'eqImport', 'eqSavePreset', 'eqMonoHint']) {
    expect(host.querySelector(`button[title="${title}"]:disabled`)).not.toBeNull();
  }
  expect(host.querySelector('input[role=combobox]:disabled')).not.toBeNull();
  click(labels.enable);
  expect(host.textContent).toContain(labels.pendingWeb);
  expect(commands.equalizer_get({})).toMatchObject({
    heard: false, web_audio_output: { choice: 'on', heard: false, webkitgtk: true, reload_pending: true },
  });
  act(() => host.querySelector<HTMLButtonElement>('button[title=close]')!.click());
  expect(host.textContent).toBe('');
  act(() => { commands.equalizer_set({ panel_open: true }); });
  click('cancel');
  expect(localStorage.getItem(key)).toBeNull();
  expect(graph.equalizer()).toEqual(saved);
  expect(reload).not.toHaveBeenCalled();
});

it('restores forced Web Audio after auto, and only reloads on request', async () => {
  await mount(true, 'on');
  click(labels.auto);
  expect(localStorage.getItem(key)).toBeNull();
  expect(host.textContent).toContain(labels.pendingDirect);
  expect(host.textContent).toContain('eqOn');
  act(() => { commands.equalizer_set({ panel_open: false }); });
  act(() => { commands.equalizer_set({ panel_open: true }); });
  click('cancel');
  expect(localStorage.getItem(key)).toBe('on');
  act(() => { commands.equalizer_set({ web_audio_output: 'auto' }); });
  expect(host.textContent).toContain(labels.pendingDirect);
  expect(reload).not.toHaveBeenCalled();
  click(labels.reload);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('does not blame WebKitGTK for explicit off elsewhere and restores off on cancel', async () => {
  await mount(false, 'off');
  expect(host.textContent).not.toContain('WebKitGTK');
  click(labels.enable);
  expect(host.textContent).toContain(labels.pendingWeb);
  click('cancel');
  expect(localStorage.getItem(key)).toBe('off');
});

it('rejects invalid bridge choices and failed writes before applying EQ or panel changes', async () => {
  const graph = await mount(true);
  const change = (value: unknown) => commands.equalizer_set({ web_audio_output: value, enabled: false, panel_open: false });
  for (const value of [['on'], null, undefined, true, 1, {}, 'ON', ' auto']) {
    expect(() => change(value)).toThrow(/web_audio_output/);
  }
  vi.stubGlobal('localStorage', {
    getItem: localStorage.getItem.bind(localStorage),
    setItem: () => { throw new Error('quota'); },
  });
  expect(() => change('on')).toThrow('quota');
  click(labels.enable);
  expect(host.querySelector('[role=alert]')?.textContent).toBe(labels.failed);
  expect(host.textContent).not.toContain(labels.reload);
  expect(graph.equalizer().enabled).toBe(true);
  expect(localStorage.getItem(key)).toBeNull();
  expect(reload).not.toHaveBeenCalled();
});
