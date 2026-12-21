import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { invalidFields, recipeParameters, type MusicRecipe } from './musicRecipes';

const { sets }: { sets: Record<string, { id: string; recipe: MusicRecipe }[]> } =
  JSON.parse(readFileSync('../distribution/components-src/ace-music.json', 'utf8'));
const audio = sets['audio.cpp'];
const locales = ['en', 'ru', 'zh', 'ja', 'ko', 'pt', 'hu', 'de', 'sl'];
const streamDefaults = {
  stream_chunk_policy: 'fixed', stream_frames_per_event: 768,
  perf_mode: 'off', packed_projections: false,
};
const defaults = { ...streamDefaults, stage_release: false, pipeline_overlap: 'auto' };

it('restricts the new Flash settings to the three audio.cpp profiles', () => {
  expect(audio.map(profile => profile.id).sort()).toEqual(['ace_music_f16', 'ace_music_q4_0', 'ace_music_q8_0']);
  for (const [engine, profiles] of Object.entries(sets)) {
    if (engine === 'audio.cpp') continue;
    for (const { recipe } of profiles) {
      for (const key of Object.keys(defaults)) {
        expect(recipe.fields.some(field => field.key === key)).toBe(false);
        recipe.presets?.forEach(preset => expect(preset.parameters).not.toHaveProperty(key));
      }
    }
  }
});

