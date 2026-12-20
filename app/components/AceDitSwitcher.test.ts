import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { aceStrings } from '../i18n/ace';
import { acePt } from '../i18n/acePt';
import { de } from '../i18n/de';
import { sl } from '../i18n/sl';
import { splitDit } from './AceDitSwitcher';

it('reads the variant and the quantisation of every catalogue DiT name, as ACE-Step Studio groups them', () => {
  expect(splitDit('acestep-v15-xl-turbo-Q8_0.gguf')).toEqual({ variant: 'xl-turbo', quant: 'q8' });
  expect(splitDit('acestep-v15-base-Q4_K_M.gguf')).toEqual({ variant: 'base', quant: 'q4' });
  expect(splitDit('acestep-v15-turbo-shift3-Q6_K.gguf')).toEqual({ variant: 'turbo-shift3', quant: 'q6' });
  expect(splitDit('acestep-v15-merge-sft-turbo-xl-ta-0.3-MXFP4.gguf')).toEqual({ variant: 'merge-sft-turbo-xl-ta-0.3', quant: 'mxfp4' });
  expect(splitDit('acestep_1.5_xl_turbo_regrind_v1-Q5_K_M.gguf')).toEqual({ variant: 'xl-turbo-regrind', quant: 'q5' });
});

it('keeps Regrind author and step count but not license terms in all nine hints', () => {
  const locales = Object.entries({ ...aceStrings, pt: acePt, de, sl });
  expect(locales).toHaveLength(9);
  for (const [locale, strings] of locales) {
    const hint = strings['aceVariantHint_xl-turbo-regrind'];
    expect(hint, locale).toContain('mdmachine');
    expect(hint, locale).toContain('8');
    expect(hint, locale).not.toMatch(/CC BY/i);
  }
});

it('links the Regrind weights to their license in the README', () => {
  const readme = readFileSync('../README.md', 'utf8');
  const entry = readme.split('### Model licenses')[1].split('\n').find(line =>
    line.includes('[ACE-Step XL Regrind V1](https://huggingface.co/mdmachine/ACEStep-XL-Regrind-V1)'));
  expect(entry).toContain('weights under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)');
});
