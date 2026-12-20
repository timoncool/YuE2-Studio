import { describe, expect, it } from 'vitest';
import { engineCardText } from './engineCards';
import {
  catalogueActions, componentCatalogueStrings, engineCardStrings, enginePageStrings,
  modelPageLabels, showUnsupportedEngines,
} from './enginePage';
import { enginePauseStrings } from './enginePause';
import { nativeModelSetStrings } from './nativeModelSet';

function checkTranslation(en: unknown, sl: unknown, path: string) {
  expect(typeof sl, path).toBe(typeof en);
  if (typeof en === 'function' && typeof sl === 'function') {
    checkTranslation(en(17, 'sample'), sl(17, 'sample'), path);
  } else if (typeof en === 'string' && typeof sl === 'string') {
    expect(sl.trim(), path).not.toBe('');
    expect(sl.trim(), path).not.toBe(en.trim());
    expect(sl.match(/\{\w+\}/g), path).toEqual(en.match(/\{\w+\}/g));
  } else {
    const original = en as Record<string, unknown>;
    const translated = sl as Record<string, unknown>;
    if (Array.isArray(en)) expect(sl, path).toHaveLength(en.length);
    expect(Object.keys(translated).sort(), path).toEqual(Object.keys(original).sort());
    for (const key of Object.keys(original)) {
      checkTranslation(original[key], translated[key], `${path}.${key}`);
    }
  }
}

describe('Slovenian models and engines', () => {
  it('translates every label, tuple entry and engine description with matching placeholders', () => {
    const tables = {
      engineCardText, enginePauseStrings, nativeModelSetStrings, catalogueActions, modelPageLabels,
      showUnsupportedEngines, componentCatalogueStrings, engineCardStrings, enginePageStrings,
    };
    for (const [name, table] of Object.entries(tables)) {
      checkTranslation(table.en, table.sl, name);
    }
    expect(enginePageStrings.sl[0]).toBe('Modeli in pogoni');
    expect(enginePauseStrings.sl.resume).toBe('Naloži pogon');
    expect(modelPageLabels.sl.noEngineDetails).toBe('Ni podatkov o pogonu.');
  });

  it('reports catalogue details and explains when the saved list remains in use', () => {
    const catalogue = componentCatalogueStrings.sl;
    expect(catalogue.list(42, '20. 12. 2026')).toBe('Katalog komponent št. 42 z dne 20. 12. 2026');
    expect(catalogue.checked('danes')).toBe('preverjeno: danes');
    expect(catalogue.failed('napaka povezave')).toBe(
      'Novejšega seznama ni bilo mogoče preveriti: napaka povezave. Uporablja se shranjeni seznam.',
    );
    expect(engineCardStrings.sl.offline).toContain('spletno mesto se ni odzvalo. Uporablja se shranjeni seznam.');
    expect(engineCardText.sl.catalogueUnreachable).toContain('Uporablja se shranjeni seznam.');
    expect(engineCardText.sl.catalogueRejected).toContain('Uporablja se shranjeni seznam.');
  });

  it('keeps model names, memory requirements and download sizes', () => {
    const model = nativeModelSetStrings.sl;
    expect(model.fromVram('8')).toBe('od 8 GB grafičnega pomnilnika');
    expect(model.download('YuE2', '12')).toBe('Prenesi YuE2 – 12 GB');
    expect(model.downloadSize('12')).toBe('Prenesi · 12 GB');
    expect(model.of('3', '12')).toBe('3 od 12 GB');
    expect(model.removeSet('YuE2')).toContain('YuE2');
    expect(model.removeSetConfirm('YuE2')).toContain('YuE2');
  });
});
