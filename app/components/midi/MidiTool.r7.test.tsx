import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { I18nProvider } from '../../context/I18nContext';
import { en } from '../../i18n/en';
import { toolsPageStrings } from '../../i18n/toolsPage';
import { toolDevicesFixture } from '../toolDevicesFixture';
import { MidiTool } from './MidiTool';

it.each([false, true])('cannot delete stale MIDI after switching tracks (confirmation open: %s)', async confirmWasOpen => {
  const page = toolsPageStrings.en;
  const midiUrl = (songId: string) => `/v1/library/songs/${songId}/midi`;
  const deleteMidi = vi.fn<(url: string) => Response>(() => new Response(null, { status: 204 }));
  let finishTrackB!: (response: Response) => void;
  const trackBResponse = new Promise<Response>(resolve => { finishTrackB = resolve; });
  let trackBReads = 0;

  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') return deleteMidi(url);
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/midi') {
      return Response.json({ runtime_build: 'cpu', tool_installed: true, sizes: [], default_size: 'medium', download: null, run: null });
    }
    if (url === midiUrl('track-a')) {
      return Response.json({ file: 'a.mid', size: 'small', instruments: ['piano'], notes: [] });
    }
    if (url === midiUrl('track-b')) {
      trackBReads += 1;
      if (deleteMidi.mock.calls.some(([target]) => target === url)) return new Response(null, { status: 404 });
      return trackBResponse;
    }
    throw new Error(`Unexpected request: ${url}`);
  });

  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const buttons = (label: string) => [...host.querySelectorAll('button')].filter(button => button.textContent?.trim() === label);
  const selectTrack = (songId: string) => act(async () => {
    root.render(<I18nProvider><MidiTool songId={songId} songTitle={songId} /></I18nProvider>);
  });

  try {
    localStorage.setItem('language', 'en');
    await selectTrack('track-a');
    expect(host.textContent).toContain(`1 ${en.midiInstruments}`);
    expect(buttons(page.midiDelete)).toHaveLength(1);
    if (confirmWasOpen) {
      await act(async () => buttons(page.midiDelete)[0]!.click());
      expect(host.textContent).toContain(page.midiDeleteTitle);
    }

    await selectTrack('track-b');
    expect(trackBReads).toBe(1);
    if (!confirmWasOpen) await act(async () => buttons(page.midiDelete)[0]?.click());
    if (host.textContent?.includes(page.midiDeleteTitle)) {
      await act(async () => buttons(page.midiDelete).at(-1)!.click());
    }
    expect(deleteMidi).not.toHaveBeenCalled();
    expect(buttons(page.midiDelete)).toHaveLength(0);
    expect(buttons(en.midiSave)).toHaveLength(0);
    expect(host.textContent).not.toContain(`1 ${en.midiInstruments}`);
    expect(host.textContent).not.toContain(page.midiDeleteTitle);

    await act(async () => finishTrackB(Response.json({ file: 'b.mid', size: 'large', instruments: ['piano', 'bass'], notes: [] })));
    expect(host.textContent).toContain(`2 ${en.midiInstruments}`);
    expect(buttons(page.midiDelete)).toHaveLength(1);
    await act(async () => buttons(page.midiDelete)[0]!.click());
    expect(buttons(page.midiDelete)).toHaveLength(2);
    await act(async () => buttons(page.midiDelete)[1]!.click());
    expect(deleteMidi).toHaveBeenCalledExactlyOnceWith(midiUrl('track-b'));
  } finally {
    await act(async () => {
      root.unmount();
      finishTrackB(new Response(null, { status: 404 }));
    });
    host.remove();
    localStorage.removeItem('language');
    vi.unstubAllGlobals();
  }
});
