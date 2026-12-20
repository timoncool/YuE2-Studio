import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { Vevo2SingingFields, type Vevo2References } from './Vevo2SingingFields';
import * as soundSource from './kit/SoundSource';

const locale = vi.hoisted(() => ({ language: 'en' }));
vi.mock('../context/I18nContext', () => ({ useI18n: () => locale }));
vi.mock('../services/studioQueries', () => ({
  useLibrarySongs: () => ({ isSuccess: true, data: [
    { id: 'voice', title: 'Dry voice', audioUrl: '/voice.wav' },
    { id: 'melody', title: 'Melody', audioUrl: '/melody.wav', duration: '3:58', durationSeconds: 238 },
    { id: 'no-audio', title: 'Lyrics only' },
    { id: 'working', title: 'Generating', isGenerating: true, audioUrl: '/working.wav' },
  ] }),
}));

it('labels the optional melody and warns about full song generation time in Slovenian', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const source = vi.spyOn(soundSource, 'SoundSource').mockImplementation(({ label }) => <span>{label}</span>);
  locale.language = 'sl';
  try {
    await act(async () => root.render(<Vevo2SingingFields value={{ voice_song_id: 'voice' }}
      controlClassName="" onChange={vi.fn()} />));
    expect(host.textContent).toContain('Referenca melodije (neobvezno)');
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Cela pesem lahko traja več ur.');
  } finally {
    locale.language = 'en';
    source.mockRestore();
    await act(async () => root.unmount());
  }
});

it('requires an audio-backed voice, restores references and can clear the melody', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const changed = vi.fn();

  function Form() {
    const [value, setValue] = useState<Vevo2References>({ voice_song_id: 'voice', melody_song_id: 'melody' });
    return <Vevo2SingingFields value={value} controlClassName=""
      onChange={next => { changed(next); setValue(next); }} />;
  }

  try {
    await act(async () => root.render(<Form />));
    const [voice, melody] = host.querySelectorAll<HTMLInputElement>('input[role="combobox"]');
    expect(voice.value).toBe('Dry voice');
    expect(melody.value).toBe('Melody');
    expect(host.textContent).toContain('3:58');
    expect(host.textContent).toContain('a full song can take hours');
    act(() => voice.click());
    expect([...document.querySelectorAll('[role="option"]')].map(option => option.querySelector('.font-semibold')?.textContent)).toEqual(['Dry voice', 'Melody']);
    act(() => voice.click());
    act(() => melody.click());
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent === 'No melody reference')!.click());
    expect(changed).toHaveBeenCalledWith({ voice_song_id: 'voice', melody_song_id: undefined });
    expect(host.textContent).not.toContain('3:58');
    expect(host.textContent).toContain('Try a short excerpt first');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
