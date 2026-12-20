import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../context/I18nContext';
import { mapNativeLibrarySong } from '../services/nativeLibrary';
import { serviceErrorStrings } from '../i18n/ruFixServiceErrors';
import type { NativeLibrarySong } from '../types';
import { ReplayModal } from './ReplayModal';
import { SongDropdownMenu } from './SongDropdownMenu';
import { SongActionsProvider } from '../context/SongActionsContext';
import type { Song } from '../types';

vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('../services/studioQueries', () => ({ useKaraokeStatus: () => ({ data: undefined }) }));
vi.mock('../services/rvcQuick', () => ({ useLastRvcVoice: () => null, useRvcVoiceName: () => '' }));

const migrated = {
  id: 'migrated-track', title: 'Imported track', audio_path: 'track.flac',
  caption: '', lyrics: '', created_at: '1', replay_available: true,
};

function open(record: NativeLibrarySong) {
  return renderToStaticMarkup(<I18nProvider><ReplayModal
    song={mapNativeLibrarySong(record)} clientRef="qa" onClose={() => {}} onQueued={() => {}}
  /></I18nProvider>);
}

const flash = {
  family: 'ace_music', title: 'Flash', variant: 'Q8',
  fields: [
    { key: 'auto_duration', type: 'boolean', default: false },
    { key: 'duration_mode', type: 'select', options: ['target', 'limit'], default: 'target' },
  ],
};

describe('saved duration in replay', () => {
  it('shows Auto instead of the metadata duration or a stale limit', () => {
    const html = open({
      ...migrated, engine_id: 'acemusic-cpp', metadata: { duration_seconds: 97 },
      generation_settings: { recipe: flash, parameters: { auto_duration: true, duration_mode: 'limit' } },
    });
    expect(html).toContain('Duration: Auto</p>');
    expect(html).not.toContain('97 s');
    expect(html).not.toContain('no longer than');
  });

  it.each([
    ['hotstep', 'target', 120, 'Duration: about 120 s'],
    ['audio.cpp', 'limit', 120.5, 'Duration: no longer than 120.5 s'],
  ] as const)('shows the original %s plan rather than the file length', (engine_id, mode, seconds, label) => {
    const html = open({
      ...migrated, engine_id, metadata: { duration_seconds: 97 },
      generation_settings: { recipe: flash, parameters: { auto_duration: false, duration_mode: mode }, duration_seconds: seconds },
    });
    expect(html).toContain(label);
    expect(html).not.toContain('97 s');
    expect(html).not.toContain('duration_mode');
  });

  it('distinguishes a saved target equal to the file length from a metadata fallback', () => {
    const record = { ...migrated, engine_id: 'hotstep', metadata: { duration_seconds: 97 } };
    const settings = { recipe: flash, parameters: { duration_mode: 'target' } };
    expect(open({ ...record, generation_settings: settings })).not.toContain('Duration:');
    expect(open({ ...record, generation_settings: { ...settings, duration_seconds: 97 } })).toContain('Duration: about 97 s');
  });

  it('does not use replay request seconds to replace an invalid saved limit', () => {
    expect(open({
      ...migrated, engine_id: 'audio.cpp', metadata: { duration_seconds: 97 }, replay_request: { duration_seconds: 110 },
      generation_settings: { recipe: flash, parameters: { duration_mode: 'limit' }, duration_seconds: 0 },
    })).not.toContain('Duration:');
  });

  it.each([undefined, '120', 0, -1, NaN, Infinity])('omits invalid planned seconds: %s', duration_seconds => {
    expect(open({
      ...migrated, engine_id: 'hotstep',
      generation_settings: { recipe: flash, parameters: { duration_mode: 'target' }, duration_seconds },
    })).not.toContain('Duration:');
  });

  it('does not infer a mode from defaults, unrelated recipes or undeclared controls', () => {
    const parameters = { auto_duration: true, duration_mode: 'limit' };
    const record = { ...migrated, engine_id: 'audio.cpp' };
    for (const settings of [
      { recipe: flash, parameters: {} },
      { recipe: flash, parameters: { duration_mode: 'unknown' } },
      { recipe: { ...flash, fields: [] }, parameters },
      { recipe: { ...flash, fields: [{ key: 'auto_duration', type: 'select' }, { key: 'duration_mode', type: 'text' }] }, parameters },
      { recipe: { ...flash, family: 'yue2' }, parameters },
    ]) {
      expect(open({ ...record, generation_settings: { ...settings, duration_seconds: 120 } })).not.toContain('Duration:');
    }
    expect(open({ ...record, engine_id: 'recipe-v1', generation_settings: { recipe: flash, parameters } })).not.toContain('Duration:');
  });
});

