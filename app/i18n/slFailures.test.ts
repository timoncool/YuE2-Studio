import { describe, expect, it } from 'vitest';
import { createFailureStrings } from './createFailures';
import { errorNoteStrings } from './errorNote';
import { failureStrings } from './failures';
import { serviceErrorStrings } from './ruFixServiceErrors';

describe('Slovenian failures and recovery actions', () => {
  const catalogues = { createFailureStrings, errorNoteStrings, failureStrings, serviceErrorStrings };

  for (const [name, catalogue] of Object.entries(catalogues)) {
    it(name + ' covers every English key and preserves placeholders', () => {
      const sl: Record<string, string> = catalogue.sl;
      expect(Object.keys(sl).sort()).toEqual(Object.keys(catalogue.en).sort());
      for (const [key, english] of Object.entries(catalogue.en)) {
        expect(sl[key].trim(), key).not.toBe('');
        const placeholders = /\{[^{}]+\}/g;
        expect(sl[key].match(placeholders)?.sort(), key).toEqual(english.match(placeholders)?.sort());
      }
    });
  }

  it('shows Slovenian action failures, service reasons and retry text', () => {
    expect(createFailureStrings.sl.planAce).toBe('Pesmi ni bilo mogoče načrtovati');
    expect(failureStrings.sl.trainingComponents).toBe('Komponent za treniranje ni bilo mogoče prenesti');
    expect(serviceErrorStrings.sl.failureReason_httpStatus).toBe('Storitev je odgovorila s stanjem {status}.');
    expect(serviceErrorStrings.sl.card_busy_training).toBe(
      'Grafično kartico zaseda treniranje. Poskusite znova, ko se treniranje konča ali je ustavljeno.',
    );
    expect(errorNoteStrings.sl.retry).toBe('Poskusi znova');
  });
});
