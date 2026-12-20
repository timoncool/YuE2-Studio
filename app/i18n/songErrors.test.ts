import { describe, expect, it } from 'vitest';
import { engineErrorText } from './engineErrors';
import { paidCopy, songErrorText } from './songErrors';

describe('engine process launch errors', () => {
  const actions = [
    ['engine_spawn_missing', 'Check that you extracted', 'Проверьте, что студия распакована'],
    ['engine_spawn_denied', 'Ask your administrator', 'Уточните у администратора'],
    ['engine_spawn_invalid', 'Check that the build matches', 'Проверьте, что сборка подходит'],
    ['engine_spawn_os', 'include it in your report', 'укажите его в отчёте'],
  ] as const;

  it.each(actions)('gives a recovery step for %s in English and Russian', (code, en, ru) => {
    expect(engineErrorText(code, 'en')).toContain(en);
    expect(engineErrorText(code, 'ru')).toContain(ru);
  });

  it.each(['en', 'ru', 'zh', 'ja', 'ko', 'pt', 'hu', 'de', 'sl'] as const)(
    'distinguishes all four reasons in %s without English fallback',
    (language) => {
      const reasons = actions.map(([code]) => {
        const reason = engineErrorText(code, language)?.split(/[.。]/)[0].trim();
        expect(reason).toBeTruthy();
        if (language !== 'en') {
          expect(reason).not.toBe(engineErrorText(code, 'en')?.split('.')[0].trim());
        }
        return reason;
      });
      expect(new Set(reasons).size).toBe(actions.length);
      expect(engineErrorText('engine_spawn_unknown', language)).toBeNull();
    },
  );
});

describe('Slovenian errors', () => {
  it('localizes known engine codes and returns null for missing or unknown codes', () => {
    expect(engineErrorText('device_missing', 'sl')).toContain('Pogon ni našel grafične kartice');
    expect(engineErrorText(undefined, 'sl')).toBeNull();
    expect(engineErrorText('no_such_code', 'sl')).toBeNull();
  });

  it('formats LoRA strength with one decimal and a decimal comma', () => {
    const failure = { code: 'score_unsingable_strength', params: { strength: 3 } };
    expect(songErrorText(failure, 'sl')).toContain('moč LoRA pri Kompoziciji je 3,0.');
  });

  it('describes local recovery of paid audio', () => {
    expect(songErrorText({ code: 'paid_audio_pending' }, 'sl')).toBe('Zvok prejet, še ni v knjižnici');
    expect(songErrorText({ code: 'paid_audio_in_memory' }, 'sl')).toBe('Samo v pomnilniku. Pred zaprtjem shranite WAV.');
    expect(paidCopy.sl.save).toBe('Shrani v knjižnico');
    expect(paidCopy.sl.discard).toBe('Dokončno izbrišem neshranjeni zvok?');
    expect(paidCopy.sl.failed).toBe('Lokalne kopije ni bilo mogoče shraniti');
  });

  it('keeps the exit meaning and code but omits the raw log line in summaries', () => {
    const failure = { code: 'lost_exited_at_line', params: { meaning: 'library', exit: '0xc0000135', line: 'load cublas64_13.dll' } };
    const reason = 'knjižnica pogona se ni naložila, izhodna koda 0xc0000135';
    const full = songErrorText(failure, 'sl');
    expect(full).toContain(reason);
    expect(full).toContain(failure.params.line);
    const summary = songErrorText(failure, 'sl', 'Napaka');
    expect(summary).toContain(reason);
    expect(summary).not.toContain(failure.params.line);
  });

  it('uses localized service summaries and preserves the fallback for unknown codes', () => {
    const failure = { code: 'engine_refused', params: { detail: 'raw detail' } };
    expect(songErrorText(failure, 'sl')).toBe('Pogon te pesmi ni sprejel.');
    const unknown = { code: 'no_such_code', message: 'raw words' };
    expect(songErrorText(unknown, 'sl')).toBe('raw words');
    expect(songErrorText(unknown, 'sl', 'Napaka')).toBe('Napaka');
  });
});

describe('songErrorText', () => {
  it('fills the fields into the template of the window language', () => {
    const failure = { message: 'English text', code: 'context_short', params: { tokens: 9700, context: 24576, can_last: 595, asked: 600 } };
    const ru = songErrorText(failure, 'ru');
    expect(ru).toContain('9700 из 24576');
    expect(ru).toContain('длиться 595 с');
    expect(ru).toContain('запрошено 600 с');
    expect(songErrorText(failure, 'ja')).toContain('595 秒');
  });

  it('shows the service text as it is without a code or a template', () => {
    expect(songErrorText({ message: 'raw words' }, 'ru')).toBe('raw words');
    expect(songErrorText({ message: 'raw words', code: 'no_such_code' }, 'ko')).toBe('raw words');
    expect(songErrorText(null, 'en')).toBe('');
  });

  it('names the Composition strength with one decimal in the window language', () => {
    const failure = (strength: number) => ({ message: 'x', code: 'score_unsingable_strength', params: { song: 1, problem: 'x', strength } });
    expect(songErrorText(failure(3), 'ru')).toBe('Партитура не написалась: сила LoRA на «Композиции» — 3,0. Попробуйте 1,0.');
    expect(songErrorText(failure(1.5), 'en')).toBe('The score could not be written: the LoRA strength on Composition is 1.5. Try 1.0.');
  });

  it('a song lost with the engine names what its exit means and its last line', () => {
    const lost = { message: 'x', code: 'lost_exited_at_line', params: { exit: '0xc0000135', meaning: 'library', line: 'load cublas64_13.dll' } };
    const ru = songErrorText(lost, 'ru');
    expect(ru).toContain('не загрузилась библиотека движка, код выхода 0xc0000135');
    expect(ru).toContain('load cublas64_13.dll');
    expect(songErrorText(lost, 'en')).toContain('a library of the engine did not load, exit code 0xc0000135');
    const bare = songErrorText({ message: 'x', code: 'lost_exited', params: { exit: '0x1', meaning: 'none' } }, 'en');
    expect(bare).toContain('(exit code 0x1)');
  });

  it('keeps a placeholder whose field did not come', () => {
    expect(songErrorText({ message: 'x', code: 'engine_fatal', params: {} }, 'en')).toBe('The engine stopped this song: {line}');
  });
});
