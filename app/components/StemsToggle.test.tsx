import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFORMER_STEMS } from '../services/separationStems';
import type { Song } from '../types';
import { StemIcon, StemsToggle } from './StemsToggle';

const labels: Record<string, string> = {
  stems: 'Стемы', stem_vocals: 'Вокал', stem_instrumental: 'Инструментал',
  stem_drums: 'Ударные', stem_bass: 'Бас', stem_guitar: 'Гитара', stem_piano: 'Пианино',
  stem_ac_guitar: 'Акустическая гитара', stem_e_guitar: 'Электрогитара',
  stem_wind: 'Духовые', stem_pitched_perc: 'Перкуссия', stem_keys: 'Клавишные',
  stem_sitar: 'Ситар', stem_sfx: 'Эффекты', stem_strings: 'Струнные',
  stem_other: 'Прочее', stem_unknown: 'Неизвестно',
};

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => labels[key] }),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const stem = (name: string): Song => ({
  id: name, title: name, lyrics: '', style: '', coverUrl: '', duration: '0:00', createdAt: new Date(0), tags: [],
  derived: { from: 'song', fromTitle: 'Song', tool: 'stems', settings: { stem: name } },
});

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it.each([
  { parts: DEFORMER_STEMS, icons: 0 },
  { parts: ['vocals', 'instrumental'], icons: 2 },
  { parts: ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'], icons: 6 },
  { parts: ['private_id'], icons: 1 },
])('describes $parts even when the preview is hidden', ({ parts, icons }) => {
  const stems = parts.map(stem);
  const description = parts.map(name => name === 'private_id' ? 'Неизвестно' : labels[`stem_${name}`]).join(', ');
  for (const open of [false, true]) {
    act(() => root.render(<StemsToggle stems={stems} open={open} onToggle={vi.fn()} />));
    const button = host.querySelector('button')!;
    expect(button.textContent).toBe(`Стемы · ${parts.length}`);
    expect(button.title).toBe(description);
    expect(button.getAttribute('aria-description')).toBe(description);
    expect(button.getAttribute('aria-expanded')).toBe(String(open));
    expect(button.querySelectorAll('svg')).toHaveLength(1 + (open ? 0 : icons));
    expect(button.outerHTML).not.toContain('private_id');
  }
});

it('leaves activation to the native button and isolates it from the song row', () => {
  const toggle = vi.fn();
  const openSong = vi.fn();
  act(() => root.render(
    <div onClick={openSong} onKeyDown={openSong}>
      <StemsToggle stems={DEFORMER_STEMS.map(stem)} open={false} onToggle={toggle} />
    </div>,
  ));
  const button = host.querySelector('button')!;
  button.focus();
  expect(document.activeElement).toBe(button);
  button.click();
  expect(toggle).toHaveBeenCalledOnce();
  for (const key of ['Enter', ' ']) {
    toggle.mockClear();
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    button.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    // jsdom does not synthesize the native button click.
    button.click();
    expect(toggle).toHaveBeenCalledOnce();
  }
  expect(openSong).not.toHaveBeenCalled();
});

it('uses instrument icons for both guitars and keys', () => {
  act(() => root.render(['ac_guitar', 'e_guitar', 'keys'].map(name => <StemIcon key={name} song={stem(name)} />)));
  expect(host.querySelectorAll('.lucide-guitar')).toHaveLength(2);
  expect(host.querySelectorAll('.lucide-piano')).toHaveLength(1);
});
