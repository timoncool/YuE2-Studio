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

it('keeps the original buttons while checking and on older servers', () => {
  show({ separation: null });
  expect(button('Set up: 6 tracks')!.disabled).toBe(true);
  expect(button('Set up: Vocals / backing track')!.disabled).toBe(true);
  expect(host.textContent).not.toContain('DeFormer');
  const handlers = show({ separation: { ...status(null), engines: undefined } });
  act(() => button('Separate 6 tracks')!.click());
  act(() => button('Set up: Vocals / backing track')!.click());
  expect(handlers.onSeparate).toHaveBeenCalledWith('htdemucs');
  expect(handlers.onInstall).toHaveBeenCalledWith('roformer');
  expect(host.textContent).not.toContain('DeFormer');
  show();
  expect(host.textContent).not.toContain('DeFormer');
});

it('hides BS-RoFormer-SW without an explicit boolean capability even when selected', () => {
  show({ separation: null });
  expect(host.textContent).not.toContain('BS-RoFormer-SW');
  const separation = status(null);
  separation.engine = 'bs_roformer_sw';
  show({ separation: { ...separation, engines: undefined } });
  expect(host.textContent).not.toContain('BS-RoFormer-SW');
  show({ separation });
  expect(host.textContent).not.toContain('BS-RoFormer-SW');
  for (const entry of [null, {}, { ready: 'true' }, { ready: 0 }]) {
    Object.assign(separation.engines!, { bs_roformer_sw: entry });
    show({ separation });
    expect(host.textContent).not.toContain('BS-RoFormer-SW');
  }
});

it('routes BS-RoFormer-SW independently of both original engines', () => {
  const separation = status(null);
  separation.engine = 'bs_roformer_sw';
  separation.engines!.bs_roformer_sw = { ready: false };
  const setup = show({ separation });
  act(() => button('Set up: BS-RoFormer-SW (6)')!.click());
  expect(setup.onInstall.mock.calls).toEqual([['bs_roformer_sw']]);
  expect(setup.onSeparate).not.toHaveBeenCalled();

  separation.engine = 'roformer';
  separation.ready = false;
  separation.engines = { htdemucs: { ready: false }, roformer: { ready: false }, bs_roformer_sw: { ready: true } };
  const run = show({ separation });
  expect(button('Set up: 6 tracks')!.disabled).toBe(false);
  expect(button('Set up: Vocals / backing track')!.disabled).toBe(false);
  act(() => button('Separate BS-RoFormer-SW (6)')!.click());
  expect(run.onSeparate.mock.calls).toEqual([['bs_roformer_sw']]);
  expect(run.onInstall).not.toHaveBeenCalled();
});

it('shows SW download progress and locks actions during downloads, requests and runs', () => {
  language = 'ru';
  const separation = status(null);
  separation.engines!.bs_roformer_sw = { ready: false };
  separation.download = { scope: 'separation', asset_id: 'bs_roformer_sw', downloaded_bytes: 2, total_bytes: 5, done: false, error: null };
  show({ separation, installing: 'bs_roformer_sw' });
  expect(button('Готовим: BS-RoFormer-SW (6)…')!.disabled).toBe(true);
  expect(host.querySelector('button:enabled')).toBeNull();
  expect(host.querySelector('[role="status"]')!.textContent).toBe('40%');
  separation.download = null;
  separation.engines!.bs_roformer_sw.ready = true;
  show({ separation, actionBusy: true });
  expect(button('Разделить: BS-RoFormer-SW (6)')!.disabled).toBe(true);
  separation.run = status({ stage: 'separating' }).run;
  const handlers = show({ separation });
  expect(button('Разделить: BS-RoFormer-SW (6)')!.disabled).toBe(true);
  act(() => button('Отменить')!.click());
  expect(handlers.onCancel).toHaveBeenCalledWith('s1');
});

it.each([
  ['deformer_s', 'S', 'deformer_m', 'M'],
  ['deformer_m', 'M', 'deformer_s', 'S'],
] as const)('offers %s independently and routes mixed readiness to the exact variants', (engine, size, other, otherSize) => {
  const separation = status(null);
  separation.engine = other;
  const engines = { ...separation.engines!, [engine]: { ready: false } };
  show({ separation: { ...separation, engines } });
  expect(host.textContent).not.toContain('DeFormer ' + otherSize);
  expect(button('Set up: DeFormer ' + size + ' (12)')).toBeTruthy();
  const handlers = show({ separation: { ...separation, engines: { ...engines, [other]: { ready: true } } } });
  expect(button('Separate 6 tracks')!.disabled).toBe(false);
  expect(button('Separate Vocals / backing track')!.disabled).toBe(false);
  act(() => button('Set up: DeFormer ' + size + ' (12)')!.click());
  act(() => button('Separate DeFormer ' + otherSize + ' (12)')!.click());
  expect(handlers.onInstall.mock.calls).toEqual([[engine]]);
  expect(handlers.onSeparate.mock.calls).toEqual([[other]]);
});

it('ignores malformed readiness even for a selected variant', () => {
  const separation = status(null);
  separation.engine = 'deformer_s';
  Object.assign(separation.engines!, { deformer_s: { ready: 'true' }, deformer_m: { ready: 0 } });
  show({ separation });
  expect(host.textContent).not.toContain('DeFormer');
  Object.assign(separation.engines!, { deformer_s: null, deformer_m: {} });
  show({ separation });
  expect(host.textContent).not.toContain('DeFormer');
});

it('locks both variants during downloads and other jobs and localizes progress', () => {
  language = 'ru';
  const separation = status(null);
  separation.engines = { ...separation.engines!, deformer_s: { ready: false }, deformer_m: { ready: true } };
  separation.download = { scope: 'separation', asset_id: 'deformer_s', downloaded_bytes: 1, total_bytes: 4, done: false, error: null };
  show({ separation, installing: 'deformer_s' });
  expect(button('Готовим: DeFormer S (12)…')!.disabled).toBe(true);
  expect(button('Разделить: DeFormer M (12)')!.disabled).toBe(true);
  expect(host.querySelector('[role="status"]')!.textContent).toBe('25%');
  separation.download = null;
  separation.run = status({ song_id: 'other' }).run;
  show({ separation });
  expect(button('Подготовить: DeFormer S (12)')!.disabled).toBe(true);
  expect(button('Разделить: DeFormer M (12)')!.disabled).toBe(true);
  expect(host.querySelector('[role="status"]')).toBeNull();
  expect(button('Отменить')).toBeUndefined();
});

it('offers no separation actions on a derived stem', () => {
  const separation = status(null);
  separation.engines = { ...separation.engines!, deformer_s: { ready: false }, deformer_m: { ready: true } };
  const derivedDeck = deck();
  Object.assign(derivedDeck.state, { song: { ...song, derived: { tool: 'stems', settings: { stem: 'keys' } } } });
  show({ deck: derivedDeck, separation });
  expect(host.querySelector('button')).toBeNull();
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
