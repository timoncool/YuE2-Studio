import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from '../services/studioQueries';
import { toolsPageStrings } from '../i18n/toolsPage';
import { MidiTool } from './midi/MidiTool';
import { StudioToolsPanel } from './StudioToolsPanel';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key, language: 'en' }),
}));
vi.mock('./kit/SoundSource', () => ({ SoundSource: () => null }));
vi.mock('./midi/MidiPlayer', () => ({ MidiPlayer: () => null }));

let host: HTMLDivElement;
let root: Root;
const mib = 1024 * 1024;
const wait = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
const alerts = () => [...host.querySelectorAll('[role="alert"]')].map(note => note.textContent ?? '');
const cards = () => [...host.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] [role="radio"]')];

const midiStatus = {
  tool_installed: true,
  runtime_build: 'CPU',
  default_size: 'small',
  sizes: [{ id: 'small', installed: true, missing_bytes: 0 }],
  download: null,
  run: null,
};
const separation = {
  engine: 'htdemucs',
  engines: { htdemucs: { ready: true }, roformer: { ready: true } },
  model: { id: 'htdemucs-6s', installed: true, label: 'HT-Demucs', bytes: mib },
  settings: { engine: 'htdemucs', runtime: 'auto', stems: ['vocals'] },
  stems: ['vocals'],
  ready: true,
  card: null,
  missing_bytes: 0,
};
const devices = { tools: { midi: { device: 'auto', build: 'CPU', error: null, auto: 'CPU', card: null }, stems: { device: 'auto', build: 'CPU', error: null, auto: 'CPU', card: null } } };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe('MIDI tool when the service refuses', () => {
  it('names the failure by its code, keeps the last state, and clears the note once the service answers', async () => {
    let refuse = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/v1/tools/devices') return Response.json(devices);
      if (url === '/v1/midi') return refuse ? Response.json({ error: 'busy' }, { status: 500 }) : Response.json(midiStatus);
      throw new Error(`Unexpected request: ${url}`);
    }));
    await act(async () => root.render(<MidiTool songId="" songTitle="" />));
    expect(cards()).toHaveLength(1);
    expect(alerts()).toEqual([]);

    refuse = true;
    await wait(1100);
    expect(alerts().some(text => text.includes('Could not read the state of the tool') && text.includes('The service replied with status 500.'))).toBe(true);
    expect(cards()).toHaveLength(1);

    refuse = false;
    await wait(1100);
    expect(alerts()).toEqual([]);
  });

  it('shows a lost connection while the tool has never been read', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/v1/tools/devices') return Response.json(devices);
      throw new TypeError('Failed to fetch');
    }));
    await act(async () => root.render(<MidiTool songId="" songTitle="" />));
    expect(alerts().some(text => text.includes('Could not read the state of the tool'))).toBe(true);
    expect(cards()).toHaveLength(0);
  });

  it('says so when the MIDI could not be deleted, and keeps it', async () => {
    const midi = { file: 'a.mid', size: 'small', instruments: [], notes: [] };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/v1/tools/devices') return Response.json(devices);
      if (url === '/v1/midi') return Response.json(midiStatus);
      if (url === '/v1/library/songs/s1/midi' && init?.method === 'DELETE') return Response.json({ error: 'disk is read-only' }, { status: 500 });
      if (url === '/v1/library/songs/s1/midi') return Response.json(midi);
      throw new Error(`Unexpected request: ${url}`);
    }));
    await act(async () => root.render(<MidiTool songId="s1" songTitle="Song" />));
    await wait(0);
    const labels = toolsPageStrings.en;
    const press = async (label: string) => {
      const button = [...document.querySelectorAll('button')].filter(entry => entry.textContent?.includes(label)).pop();
      expect(button, label).toBeDefined();
      await act(async () => button!.click());
    };
    await press(labels.midiDelete);
    await press(labels.midiDelete);
    await wait(0);
    expect(alerts().join('|')).toContain('Could not delete the MIDI');
    expect(alerts().join('|')).toContain('The service replied with status 500.');
    expect([...host.querySelectorAll('button')].map(entry => entry.textContent)).toContain(` ${labels.midiDelete}`);
  });
});

describe('Stems tool when the service refuses', () => {
  async function renderStems(status: () => Response) {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/v1/separation/status') return status();
      if (url === '/v1/library/songs') return Response.json([]);
      if (url === '/v1/tools/devices') return Response.json(devices);
      if (url === '/v1/openrouter/catalog') return Response.json({ models: [] });
      if (['/v1/midi', '/v1/openrouter/settings', '/v1/karaoke/status'].includes(url)) return Response.json({});
      throw new Error(`Unexpected request: ${url}`);
    }));
    const client = new QueryClient();
    await act(async () => root.render(<QueryClientProvider client={client}><StudioToolsPanel initialTool="stems" /></QueryClientProvider>));
    await wait(0);
  }

  it('keeps the cards it has, shows the failure by its code, and drops it when the service answers', async () => {
    let refuse = false;
    await renderStems(() => refuse ? Response.json({ error: 'engine lost' }, { status: 503 }) : Response.json(separation));
    expect(cards()).toHaveLength(2);
    expect(alerts()).toEqual([]);

    refuse = true;
    await wait(1100);
    expect(alerts().some(text => text.includes('Could not read the state of the tool') && text.includes('The service replied with status 503.'))).toBe(true);
    expect(cards()).toHaveLength(2);

    refuse = false;
    await wait(1100);
    expect(alerts()).toEqual([]);
  });

  it('shows the failure when the very first answer is a refusal', async () => {
    await renderStems(() => Response.json({ error: 'engine lost' }, { status: 500 }));
    expect(alerts().some(text => text.includes('Could not read the state of the tool'))).toBe(true);
  });
});
