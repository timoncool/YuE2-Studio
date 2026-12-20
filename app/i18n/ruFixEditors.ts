import type { Language } from './translations';

type EditorStrings = {
  midiEdOpenFailed: string;
  midiEdSaveFailed: string;
  midiEdCoverTrackOpenFailed: string;
};

export const ruFixEditorStrings: Record<Language | 'sl', EditorStrings> = {
  ru: {
    midiEdOpenFailed: 'Не удалось открыть проект в MIDI-редакторе.',
    midiEdSaveFailed: 'Не удалось сохранить проект из MIDI-редактора.',
    midiEdCoverTrackOpenFailed: 'MIDI сохранён, но не удалось загрузить трек для создания кавера.',
  },
  de: {
    midiEdOpenFailed: 'Das Projekt konnte nicht im MIDI-Editor geöffnet werden.',
    midiEdSaveFailed: 'Das Projekt konnte nicht aus dem MIDI-Editor gespeichert werden.',
    midiEdCoverTrackOpenFailed: 'Das MIDI wurde gespeichert, aber der Track konnte nicht für das Cover geladen werden.',
  },
  sl: {
    midiEdOpenFailed: 'Projekta ni bilo mogoče odpreti v urejevalniku MIDI.',
    midiEdSaveFailed: 'Projekta ni bilo mogoče shraniti iz urejevalnika MIDI.',
    midiEdCoverTrackOpenFailed: 'MIDI je bil shranjen, posnetka pa ni bilo mogoče naložiti za priredbo.',
  },
  en: {
    midiEdOpenFailed: 'Could not open the project in the MIDI editor.',
    midiEdSaveFailed: 'Could not save the project from the MIDI editor.',
    midiEdCoverTrackOpenFailed: 'MIDI was saved, but the track could not be loaded to create a cover.',
  },
  zh: {
    midiEdOpenFailed: '无法在 MIDI 编辑器中打开项目。',
    midiEdSaveFailed: '无法从 MIDI 编辑器保存项目。',
    midiEdCoverTrackOpenFailed: 'MIDI 已保存，但无法加载音轨以制作翻唱。',
  },
  ja: {
    midiEdOpenFailed: 'MIDI エディターでプロジェクトを開けませんでした。',
    midiEdSaveFailed: 'MIDI エディターからプロジェクトを保存できませんでした。',
    midiEdCoverTrackOpenFailed: 'MIDI は保存されましたが、カバー作成用のトラックを読み込めませんでした。',
  },
  ko: {
    midiEdOpenFailed: 'MIDI 편집기에서 프로젝트를 열 수 없습니다.',
    midiEdSaveFailed: 'MIDI 편집기에서 프로젝트를 저장할 수 없습니다.',
    midiEdCoverTrackOpenFailed: 'MIDI는 저장되었지만 커버를 만들 트랙을 불러오지 못했습니다.',
  },
  pt: {
    midiEdOpenFailed: 'Não foi possível abrir o projeto no editor MIDI.',
    midiEdSaveFailed: 'Não foi possível salvar o projeto a partir do editor MIDI.',
    midiEdCoverTrackOpenFailed: 'O MIDI foi salvo, mas não foi possível carregar a faixa para criar um cover.',
  },
  hu: {
    midiEdOpenFailed: 'Nem sikerült megnyitni a projektet a MIDI-szerkesztőben.',
    midiEdSaveFailed: 'Nem sikerült menteni a projektet a MIDI-szerkesztőből.',
    midiEdCoverTrackOpenFailed: 'A MIDI mentve, de nem sikerült betölteni a sávot a feldolgozáshoz.',
  },
};
