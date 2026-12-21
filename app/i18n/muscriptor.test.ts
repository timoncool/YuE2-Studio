import { describe, expect, it } from 'vitest';
import { muscriptorInstruments, muscriptorStrings } from './muscriptor';

const protocol = [
  'acoustic_piano', 'electric_piano', 'chromatic_percussion', 'organ',
  'acoustic_guitar', 'clean_electric_guitar', 'distorted_electric_guitar',
  'acoustic_bass', 'electric_bass', 'violin', 'viola', 'cello', 'contrabass',
  'orchestral_harp', 'timpani', 'string_ensemble', 'synth_strings', 'voice',
  'orchestra_hit', 'trumpet', 'trombone', 'tuba', 'french_horn', 'brass_section',
  'soprano_and_alto_sax', 'tenor_sax', 'baritone_sax', 'oboe', 'english_horn',
  'bassoon', 'clarinet', 'flutes', 'synth_lead', 'synth_pad', 'drums',
];

describe('MuScriptor transcription settings', () => {
  it('preserves the ordered protocol without duplicate IDs', () => {
    expect(muscriptorInstruments).toEqual(protocol);
    expect(new Set(muscriptorInstruments).size).toBe(35);
  });

  it('provides every control and distinct instrument names in all nine languages', () => {
    const fields = [
      'advanced', 'instruments', 'all', 'maxTokens', 'sampling', 'temperature',
      'guidance', 'batchSize', 'beams', 'prelude', 'seed', 'beamHint', 'batchHint', 'names',
    ];
    expect(Object.keys(muscriptorStrings).sort()).toEqual(['de', 'en', 'hu', 'ja', 'ko', 'pt', 'ru', 'sl', 'zh']);
    for (const [language, strings] of Object.entries(muscriptorStrings)) {
      expect(Object.keys(strings).sort(), language).toEqual([...fields].sort());
      const { names, ...controls } = strings;
      for (const [key, label] of Object.entries(controls)) {
        expect(label.trim(), language + ':' + key).not.toBe('');
      }
      expect(Object.keys(names).sort(), language).toEqual([...protocol].sort());
      const labels = muscriptorInstruments.map(id => {
        const label = names[id].trim();
        expect(label, language + ':' + id).not.toBe('');
        expect(protocol, language).not.toContain(label);
        return label.toLowerCase();
      });
      expect(new Set(labels).size, language).toBe(protocol.length);
    }
  });

  it('distinguishes instrument families and playing sounds in English and Russian', () => {
    expect(muscriptorStrings.en.names).toMatchObject({
      acoustic_piano: 'Acoustic piano', electric_piano: 'Electric piano',
      acoustic_guitar: 'Acoustic guitar', clean_electric_guitar: 'Clean electric guitar',
      distorted_electric_guitar: 'Distorted electric guitar',
      acoustic_bass: 'Acoustic bass', electric_bass: 'Electric bass',
      chromatic_percussion: 'Chromatic percussion', drums: 'Drums',
      soprano_and_alto_sax: 'Soprano and alto saxophones',
      tenor_sax: 'Tenor saxophone', baritone_sax: 'Baritone saxophone',
      voice: 'Voice', synth_strings: 'Synth strings',
    });
    expect(muscriptorStrings.ru.names).toMatchObject({
      acoustic_piano: 'Акустическое фортепиано', electric_piano: 'Электропиано',
      acoustic_guitar: 'Акустическая гитара', clean_electric_guitar: 'Электрогитара с чистым звуком',
      distorted_electric_guitar: 'Электрогитара с перегрузом',
      acoustic_bass: 'Акустическая бас-гитара', electric_bass: 'Электрическая бас-гитара',
      chromatic_percussion: 'Хроматические ударные', drums: 'Ударная установка',
      soprano_and_alto_sax: 'Саксофоны сопрано и альт',
      tenor_sax: 'Тенор-саксофон', baritone_sax: 'Баритон-саксофон',
      voice: 'Голос', synth_strings: 'Синтезированные струнные',
    });
  });

  it('explains beam and batch restrictions in English and Russian', () => {
    const { en, ru } = muscriptorStrings;
    expect(en.beamHint).toMatch(/multiple beams.*batch size to 1.*turn off sampling.*guidance to 1/);
    expect(en.prelude).toBe('Carry sustained notes across chunks');
    expect(en.batchHint).toBe('For batch sizes above 1, turn off sustained notes across chunks.');
    expect(ru.beamHint).toMatch(/нескольких лучей.*размер пакета 1.*отключите случайную выборку.*силу направляющего сигнала на 1/);
    expect(ru.prelude).toBe('Продолжать звучащие ноты между фрагментами');
    expect(ru.batchHint).toBe('При размере пакета больше 1 отключите продолжение нот между фрагментами');
  });
});
