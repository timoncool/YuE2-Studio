import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MidiTool } from './midi/MidiTool';
import { StudioToolsPanel } from './StudioToolsPanel';
import { ToolModelPicker } from './ToolModelPicker';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key, language: 'en' }),
}));
vi.mock('./kit/SoundSource', () => ({ SoundSource: () => null }));

let host: HTMLDivElement;
let root: Root;

const models = [
  { id: 'first', name: 'First model' },
  { id: 'second', name: 'Second model' },
  { id: 'third', name: 'Third model' },
];

function renderPicker(props: Partial<React.ComponentProps<typeof ToolModelPicker<string>>> = {}) {
  act(() => root.render(<ToolModelPicker tool="stems" models={models} value="first" showDevice={false} {...props} />));
  return modelCards();
}

function modelCards() {
  return Array.from(host.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] [role="radio"]'));
}

function press(button: HTMLButtonElement, key: string) {
  act(() => { button.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('ToolModelPicker', () => {
  it('shows the download state and size only when supplied', () => {
    const bytes = 63 * 1024 * 1024;
    const [installed, sized, unsized, unknown, sizeOnly] = renderPicker({ models: [
      { id: 'installed', name: 'Installed', installed: true, bytes },
      { id: 'sized', name: 'Sized', installed: false, bytes },
      { id: 'unsized', name: 'Unsized', installed: false },
      { id: 'unknown', name: 'Unknown' },
      { id: 'sizeOnly', name: 'Size only', bytes },
    ] });
    expect(installed.lastElementChild?.textContent).toBe('Downloaded');
    expect(installed.querySelector('svg')).not.toBeNull();
    expect(sized.lastElementChild?.textContent).toBe('Needs a download · 63 MB');
    expect(unsized.lastElementChild?.textContent).toBe('Needs a download');
    expect(unknown.textContent).toBe('Unknown');
    expect(sizeOnly.lastElementChild?.textContent).toBe('63 MB');
  });

  it.each([['ArrowRight', 'ArrowLeft'], ['ArrowDown', 'ArrowUp']])('wraps selection and focus with %s and %s', (forward, backward) => {
    const onChange = vi.fn();
    const [first, , last] = renderPicker({ value: 'third', onChange });
    last.focus();
    press(last, forward);
    expect(onChange).toHaveBeenLastCalledWith('first');
    expect(document.activeElement).toBe(first);

    renderPicker({ value: 'first', onChange });
    press(first, backward);
    expect(onChange).toHaveBeenLastCalledWith('third');
    expect(document.activeElement).toBe(last);
  });

  it('moves selection and focus to the first or last card with Home or End', () => {
    const onChange = vi.fn();
    const [first, middle, last] = renderPicker({ value: 'second', onChange });
    middle.focus();
    press(middle, 'Home');
    expect(onChange).toHaveBeenLastCalledWith('first');
    expect(document.activeElement).toBe(first);

    renderPicker({ value: 'first', onChange });
    press(first, 'End');
    expect(onChange).toHaveBeenLastCalledWith('third');
    expect(document.activeElement).toBe(last);
  });

  it('puts only the selected card, or the first when none is selected, in the Tab order', () => {
    expect(renderPicker({ value: 'second' }).map(button => button.tabIndex)).toEqual([-1, 0, -1]);
    expect(renderPicker({ value: undefined }).map(button => button.tabIndex)).toEqual([0, -1, -1]);
  });

  it('does not change selection with arrows when there is only one model', () => {
    const onChange = vi.fn();
    const [only] = renderPicker({ models: [models[0]], onChange });
    only.focus();
    press(only, 'ArrowRight');
    press(only, 'ArrowLeft');
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(only);
  });

  it('retains focus and the Tab stop while disabled without accepting clicks or arrows', () => {
    const onChange = vi.fn();
    const [first] = renderPicker({ onChange });
    first.focus();
    const buttons = renderPicker({ disabled: true, onChange });
    for (const button of buttons) {
      expect(button.getAttribute('aria-disabled')).toBe('true');
      expect(button.hasAttribute('disabled')).toBe(false);
    }
    expect(first.tabIndex).toBe(0);
    press(first, 'ArrowRight');
    act(() => buttons[1].click());
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(first);
  });
});

describe('Model download status from the tool APIs', () => {
  const mib = 1024 * 1024;
  const midiStatus = {
    tool_installed: true,
    runtime_build: 'CPU',
    default_size: 'small',
    sizes: [
      { id: 'small', installed: false, missing_bytes: 63 * mib },
      { id: 'medium', installed: false, missing_bytes: 128 * mib },
      { id: 'vocal', installed: true, missing_bytes: 0 },
    ],
    download: null,
    run: null,
  };

  async function renderMidi(status: unknown) {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/v1/midi') return Response.json(status);
      if (url === '/v1/tools/devices') return Response.json({ tools: {} });
      throw new Error(`Unexpected request: ${url}`);
    }));
    await act(async () => root.render(<MidiTool songId="" songTitle="" />));
    return modelCards();
  }

  it('does not mark MIDI weights as downloaded when a completed partial file is not installed', async () => {
    const [small, , vocal] = await renderMidi({
      ...midiStatus,
      sizes: [{ ...midiStatus.sizes[0], missing_bytes: 0 }, ...midiStatus.sizes.slice(1)],
      download: { asset_id: 'muscriptor-small-model', downloaded_bytes: 63 * mib, total_bytes: 63 * mib, done: true },
    });
    expect(small.lastElementChild?.textContent).toBe('Needs a download');
    expect(vocal.lastElementChild?.textContent).toBe('Downloaded');
    expect(Array.from(host.querySelectorAll('button')).some(button => button.textContent === 'download')).toBe(true);
  });

  it('includes the missing MIDI runtime in the download state even for installed weights', async () => {
    const [small] = await renderMidi({
      ...midiStatus,
      tool_installed: false,
      sizes: [{ id: 'small', installed: true, missing_bytes: 363 * mib }],
    });
    expect(small.lastElementChild?.textContent).toBe('Needs a download · 363 MB');
    expect(host.textContent).toContain('Download MuScriptor (midisize_small) — 363 MB');
  });

  it('only hides MIDI download details for the model identified by active progress', async () => {
    const [small, medium, vocal] = await renderMidi({
      ...midiStatus,
      download: { asset_id: 'muscriptor-small-model', downloaded_bytes: mib, total_bytes: 63 * mib, done: false },
    });
    expect(small.lastElementChild?.textContent).toBe('midiHint_all');
    expect(medium.lastElementChild?.textContent).toBe('Needs a download · 128 MB');
    expect(vocal.lastElementChild?.textContent).toBe('Downloaded');

    act(() => medium.click());
    expect(medium.getAttribute('aria-checked')).toBe('true');
    expect(medium.lastElementChild?.textContent).toBe('Needs a download · 128 MB');
    expect(host.textContent).toContain('Downloading MuScriptor (midisize_small)');
    expect(host.textContent).not.toContain('Downloading MuScriptor (midisize_medium)');
  });

  it('keeps MIDI download details visible when progress does not identify the model', async () => {
    const [small, medium] = await renderMidi({
      ...midiStatus,
      download: { asset_id: 'set', downloaded_bytes: mib, total_bytes: 63 * mib, done: false },
    });
    expect(small.lastElementChild?.textContent).toBe('Needs a download · 63 MB');
    expect(medium.lastElementChild?.textContent).toBe('Needs a download · 128 MB');
  });

  it('does not advertise a download for the inactive separator based on readiness alone', async () => {
    let engine = 'roformer';
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/v1/separation/settings' && init?.method === 'PUT') {
        engine = JSON.parse(String(init.body)).engine;
        return Response.json({});
      }
      if (url === '/v1/separation/status') return Response.json({
        engine,
        engines: { roformer: { ready: true }, htdemucs: { ready: false } },
        model: { installed: true, label: engine, bytes: 63 * mib },
        settings: { engine, runtime: 'cuda', stems: [] },
        ready: engine === 'roformer',
        card: null,
        missing_bytes: 0,
      });
      if (url === '/v1/library/songs') return Response.json([]);
      if (url === '/v1/tools/devices') return Response.json({ tools: {} });
      if (['/v1/midi', '/v1/openrouter/catalog', '/v1/openrouter/settings', '/v1/karaoke/status'].includes(url)) {
        return Response.json({});
      }
      throw new Error(`Unexpected request: ${url}`);
    }));
    const client = new QueryClient();
    await act(async () => root.render(<QueryClientProvider client={client}><StudioToolsPanel initialTool="stems" /></QueryClientProvider>));
    const [htdemucs, roformer] = modelCards();
    expect(htdemucs.lastElementChild?.textContent).toContain('HT-Demucs');
    expect(roformer.lastElementChild?.textContent).toBe('Downloaded');

    await act(async () => htdemucs.click());
    expect(htdemucs.getAttribute('aria-checked')).toBe('true');
    expect(host.textContent).toContain('Unavailable on this computer');
    expect(htdemucs.lastElementChild?.textContent).toContain('HT-Demucs');
    expect(roformer.lastElementChild?.textContent).toBe('Downloaded');
  });
});
