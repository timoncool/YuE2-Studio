import type { Language } from './translations';

type Stem = 'ac_guitar' | 'e_guitar' | 'wind' | 'pitched_perc' | 'keys' | 'sitar' | 'sfx' | 'strings';

export const deformerStems = {
  en: {
    ac_guitar: 'Acoustic guitar', e_guitar: 'Electric guitar', wind: 'Wind instruments',
    pitched_perc: 'Pitched percussion', keys: 'Keyboards', sitar: 'Sitar', sfx: 'Sound effects', strings: 'Strings',
  },
  ru: {
    ac_guitar: 'Акустическая гитара', e_guitar: 'Электрогитара', wind: 'Духовые',
    pitched_perc: 'Мелодическая перкуссия', keys: 'Клавишные', sitar: 'Ситар', sfx: 'Звуковые эффекты', strings: 'Струнные',
  },
  zh: {
    ac_guitar: '原声吉他', e_guitar: '电吉他', wind: '管乐器',
    pitched_perc: '有音高打击乐器', keys: '键盘乐器', sitar: '西塔琴', sfx: '音效', strings: '弦乐',
  },
  ja: {
    ac_guitar: 'アコースティックギター', e_guitar: 'エレキギター', wind: '管楽器',
    pitched_perc: '有音程打楽器', keys: 'キーボード', sitar: 'シタール', sfx: '効果音', strings: 'ストリングス',
  },
  ko: {
    ac_guitar: '어쿠스틱 기타', e_guitar: '일렉트릭 기타', wind: '관악기',
    pitched_perc: '유율 타악기', keys: '건반악기', sitar: '시타르', sfx: '효과음', strings: '현악기',
  },
  pt: {
    ac_guitar: 'Guitarra acústica', e_guitar: 'Guitarra elétrica', wind: 'Sopros',
    pitched_perc: 'Percussão afinada', keys: 'Teclados', sitar: 'Sitar', sfx: 'Efeitos sonoros', strings: 'Cordas',
  },
  hu: {
    ac_guitar: 'Akusztikus gitár', e_guitar: 'Elektromos gitár', wind: 'Fúvósok',
    pitched_perc: 'Hangolt ütőhangszerek', keys: 'Billentyűsök', sitar: 'Szitár', sfx: 'Hangeffektek', strings: 'Vonósok',
  },
  de: {
    ac_guitar: 'Akustikgitarre', e_guitar: 'E-Gitarre', wind: 'Blasinstrumente',
    pitched_perc: 'Gestimmte Schlaginstrumente', keys: 'Keyboards', sitar: 'Sitar', sfx: 'Klangeffekte', strings: 'Streicher',
  },
  sl: {
    ac_guitar: 'Akustična kitara', e_guitar: 'Električna kitara', wind: 'Pihala in trobila',
    pitched_perc: 'Uglašena tolkala', keys: 'Tipke', sitar: 'Sitar', sfx: 'Zvočni učinki', strings: 'Godala',
  },
} satisfies Record<Language | 'sl', Record<Stem, string>>;

export function deformerStemStrings(language: keyof typeof deformerStems) {
  return Object.fromEntries(
    Object.entries(deformerStems[language]).map(([id, label]) => [`stem_${id}`, label]),
  ) as Record<`stem_${Stem}`, string>;
}
