import type { Language } from './translations';

const en = {
  description: 'For tracks from MP3: removes compression artefacts. It does not fill the gaps left by stem separation. The result is a new track next to the original.',
  modelHint: 'For compressed MP3',
  stemTitle: (name: string) => `This is a stem: ${name}`,
  stemTitleNoName: 'This is a stem',
  stemText: 'Restoration will not fill the gaps separation left and can make the sound worse.',
  stemAdvice: 'If the song was an MP3, restore it and separate it again.',
  chooseSource: 'Choose the original song',
};

export const restoreToolStrings: Record<Language, typeof en> = {
  en,
  ru: {
    description: 'Для треков из MP3: убирает призвуки сжатия. Провалы после разделения на стемы не заполняет. Результат — новый трек рядом с исходным.',
    modelHint: 'Для сжатых MP3',
    stemTitle: (name) => `Выбран стем: ${name}`,
    stemTitleNoName: 'Выбран стем',
    stemText: 'Восстановление не заполнит провалы после разделения и может сделать звук хуже.',
    stemAdvice: 'Если песня была в MP3, восстановите её и разделите заново.',
    chooseSource: 'Выбрать исходную песню',
  },
  zh: {
    description: '适用于 MP3 曲目：去除压缩痕迹。不会填补分轨分离留下的空缺。结果作为新曲目放在原曲旁边。',
    modelHint: '适用于压缩的 MP3',
    stemTitle: (name) => `这是分轨：${name}`,
    stemTitleNoName: '这是分轨',
    stemText: '修复不会填补分离留下的空缺，还可能让声音变差。',
    stemAdvice: '如果歌曲原本是 MP3，请先修复原曲再重新分离。',
    chooseSource: '选择原曲',
  },
  ja: {
    description: 'MP3 のトラック向け：圧縮によるアーティファクトを取り除きます。ステム分離で抜けた部分は埋めません。結果は新しいトラックとして元トラックの隣に入ります。',
    modelHint: '圧縮された MP3 向け',
    stemTitle: (name) => `ステムです：${name}`,
    stemTitleNoName: 'ステムです',
    stemText: '復元しても分離で抜けた部分は埋まらず、音が悪くなることがあります。',
    stemAdvice: '曲が MP3 だった場合は、元の曲を復元してからもう一度分離してください。',
    chooseSource: '元の曲を選ぶ',
  },
  ko: {
    description: 'MP3 트랙용: 압축 잡음을 없앱니다. 스템 분리로 생긴 빈 부분은 채우지 않습니다. 결과는 원본 옆에 새 트랙으로 들어갑니다.',
    modelHint: '압축된 MP3용',
    stemTitle: (name) => `스템입니다: ${name}`,
    stemTitleNoName: '스템입니다',
    stemText: '복원해도 분리로 생긴 빈 부분은 채워지지 않고 소리가 더 나빠질 수 있습니다.',
    stemAdvice: '곡이 MP3였다면 원곡을 복원한 뒤 다시 분리하세요.',
    chooseSource: '원곡 선택',
  },
  pt: {
    description: 'Para faixas de MP3: remove os artefactos da compressão. Não preenche as falhas deixadas pela separação em pistas. O resultado é uma faixa nova ao lado da original.',
    modelHint: 'Para MP3 comprimido',
    stemTitle: (name) => `Isto é uma pista separada: ${name}`,
    stemTitleNoName: 'Isto é uma pista separada',
    stemText: 'O restauro não preenche as falhas deixadas pela separação e pode piorar o som.',
    stemAdvice: 'Se a música era um MP3, restaure-a e separe-a de novo.',
    chooseSource: 'Escolher a música original',
  },
  hu: {
    description: 'MP3-ból származó sávokhoz: eltávolítja a tömörítési hibákat. A szétválasztás után maradt hiányokat nem pótolja. Az eredmény új sávként kerül az eredeti mellé.',
    modelHint: 'Tömörített MP3-hoz',
    stemTitle: name => `Ez külön sáv: ${name}`,
    stemTitleNoName: 'Ez külön sáv',
    stemText: 'A helyreállítás nem pótolja a szétválasztás után maradt hiányokat, és ronthat is a hangzáson.',
    stemAdvice: 'Ha a dal MP3 volt, állítsd helyre, majd válaszd szét újra.',
    chooseSource: 'Válaszd ki az eredeti dalt',
  },
};
