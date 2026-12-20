import type { Language } from './translations';

type Text = {
  open: string; smaller: string; larger: string; reset: string; help: string; characters: string;
};

export const textEditorStrings: Record<Language | 'sl', Text> = {
  sl: {
    open: 'Odpri celozaslonski urejevalnik', smaller: 'Pomanjšaj pisavo', larger: 'Povečaj pisavo',
    reset: 'Ponastavi velikost pisave', characters: 'znakov',
    help: 'Kolešček miške: velikost pisave · Shift + kolešček: drsenje · Esc: zapri',
  },
  en: {
    open: 'Open full screen editor', smaller: 'Decrease text size', larger: 'Increase text size',
    reset: 'Reset text size', characters: 'Characters',
    help: 'Wheel to resize text · Shift + wheel to scroll · Esc to close',
  },
  ru: {
    open: 'Развернуть редактор на весь экран', smaller: 'Уменьшить шрифт', larger: 'Увеличить шрифт',
    reset: 'Сбросить размер шрифта', characters: 'Символов',
    help: 'Колесо — размер шрифта · Shift + колесо — прокрутка · Esc — закрыть',
  },
  de: {
    open: 'Vollbildeditor öffnen', smaller: 'Schrift verkleinern', larger: 'Schrift vergrößern',
    reset: 'Schriftgröße zurücksetzen', characters: 'Zeichen',
    help: 'Mausrad: Schriftgröße ändern · Umschalt + Mausrad: scrollen · Esc: schließen',
  },
  zh: {
    open: '打开全屏编辑器', smaller: '缩小字号', larger: '放大字号',
    reset: '重置字号', characters: '字符数',
    help: '滚轮调整字号 · Shift + 滚轮滚动文本 · Esc 关闭',
  },
  ja: {
    open: '全画面エディターを開く', smaller: '文字を小さくする', larger: '文字を大きくする',
    reset: '文字サイズをリセット', characters: '文字数',
    help: 'ホイールで文字サイズを変更 · Shift + ホイールでスクロール · Esc で閉じる',
  },
  ko: {
    open: '전체 화면 편집기 열기', smaller: '글자 작게', larger: '글자 크게',
    reset: '글자 크기 초기화', characters: '글자 수',
    help: '휠로 글자 크기 조절 · Shift + 휠로 스크롤 · Esc로 닫기',
  },
  pt: {
    open: 'Abrir editor em tela cheia', smaller: 'Diminuir texto', larger: 'Aumentar texto',
    reset: 'Redefinir tamanho do texto', characters: 'Caracteres',
    help: 'Roda do mouse: tamanho do texto · Shift + roda: rolar · Esc: fechar',
  },
  hu: {
    open: 'Teljes képernyős szerkesztő megnyitása', smaller: 'Betűméret csökkentése', larger: 'Betűméret növelése',
    reset: 'Betűméret visszaállítása', characters: 'Karakterek',
    help: 'Görgő: betűméret · Shift + görgő: görgetés · Esc: bezárás',
  },
};
