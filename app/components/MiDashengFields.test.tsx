import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { MiDashengFields, miDashengPromptReady, restoreMiDashengPrompt } from './MiDashengFields';

let language = 'en';
vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language }) }));

it('shows Slovenian scene labels, examples and advice for omitting speech', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  language = 'sl';
  try {
    act(() => root.render(<MiDashengFields value={restoreMiDashengPrompt({})} controlClassName="" onChange={vi.fn()} />));
    const fields = [...host.querySelectorAll('textarea')];
    expect(fields.map(field => field.placeholder)).toEqual([
      'npr. Deževna ulica ponoči', 'npr. Počasna bluesovska kitara', 'npr. Hvala, da ste se oglasili',
      'npr. Topel, utrujen moški glas', 'npr. Kovanci v kovčku za kitaro', 'npr. Dež, promet v daljavi',
    ]);
    const labels = ['Opis prizora', 'Glasba', 'Izgovorjene besede', 'Glas in podajanje', 'Zvočni učinki', 'Vzdušje'];
    fields.forEach((field, index) => expect(field.closest('label')?.textContent).toContain(labels[index]));
    expect(host.textContent).toContain('Izgovorjene besede pustite prazne, da izpustite govor.');
  } finally {
    language = 'en';
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('restores each layer and lets music, effects and ambience submit without speech', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const saved = {
    caption: 'Arcade', music: 'Synth chords', effects: 'Coin sounds', environment: 'Indoor arcade',
    speech_text: '', speech_style: 'Previous voice', ignored: true,
  };
  const initial = restoreMiDashengPrompt(JSON.parse(JSON.stringify(saved)));
  const updated = vi.fn();
  function Form() {
    const [value, setValue] = useState(initial);
    return <MiDashengFields value={value} controlClassName="" onChange={next => { setValue(next); updated(next); }} />;
  }
  try {
    act(() => root.render(<Form />));
    const fields = [...host.querySelectorAll('textarea')];
    expect(fields.map(field => field.value)).toEqual([
      'Arcade', 'Synth chords', '', 'Previous voice', 'Coin sounds', 'Indoor arcade',
    ]);
    expect(miDashengPromptReady(initial)).toBe(true);
    expect(miDashengPromptReady(restoreMiDashengPrompt({ speech_style: 'A voice' }))).toBe(false);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(fields[2], 'The lights are still on.');
      fields[2].dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(updated).toHaveBeenCalledWith({ ...initial, speech_text: 'The lights are still on.' });
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
