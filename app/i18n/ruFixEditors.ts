import type { Language } from './translations';

type EditorStrings = {
  midiEdOpenFailed: string;
  midiEdSaveFailed: string;
};

export const ruFixEditorStrings: Record<Language, EditorStrings> = {
  ru: {
    midiEdOpenFailed: 'Не удалось открыть проект в MIDI-редакторе.',
    midiEdSaveFailed: 'Не удалось сохранить проект из MIDI-редактора.',
  },
  en: {
    midiEdOpenFailed: 'Could not open the project in the MIDI editor.',
    midiEdSaveFailed: 'Could not save the project from the MIDI editor.',
  },
  zh: {
    midiEdOpenFailed: '无法在 MIDI 编辑器中打开项目。',
    midiEdSaveFailed: '无法从 MIDI 编辑器保存项目。',
  },
  ja: {
    midiEdOpenFailed: 'MIDI エディターでプロジェクトを開けませんでした。',
    midiEdSaveFailed: 'MIDI エディターからプロジェクトを保存できませんでした。',
  },
  ko: {
    midiEdOpenFailed: 'MIDI 편집기에서 프로젝트를 열 수 없습니다.',
    midiEdSaveFailed: 'MIDI 편집기에서 프로젝트를 저장할 수 없습니다.',
  },
  pt: {
    midiEdOpenFailed: 'Não foi possível abrir o projeto no editor MIDI.',
    midiEdSaveFailed: 'Não foi possível salvar o projeto a partir do editor MIDI.',
  },
};
