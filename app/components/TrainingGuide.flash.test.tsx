import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../context/I18nContext';
import { flashTrainingGuide } from '../i18n/flashTrainingGuide';
import { trainingGuide } from '../i18n/trainingGuide';
import { translations } from '../i18n/translations';
import { voiceTrainingGuide } from '../i18n/voiceTrainingGuide';
import { TrainingGuide } from './TrainingGuide';

let root: ReturnType<typeof createRoot>;
const checkedKey = 'studio.trainingGuide.checked';
const dialog = () => document.body.querySelector('[role="dialog"]')!;
const button = (label: string) =>
  [...dialog().querySelectorAll('button')].find(item => item.textContent === label)!;
const click = (label: string) => act(() => button(label).click());

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
});

afterEach(() => {
  act(() => root.unmount());
  for (const key of ['language', checkedKey, checkedKey + '.aceFlash']) localStorage.removeItem(key);
  vi.unstubAllGlobals();
});

it.each(['ru', 'en'] as const)('keeps separate guide progress in %s', language => {
  localStorage.setItem('language', language);
  const standard = trainingGuide[language];
  const flash = flashTrainingGuide[language];
  const index = standard.sections.findIndex(section => section.checklist);
  const oldItem = standard.sections[index].checklist![0];
  const newItem = flash.sections.find(section => section.checklist)!.checklist![0];
  const saved = JSON.stringify({ [`${index}.0`]: true });
  localStorage.setItem(checkedKey, saved);
  act(() => root.render(<I18nProvider><TrainingGuide onClose={vi.fn()} /></I18nProvider>));
  expect(dialog().textContent).toContain(standard.intro);
  click(standard.expandAll);
  expect(button(oldItem).querySelector('.line-through')).not.toBeNull();
  click('ACE Flash');
  expect(dialog().textContent).not.toContain(standard.intro);
  expect(dialog().textContent).toContain(flash.intro);
  expect(button(newItem)).toBeUndefined();
  click(standard.expandAll);
  expect(dialog().textContent).toContain(translations[language].trainingFillMissing);
  expect(dialog().textContent).toContain(flash.sections[0].steps![3]);
  expect(dialog().textContent).toContain(flash.sections[3].steps![2]);
  expect(button(newItem).querySelector('.line-through')).toBeNull();
  click(newItem);
  expect(localStorage.getItem(checkedKey)).toBe(saved);
  click(standard.collapseAll);
  click(standard.title);
  expect(button(oldItem).querySelector('.line-through')).not.toBeNull();
  click(oldItem);
  click('ACE Flash');
  expect(button(newItem)).toBeUndefined();
  click(standard.expandAll);
  expect(button(newItem).querySelector('.line-through')).not.toBeNull();
  click(standard.title);
  expect(button(oldItem).querySelector('.line-through')).toBeNull();
});

it('leaves an explicitly supplied guide alone', () => {
  const guide = voiceTrainingGuide.en;
  act(() => root.render(
    <I18nProvider><TrainingGuide guide={guide} id="voice" onClose={vi.fn()} /></I18nProvider>,
  ));
  expect(dialog().getAttribute('aria-label')).toBe(guide.title);
  expect(button('ACE Flash')).toBeUndefined();
  click(guide.expandAll);
  for (const section of guide.sections) expect(button(section.title)).toBeDefined();
});

it.each(['en', 'ru', 'de', 'pt', 'hu', 'zh', 'ja', 'ko', 'sl'] as const)(
  'explains training and applying the adapter in %s',
  language => {
    const { sections } = flashTrainingGuide[language];
    const [setup, target, checks, training, apply, help] = sections;
    expect(setup.steps![0]).toMatch(/ACE Music V1 Flash · HOT-Step.*NVIDIA.*CUDA|ACE Music V1 Flash · HOT-Step.*CUDA.*NVIDIA/);
    expect(setup.steps![1]).toContain('600');
    expect(setup.steps![3]).toContain(translations[language].trainingFillMissing);
    expect(setup.steps![3]).toContain('ASR');
    expect(target.steps![0]).toMatch(/LM.*DiT/);
    expect(target.steps![1]).toMatch(/LM.*25.*512.*20[.,]48/);
    expect(target.steps![2]).toMatch(/LM.*0.*1/);
    expect(checks.checklist!.length).toBeGreaterThan(0);
    expect(training.steps![1]).toContain('LoRA');
    expect(training.steps![2]).toContain('CUDA');
    expect(training.steps![2]).toContain('GPU');
    expect(apply.steps![0]).toContain('HOT-Step Flash');
    expect(apply.steps![1]).toMatch(/LM.*DiT/);
    expect(help.list).toHaveLength(2);
    if (language !== 'en') sections.forEach((section, index) => {
      const source = flashTrainingGuide.en.sections[index];
      expect(section.title).not.toBe(source.title);
      section.steps?.forEach(step => expect(source.steps).not.toContain(step));
    });
  },
);
