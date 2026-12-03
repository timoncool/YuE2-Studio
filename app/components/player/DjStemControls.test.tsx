import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DjDeck } from '../../services/djMixer';
import type { DjSeparationStatus } from '../../services/djSeparation';
import type { Song } from '../../types';
import { DjStemControls } from './DjStemControls';

let language = 'en';
vi.mock('../../context/I18nContext', () => ({ useI18n: () => ({ language, t: (key: string) => key }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const song = { id: 's1', title: 'Song', audioUrl: '/s1.flac' } as Song;
const stem = (label: string) => ({ id: label, label, level: 1, mute: false, solo: false });

function deck(stems: string[] = []): DjDeck {
  return {
    state: { song, stems: stems.map(stem), stemMode: stems.length > 0 },
    stemPreset: vi.fn(), setStemMode: vi.fn(), updateStem: vi.fn(),
  } as unknown as DjDeck;
}

function status(run: Partial<NonNullable<DjSeparationStatus['run']>> | null): DjSeparationStatus {
  return {
    ready: true, engine: 'htdemucs', settings: { runtime: 'auto', stems: [] },
    engines: { htdemucs: { ready: true }, roformer: { ready: true } },
    run: run && { song_id: 's1', started_ms: 1, stage: 'queued', done: false, error: null, code: null, stems: [], ...run },
  };
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  language = 'en';
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function show(props: Partial<React.ComponentProps<typeof DjStemControls>> = {}) {
  const handlers = { onInstall: vi.fn(), onSeparate: vi.fn(), onCancel: vi.fn() };
  act(() => root.render(
    <DjStemControls deck={deck()} side="A" separation={status(null)} installing={null} actionBusy={false} error={null} {...handlers} {...props} />,
  ));
  return handlers;
}
const button = (text: string) => [...host.querySelectorAll('button')].find(entry => entry.textContent?.trim() === text) as HTMLButtonElement | undefined;

it.each([['queued', 'Queued'], ['separating', 'Separating into tracks']] as const)('shows the %s stage in words, without a percentage, and offers to cancel', (stage, words) => {
  const handlers = show({ separation: status({ stage }) });
  const note = host.querySelector('[role="status"]')!;
  expect(note.textContent?.trim()).toBe(words);
  expect(note.textContent).not.toMatch(/%/);
  act(() => button('Cancel')!.click());
  expect(handlers.onCancel).toHaveBeenCalledWith('s1');
});

it('holds both separations back while one runs, and says nothing of another song\'s run', () => {
  show({ separation: status({ stage: 'separating' }) });
  expect(button('Separate 6 tracks')!.disabled).toBe(true);
  expect(button('Separate Vocals / backing track')!.disabled).toBe(true);
  show({ separation: status({ stage: 'separating', song_id: 'other' }) });
  expect(host.querySelector('[role="status"]')).toBeNull();
  expect(button('Cancel')).toBeUndefined();
});

it('starts a separation with the engine chosen', () => {
  const handlers = show();
  act(() => button('Separate Vocals / backing track')!.click());
  expect(handlers.onSeparate).toHaveBeenCalledWith('roformer');
});

it('names a failure with a retry', () => {
  const retry = vi.fn();
  show({ error: { detail: '[separation_failed] out of memory', retry } });
  const note = host.querySelector('[role="alert"]')!;
  expect(note.textContent).toContain('Could not separate into tracks.');
  act(() => button('Retry')!.click());
  expect(retry).toHaveBeenCalledTimes(1);
});

it.each([
  ['en', ['A cappella', 'Backing track', 'Bass', 'Drums'], ['Vocals', 'Drums', 'Bass', 'Other']],
  ['ru', ['Акапелла', 'Минус', 'Бас', 'Барабаны'], ['Вокал', 'Барабаны', 'Бас', 'Остальное']],
])('names the presets and the stems in plain words (%s)', (tongue, presets, stems) => {
  language = tongue;
  show({ deck: deck(['vocals', 'drums', 'bass', 'other']) });
  for (const preset of presets) expect(button(preset), preset).toBeTruthy();
  const groups = [...host.querySelectorAll('[role="group"]')].map(group => group.getAttribute('aria-label'));
  expect(groups).toEqual(stems);
});

it('puts every control on the kit, none of its own', () => {
  show({ deck: deck(['vocals', 'drums']) });
  expect(host.querySelector('input[type="checkbox"]:not([role="switch"])')).toBeNull();
  expect(host.querySelector('input[type="range"]:not([aria-label])')).toBeNull();
  expect(host.querySelector('[role="switch"]')).not.toBeNull();
});
