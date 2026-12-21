import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Language } from '../i18n/translations';
import { defaultsForFlashRecordings, type FlashRecordingDraft } from '../services/flashRecordingSettings';
import type { TrainingState } from '../services/training';
import { FlashRecordingFields } from './FlashRecordingFields';
import { FlashTraining } from './FlashTraining';

const labels = { steps: 'Steps', rank: 'Rank', alpha: 'Alpha', lr: 'LR', seed: 'Seed' };
const submit = vi.fn();
let draft: FlashRecordingDraft;
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;

function render(language: Language = 'en', disabled = false, tracks = 4, tokens = 51200) {
  root.render(<form onSubmit={event => { event.preventDefault(); submit(); }}>
    <FlashRecordingFields draft={draft} language={language} labels={labels} control="control"
      disabled={disabled} tracks={tracks} tokens={tokens} onChange={next => {
        draft = next;
        render(language, disabled, tracks, tokens);
      }} />
  </form>);
}

const field = (name: keyof FlashRecordingDraft) => host.querySelector<HTMLInputElement>('[name="' + name + '"]')!;
const adapter = () => host.querySelector<HTMLInputElement>('[role="combobox"]')!;
const buttons = () => Array.from(host.querySelectorAll('button'));
const enter = (name: keyof FlashRecordingDraft, value: string) => act(async () => {
  const input = field(name);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
async function choose(label: string) {
  await act(async () => adapter().click());
  const options = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
  await act(async () => options.find(option => option.textContent === label)!.click());
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  draft = defaultsForFlashRecordings('lm');
  await act(async () => render());
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('applies the five LM presets without submitting or locking manual edits', async () => {
  expect(buttons().map(button => button.textContent)).toEqual([
    'Basic', 'Recommended by HOT-Step', 'Fast', 'Balanced', 'Thorough',
  ]);
  expect(host.textContent).toContain('Passes over recordings: ≈ 16');
  for (const [index, steps] of [1000, 2000, 625, 1250, 1875].entries()) {
    expect(buttons()[index].type).toBe('button');
    await act(async () => buttons()[index].click());
    expect(field('steps').valueAsNumber).toBe(steps);
  }
  expect(field('rank').value).toBe('64');
  await enter('steps', '500');
  expect(draft.steps).toBe(500);
  expect(host.textContent).toContain('Passes over recordings: ≈ 4');
  expect(host.querySelector('[aria-pressed="true"]')).toBeNull();
  expect(submit).not.toHaveBeenCalled();
});

it('disables only budget presets when tokens, window or score interval are unavailable', async () => {
  const unavailable = [false, false, true, true, true];
  await act(async () => render('en', false, 4, 0));
  expect(buttons().map(button => button.disabled)).toEqual(unavailable);
  await act(async () => buttons()[0].click());
  expect(draft.steps).toBe(1000);
  await act(async () => render());
  await enter('window', '');
  expect(buttons().map(button => button.disabled)).toEqual(unavailable);
  await enter('window', '512');
  await enter('score_every', '');
  expect(buttons().map(button => button.disabled)).toEqual(unavailable);
  await enter('score_every', '0');
  await enter('steps', '');
  expect(buttons().every(button => !button.disabled)).toBe(true);
  await act(async () => buttons()[2].click());
  expect(draft.steps).toBe(500);
});

it('keeps planning independent of LM presets and locks DiT preparation during training', async () => {
  const details = host.querySelector('details')!;
  await act(async () => details.querySelector('summary')!.click());
  expect(details.contains(field('plan_lm'))).toBe(true);
  expect(field('plan_lm').checked).toBe(false);
  expect(field('plan_depth')).toBeNull();
  expect(field('no_bass_patch')).toBeNull();
  await act(async () => field('plan_lm').click());
  expect(field('plan_depth').value).toBe('2');
  await enter('plan_depth', '');
  expect(field('plan_depth').getAttribute('aria-invalid')).toBe('true');
  await act(async () => field('plan_lm').click());
  expect(field('plan_depth')).toBeNull();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await act(async () => field('plan_lm').click());
  await enter('plan_depth', '3');
  await act(async () => buttons()[0].click());
  expect(draft).toMatchObject({ plan_lm: true, plan_depth: 3, depth: 2 });
  draft = { ...draft, target: 'dit' };
  await act(async () => render('ru'));
  expect(details.textContent).toContain('Составить план каждой записи с помощью LM');
  expect(details.textContent).toContain('Глубина планирования');
  expect(details.textContent).toContain('Отключить коррекцию баса MS2');
  await act(async () => field('no_bass_patch').click());
  expect(draft.no_bass_patch).toBe(true);
  await act(async () => render('ru', true));
  expect(details.querySelector('input:enabled')).toBeNull();
  expect(field('plan_depth').value).toBe('3');
  expect(field('no_bass_patch').checked).toBe(true);
});

it('removes the pause control when switching from recordings to prompts', async () => {
  const profile = { id: 'q4', label: 'Q4', ready: true, recipe: { trainer: 'flash-lm-train' } };
  vi.stubGlobal('fetch', async () => Response.json({ engine: 'hotstep', profiles: [profile] }));
  const tools = { ready: true, missing_bytes: 0 };
  const state = {
    card_trains: true, flash_trainer_ready: true,
    flash_limits: { max_seconds: 600, frames_per_second: 25, dit_min_frames: 8, recordings: { lm: tools, dit: tools } },
  } as TrainingState;
  await act(async () => root.render(
    <FlashTraining dataset={{ id: 'set', name: 'Takes', trigger: '', created_at: '', items: [] }}
      state={state} busy={false} language="en" card="" control="" primary="" labels={{ ...labels, start: 'Start' }}
      onStarted={vi.fn()} onError={vi.fn()} onRefresh={vi.fn()} />,
  ));
  await enter('pause_at', '250');
  await act(async () => buttons().find(button => button.textContent?.includes('Generate new songs'))!.click());
  expect(host.querySelector('input[required][type="checkbox"]')).not.toBeNull();
  expect(field('pause_at')).toBeNull();
  expect(host.textContent).not.toContain('Pause at step');
  await act(async () => buttons().find(button => button.textContent?.includes('My tracks'))!.click());
  expect(field('pause_at').value).toBe('250');
});

it('keeps the chosen pause visible and flags it when a preset shortens training', async () => {
  delete draft.pause_at;
  await act(async () => render('ru'));
  const details = host.querySelector('details')!;
  await act(async () => details.querySelector('summary')!.click());
  const pause = field('pause_at');
  expect(details.contains(pause)).toBe(true);
  expect(pause.value).toBe('0');
  expect(pause.labels![0].textContent).toBe('Пауза на шаге');
  expect(document.getElementById(pause.getAttribute('aria-describedby')!)?.textContent)
    .toBe('0 — без паузы. Тренер сохранит состояние и остановится. Продолжить можно из истории');
  await enter('pause_at', '1000');
  expect(pause.hasAttribute('aria-invalid')).toBe(false);
  await act(async () => buttons()[0].click());
  expect(pause.value).toBe('1000');
  expect(pause.max).toBe('999');
  expect(pause.getAttribute('aria-invalid')).toBe('true');
  await enter('pause_at', '');
  expect(draft.pause_at).toBeNaN();
  expect(pause.getAttribute('aria-invalid')).toBe('true');
  await enter('pause_at', '999');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  draft = { ...draft, target: 'dit' };
  await act(async () => render('en', true));
  expect(field('pause_at').disabled).toBe(true);
  expect(field('pause_at').value).toBe('999');
});

it('keeps advanced settings closed or open while disabled', async () => {
  const details = host.querySelector('details')!;
  const summary = host.querySelector('summary')!;
  await act(async () => render('en', true));
  expect(summary.getAttribute('aria-disabled')).toBe('true');
  expect(summary.tabIndex).toBe(-1);
  await act(async () => summary.click());
  expect(details.open).toBe(false);
  await act(async () => render());
  await act(async () => summary.click());
  expect(details.open).toBe(true);
  await act(async () => render('en', true));
  await act(async () => summary.click());
  expect(details.open).toBe(true);
});

it('shows only the selected adapter and target settings and ignores hidden errors', async () => {
  expect(adapter().value).toBe('LoRA');
  expect(field('lokr_dim')).toBeNull();
  await choose('LoKr');
  expect(draft.adapter_type).toBe('lokr');
  expect(field('lokr_dim').value).toBe('0');
  await enter('lokr_factor', '-1');
  expect(draft.lokr_factor).toBe(-1);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await enter('lokr_factor', '0');
  expect(field('lokr_factor').getAttribute('aria-invalid')).toBe('true');
  await choose('DoRA');
  expect(draft.adapter_type).toBe('dora');
  expect(field('lokr_factor')).toBeNull();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await enter('holdout', '4');
  expect(field('holdout').getAttribute('aria-invalid')).toBe('true');
  draft = { ...draft, target: 'dit' };
  await act(async () => render());
  expect(field('holdout')).toBeNull();
  expect(field('score_every')).toBeNull();
  expect(buttons()).toHaveLength(0);
  expect(host.textContent).not.toContain('Passes over recordings');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await enter('accum', '3');
  expect(draft.accum).toBe(3);
  await choose('LoRA');
  expect(draft.adapter_type).toBe('lora');
});

it('preserves zero, scientific notation and empty numeric edits, including stats and ABC', async () => {
  await act(async () => host.querySelector('summary')!.click());
  await enter('lr', '1e-4');
  await enter('stats_every', '10');
  expect(draft.stats_every).toBe(10);
  await enter('stats_every', '');
  expect(draft.stats_every).toBeNaN();
  expect(field('stats_every').value).toBe('');
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Check the highlighted fields');
  await enter('stats_every', '0');
  await enter('score_every', '1');
  expect(field('score_every').getAttribute('aria-invalid')).toBe('true');
  await enter('score_every', '0');
  await enter('score_window', '128');
  await enter('abc_dropout', '0');
  await enter('caption_filter', 'pop');
  await act(async () => field('soft').click());
  expect(draft).toMatchObject({ lr: 0.0001, stats_every: 0, score_every: 0, score_window: 128,
    abc_dropout: 0, soft: true, caption_filter: 'pop' });
  expect(field('abc_dropout').value).toBe('0');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('removes the native holdout limit only while no tracks match', async () => {
  await enter('holdout', '2');
  await act(async () => render('en', false, 0));
  expect(field('holdout').value).toBe('2');
  expect(field('holdout').hasAttribute('max')).toBe(false);
  expect(field('holdout').checkValidity()).toBe(true);
  expect(field('holdout').hasAttribute('aria-invalid')).toBe(false);
  expect(host.querySelector('[role="alert"]')).toBeNull();

  await act(async () => render('en', false, 2));
  expect(field('holdout').validity.rangeOverflow).toBe(true);
  expect(field('holdout').getAttribute('aria-invalid')).toBe('true');
});

it('localizes controls, disables edits and leaves missing tracks to the parent', async () => {
  await act(async () => render('ru', true, 0, 0));
  expect(adapter().getAttribute('aria-label')).toBe('Адаптер');
  expect(host.textContent).toContain('Сбалансированный');
  expect(host.textContent).not.toContain('Проходов по записям');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector('input:enabled, button:enabled')).toBeNull();
  await act(async () => render('sl'));
  expect(host.querySelector('summary')?.textContent).toBe('Napredno');
  expect(host.textContent).toContain('Uravnotežena');
  await enter('steps', '');
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Preverite označena polja');
});