describe('saved model requirements in replay', () => {
  it('takes optional step limits and the runtime label from a saved recipe only', () => {
    const recipe = { title: 'Night Singer', variant: 'Q4', engine_title: 'Night Runtime', fields: [] };
    const saved = { recipe, seed: 42, parameters: { steps: 19 } };
    const basic = open({ ...migrated, engine_id: 'hotstep', generation_settings: saved });
    expect(basic).toContain('Night Singer · Q4 · Night Runtime');
    expect(basic).toContain('placeholder="42"');
    expect(basic).not.toContain('value="19"');
    expect(basic).not.toContain('+15 s');
    const steps = open({ ...migrated, engine_id: 'audio.cpp', generation_settings: {
      ...saved, recipe: { ...recipe, fields: [{ key: 'steps', min: 2, max: 77 }] },
    } });
    expect(steps).toContain('value="19"');
    expect(steps).toContain('max="77"');
    const conditional = open({ ...migrated, engine_id: 'hotstep', generation_settings: {
      ...saved, parameters: { sampler: 'ab3' }, recipe: { ...recipe, fields: [
        { key: 'sampler', type: 'select', default: 'midpoint' },
        { key: 'steps', type: 'integer', default: 16, default_when: { key: 'sampler', equals: 'ab3', value: 15 } },
      ] },
    } });
    expect(conditional).toContain('value="15"');
    const offline = open({ ...migrated, engine_id: 'hotstep', generation_settings: {
      ...saved, parameters: { adapter: 'voice', steps: 19 }, recipe: { ...recipe, fields: [
        { key: 'adapter', type: 'select', default: '' },
        { key: 'steps', type: 'integer', min: 1, max: 77, when: { adapter: '' } },
      ] },
    } });
    expect(offline).not.toContain('value="19"');
    expect(offline).not.toContain('max="77"');
  });

  it('shows the archived ACE weights and the saved MiniMax profile', () => {
    const ace = open({
      ...migrated, engine_id: 'acestep-cpp',
      replay_model_files: ['ace-original.gguf', 'ace-lm.gguf', 'vae.safetensors'],
    });
    expect(ace).toContain('ace-original.gguf');
    expect(ace).toContain('ace-lm.gguf');
    expect(ace).toContain('vae.safetensors');
    expect(ace).not.toContain('+15 s');

    const minimax = open({
      ...migrated, engine_id: 'minimaxmusic-cpp', profile_id: 'quality-q8',
      replay_model_files: ['minimax-dit-q8.gguf'],
    });
    expect(minimax).toContain('quality-q8');
    expect(minimax).toContain('minimax-dit-q8.gguf');
    expect(minimax).not.toContain('+15 s');
  });

  it('offers a single HeartMuLa take with the saved step count and seed', () => {
    const heartmula = open({
      ...migrated, engine_id: 'audio.cpp', profile_id: 'heartmula_q8_0',
      generation_settings: { family: 'heartmula', steps: 4, seed: 42 },
    });
    expect(heartmula).toContain('HeartMuLa · audio.cpp');
    expect(heartmula).toContain('value="4"');
    expect(heartmula).toContain('placeholder="42"');
    expect(heartmula).not.toContain('+15 s');
    expect(heartmula).not.toContain('max="9"');
  });

  it('offers one packed YuE2 take with its original steps and no extension', () => {
    const yue = open({
      ...migrated, engine_id: 'audio.cpp', profile_id: 'yue2-3b-q8_0-nar-v9',
      generation_settings: { family: 'yue2', steps: 2, seed: 1221 },
    });
    expect(yue).toContain('YuE2 · audio.cpp');
    expect(yue).toContain('value="2"');
    expect(yue).toContain('max="100"');
    expect(yue).toContain('placeholder="1221"');
    expect(yue).not.toContain('+15 s');
    expect(yue).not.toContain('max="9"');
  });

  it('uses the legacy packed ACE profile without offering YuE2-only replay options', () => {
    const ace = open({ ...migrated, engine_id: 'audio.cpp', profile_id: 'ace-step-1.5-turbo-q8_0',
      generation_settings: { inference_steps: 11, seed: '9007199254740993' } });
    expect(ace).toContain('ACE-Step 1.5 · audio.cpp');
    expect(ace).toContain('value="11"');
    expect(ace).toContain('placeholder="9007199254740993"');
    expect(ace).not.toContain('Make it longer');
    expect(ace).not.toContain('max="9"');
  });

  it('opens the replay dialog from the library song menu and submits its one saved YuE2 take', async () => {
    const song = mapNativeLibrarySong({
      ...migrated, engine_id: 'audio.cpp', profile_id: 'yue2-3b-q8_0-nar-v9',
      generation_settings: { family: 'yue2', steps: 2, seed: 1221, output_format: 'wav32' },
    });
    const queued = vi.fn();
    const fetch = vi.fn(async () => Response.json({ id: 'replayed' }));
    vi.stubGlobal('fetch', fetch);
    const mount = document.createElement('div');
    document.body.append(mount);
    const root = createRoot(mount);

    function LibraryReplay() {
      const [selected, select] = useState<Song>();
      return <SongActionsProvider value={{ replay: select }}>
        <SongDropdownMenu song={song} isOpen={!selected} onClose={() => {}} />
        {selected && <ReplayModal song={selected} clientRef="qa" onClose={() => select(undefined)} onQueued={queued} />}
      </SongActionsProvider>;
    }

    try {
      await act(async () => root.render(<I18nProvider><LibraryReplay /></I18nProvider>));
      const menu = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menu"] button')].find(button => /re-render/i.test(button.textContent ?? ''));
      expect(menu).toBeDefined();
      await act(async () => menu!.click());
      expect(mount.textContent).toContain('YuE2 · audio.cpp');
      expect(mount.querySelector<HTMLInputElement>('input[type="number"]')?.value).toBe('2');
      const submit = [...mount.querySelectorAll('button')].find(button => /re-render/i.test(button.textContent ?? ''));
      expect(submit).toBeDefined();
      const input = mount.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
      const enter = (value: string) => act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await enter('9007199254740991.1');
      await act(async () => submit!.click());
      expect(fetch).not.toHaveBeenCalled();
      await enter('');
      await act(async () => submit!.click());
      expect(fetch).toHaveBeenCalledWith('/v1/music/replay', expect.objectContaining({
        body: JSON.stringify({ song_id: song.id, client_ref: 'qa', steps: 2, output_format: 'wav32' }),
      }));
      expect(queued).toHaveBeenCalledWith('replayed');
    } finally {
      await act(async () => root.unmount());
      mount.remove();
      vi.unstubAllGlobals();
    }
  });

  it('does not post fractional steps from a saved Flash recipe', async () => {
    const song = mapNativeLibrarySong({
      ...migrated, engine_id: 'hotstep', metadata: { duration_seconds: 97 }, generation_settings: {
        recipe: { ...flash, fields: [...flash.fields, { key: 'steps', type: 'integer', min: 1, max: 30, default: 12 }] },
        parameters: { steps: 12, duration_mode: 'target' }, duration_seconds: 120, seed: 42,
      },
    });
    const post = vi.fn(async () => Response.json({ id: 'accepted' }));
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', post);
    const mount = document.createElement('div');
    document.body.append(mount);
    const root = createRoot(mount);
    try {
      await act(async () => root.render(<I18nProvider><ReplayModal song={song} clientRef="steps" onClose={() => {}} onQueued={() => {}} /></I18nProvider>));
      expect(mount.textContent).toContain('Duration: about 120 s');
      expect(mount.querySelector<HTMLInputElement>('input[inputmode="numeric"]')?.placeholder).toBe('42');
      const input = mount.querySelector<HTMLInputElement>('input[type="number"]')!;
      const submit = [...mount.querySelectorAll('button')].find(button => /re-render/i.test(button.textContent ?? ''))!;
      const enter = async (value: string) => act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await enter('3.5');
      await act(async () => submit.click());
      expect(post).not.toHaveBeenCalled();
      expect(input.getAttribute('aria-invalid')).toBe('true');
      await enter('4');
      await act(async () => submit.click());
      expect(post).toHaveBeenCalledExactlyOnceWith('/v1/music/replay', expect.objectContaining({
        body: JSON.stringify({ song_id: song.id, client_ref: 'steps', steps: 4, output_format: 'flac' }),
      }));
    } finally {
      await act(async () => root.unmount());
      mount.remove();
      vi.unstubAllGlobals();
    }
  });

  it('keeps the saved YuE2 profile visible when offering an extension', async () => {
    const record = { ...migrated, engine_id: 'yue2-cpp', profile_id: 'quality-q8' };
    expect(open(record)).toContain('quality-q8');
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const mount = document.createElement('div');
    document.body.append(mount);
    const root = createRoot(mount);
    try {
      await act(async () => root.render(<I18nProvider><ReplayModal
        song={mapNativeLibrarySong(record)} clientRef="qa" onClose={() => {}} onQueued={() => {}}
      /></I18nProvider>));
      await act(async () => mount.querySelector<HTMLInputElement>('input[role="combobox"][aria-label="Make it longer"]')!.click());
      const offered = [...document.querySelectorAll('[role="listbox"][aria-label="Make it longer"] [role="option"]')].map(option => option.textContent);
      expect(offered).toContain('+15 s');
    } finally {
      await act(async () => root.unmount());
      mount.remove();
      vi.unstubAllGlobals();
    }
  });

  it('keeps the replay open on a training refusal and submits exactly once after release', async () => {
    const song = mapNativeLibrarySong({ ...migrated, engine_id: 'yue2-cpp', profile_id: 'quality-q8' });
    const queued = vi.fn();
    const close = vi.fn();
    const post = vi.fn()
      .mockResolvedValueOnce(Response.json({ code: 'card_busy_training', error: 'trainer active' }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ id: 'accepted' }, { status: 202 }));
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', post);
    const mount = document.createElement('div');
    document.body.append(mount);
    const root = createRoot(mount);
    try {
      await act(async () => root.render(<I18nProvider><ReplayModal
        song={song} clientRef="retry" onClose={close} onQueued={queued}
      /></I18nProvider>));
      const submit = [...mount.querySelectorAll('button')].find(button => /re-render/i.test(button.textContent ?? ''))!;
      await act(async () => submit.click());
      expect(mount.textContent).toContain(serviceErrorStrings.en.card_busy_training);
      expect(queued).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      expect(submit.disabled).toBe(false);
      await act(async () => submit.click());
      expect(post).toHaveBeenCalledTimes(2);
      expect(post.mock.calls[1]).toEqual(post.mock.calls[0]);
      expect(queued).toHaveBeenCalledExactlyOnceWith('accepted');
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => root.unmount());
      mount.remove();
      vi.unstubAllGlobals();
    }
  });
});