describe.each(audio)('$id', ({ recipe }) => {
  const presets = recipe.presets!;

  it('declares localized request and session options with neutral defaults', () => {
    const fields = Object.fromEntries(recipe.fields.map(field => [field.key, field]));
    expect(fields.pipeline_overlap).toMatchObject({
      type: 'select', options: ['auto', 'on', 'off'], when: { stream: false },
    });
    expect(fields.mem_saver.type).toBe('boolean');
    expect(fields.stream_chunk_policy).toMatchObject({ type: 'select', options: ['fixed', 'grow'] });
    expect(fields.stream_frames_per_event).toMatchObject({ type: 'integer', min: 32, max: 768, step: 1 });
    expect(fields.perf_mode).toMatchObject({ type: 'select', options: ['off', 'cuda_perf'] });
    expect(fields.stage_release.when).toEqual({ stream: false });
    for (const [key, value] of Object.entries(defaults)) {
      const field = fields[key];
      expect(field.default).toBe(value);
      if (key.startsWith('stream_')) {
        expect(field.when).toEqual({ stream: true });
        expect(field).not.toHaveProperty('session');
      } else {
        expect(field).toMatchObject({ session: true, omit_session_value: value });
        if (value === false) expect(field.type).toBe('boolean');
      }
      for (const locale of locales) {
        expect(field.label[locale]).toMatch(/\S/);
        expect(field.hint?.[locale]).toMatch(/\S/);
      }
    }
  });

  it('filters inactive settings and validates both modes', () => {
    const initial = recipeParameters(recipe);
    expect(initial).toMatchObject({
      stream: true, stream_chunk_policy: 'fixed', stream_frames_per_event: 768,
      perf_mode: 'off', packed_projections: false,
    });
    expect(initial).not.toHaveProperty('stage_release');
    expect(initial).not.toHaveProperty('pipeline_overlap');
    const offline = recipeParameters(recipe, { ...initial, stream: false, stage_release: true });
    expect(offline).toMatchObject({ stage_release: true, perf_mode: 'off', pipeline_overlap: 'auto' });
    expect(offline).not.toHaveProperty('stream_chunk_policy');
    expect(offline).not.toHaveProperty('stream_frames_per_event');
    const live = recipeParameters(recipe, {
      ...offline, stream: true, stream_chunk_policy: 'grow', perf_mode: 'cuda_perf', packed_projections: true,
    });
    expect(live).not.toHaveProperty('stage_release');
    expect(live).not.toHaveProperty('pipeline_overlap');
    expect(live).toMatchObject({ stream_chunk_policy: 'grow', perf_mode: 'cuda_perf', packed_projections: true });
    for (const params of [initial, offline, live]) expect(invalidFields(recipe, params, [])).toEqual([]);
    const invalid = invalidFields(recipe, {
      stream_chunk_policy: 'auto', perf_mode: true, packed_projections: 'off', stage_release: 'true',
      pipeline_overlap: 'always',
    }, []);
    expect(invalid.map(field => field.key).sort()).toEqual([
      'packed_projections', 'perf_mode', 'pipeline_overlap', 'stage_release', 'stream_chunk_policy',
    ]);
  });

  it.each(['auto', 'on', 'off'])('preserves offline overlap %s and rejects only incompatible release', choice => {
    for (const perf_mode of ['off', 'cuda_perf']) {
      for (const stage_release of [false, true]) {
        const saved = { stream: false, perf_mode, stage_release, pipeline_overlap: choice };
        const offline = recipeParameters(recipe, saved);
        expect(offline).toMatchObject(saved);
        expect(invalidFields(recipe, offline, []).map(field => field.key))
          .toEqual(stage_release && choice === 'on' ? ['pipeline_overlap'] : []);
        const live = recipeParameters(recipe, { ...saved, stream: true });
        expect(live).not.toHaveProperty('pipeline_overlap');
        expect(invalidFields(recipe, live, [])).toEqual([]);
        expect(recipeParameters(recipe, { ...saved, ...presets[4].parameters }).pipeline_overlap).toBe('auto');
      }
    }
  });

  it.each([31, 32, 768, 769])('checks the stream window at %i frames', frames => {
    const params = recipeParameters(recipe, { stream: true, stream_frames_per_event: String(frames) });
    expect(params.stream_frames_per_event).toBe(frames);
    expect(invalidFields(recipe, params, []).map(field => field.key))
      .toEqual(frames === 31 || frames === 769 ? ['stream_frames_per_event'] : []);
  });

  it('includes only active Flash options in raw preset parameters', () => {
    for (const [index, { parameters }] of presets.slice(0, 4).entries()) {
      expect(parameters).toMatchObject({
        ...streamDefaults, stream: true, stream_chunk_policy: index === 3 ? 'grow' : 'fixed',
      });
      expect(parameters).not.toHaveProperty('stage_release');
      expect(parameters).not.toHaveProperty('pipeline_overlap');
    }
    const offline = presets[4].parameters;
    expect(offline).toMatchObject({
      stream: false, stage_release: true, pipeline_overlap: 'auto', perf_mode: 'off', packed_projections: false,
    });
    expect(offline).not.toHaveProperty('stream_chunk_policy');
    expect(offline).not.toHaveProperty('stream_frames_per_event');
  });

  it('resets edited options across preset switches without submitting hidden fields', () => {
    expect(presets).toHaveLength(5);
    for (const preset of presets.slice(3)) {
      for (const locale of locales) expect(preset.label[locale]).toMatch(/\S/);
    }
    const early = recipeParameters(recipe, presets[3].parameters);
    expect(early).toMatchObject({ stream: true, stream_chunk_policy: 'grow' });
    expect(early).not.toHaveProperty('stage_release');
    const offline = recipeParameters(recipe, { ...early, ...presets[4].parameters });
    expect(offline).toMatchObject({
      stream: false, mem_saver: true, decoder_tile_frames: 64, stage_release: true, perf_mode: 'off',
    });
    expect(offline).not.toHaveProperty('stream_chunk_policy');
    expect(offline).not.toHaveProperty('stream_frames_per_event');
    expect(invalidFields(recipe, early, [])).toEqual([]);
    expect(invalidFields(recipe, offline, [])).toEqual([]);
    for (const { parameters } of presets.slice(0, 3)) {
      const draft = {
        ...offline, stream_chunk_policy: 'grow', stream_frames_per_event: 32,
        perf_mode: 'cuda_perf', packed_projections: true, ...parameters,
      };
      expect(draft).toMatchObject(streamDefaults);
      const restored = recipeParameters(recipe, draft);
      expect(restored.stream).toBe(true);
      expect(restored).not.toHaveProperty('stage_release');
      expect(recipeParameters(recipe, { ...restored, stream: false }).stage_release).toBe(false);
      expect(invalidFields(recipe, restored, [])).toEqual([]);
    }
  });
});
