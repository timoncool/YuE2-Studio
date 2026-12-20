import type { Language } from './translations';

export const songIdStrings: Record<Language | 'sl', { copy: string; manual: string }> = {
  en: { copy: 'Copy song ID', manual: 'Select the ID and copy it manually.' },
  de: { copy: 'Song-ID kopieren', manual: 'Markiere die ID und kopiere sie manuell.' },
  sl: { copy: 'Kopiraj ID pesmi', manual: 'Označite ID in ga kopirajte ročno.' },
  ru: { copy: 'Скопировать ID песни', manual: 'Выделите ID и скопируйте вручную.' },
  zh: { copy: '复制歌曲 ID', manual: '请选择 ID 并手动复制。' },
  ja: { copy: '曲の ID をコピー', manual: 'ID を選択して手動でコピーしてください。' },
  ko: { copy: '곡 ID 복사', manual: 'ID를 선택하여 직접 복사하세요.' },
  pt: { copy: 'Copiar ID da música', manual: 'Selecione o ID e copie-o manualmente.' },
  hu: { copy: 'Dalazonosító másolása', manual: 'Jelöld ki az azonosítót, és másold ki kézzel.' },
};

/** The headings that group a song's menu: what changes its sound, what turns it into notes, what makes it again. */
export const songMenuStrings: Record<Language | 'sl', { sound: string; notes: string; again: string; score: string }> = {
  en: { sound: 'Change the sound', notes: 'Notes', again: 'Make again', score: 'Score' },
  de: { sound: 'Klang ändern', notes: 'Noten', again: 'Erneut erstellen', score: 'Partitur' },
  sl: { sound: 'Spremeni zvok', notes: 'Note', again: 'Ustvari znova', score: 'Notni zapis' },
  ru: { sound: 'Изменить звук', notes: 'Ноты', again: 'Ещё раз', score: 'Партитура' },
  zh: { sound: '修改声音', notes: '乐谱', again: '再来一次', score: '乐谱' },
  ja: { sound: '音を変える', notes: '楽譜', again: 'もう一度', score: '楽譜' },
  ko: { sound: '소리 바꾸기', notes: '악보', again: '다시 만들기', score: '악보' },
  pt: { sound: 'Mudar o som', notes: 'Partitura', again: 'Fazer de novo', score: 'Partitura' },
  hu: { sound: 'Hangzás módosítása', notes: 'Hangjegyek', again: 'Újra elkészítés', score: 'Kotta' },
};

export const reuseSeedStrings: Record<Language | 'sl', { same: string; random: string; single: string; armed: string }> = {
  en: { same: 'Reuse settings (same seed)', random: 'Reuse Prompt (random seed)', single: 'Reset to one track', armed: 'Continuous generation armed' },
  de: { same: 'Einstellungen übernehmen (gleicher Seed)', random: 'Prompt wiederverwenden (zufälliger Seed)', single: 'Auf einen Titel zurücksetzen', armed: 'Dauergenerierung aktiviert' },
  sl: { same: 'Prevzemi nastavitve (isto seme)', random: 'Znova uporabi poziv (naključno seme)', single: 'Ponastavi na en posnetek', armed: 'Neprekinjeno ustvarjanje vklopljeno' },
  ru: { same: 'Повторить настройки (тот же seed)', random: 'Повторить запрос (случайный seed)', single: 'Вернуть один трек', armed: 'Непрерывная генерация включена' },
  zh: { same: '复用设置（相同种子）', random: '重用提示词（随机种子）', single: '重置为一首', armed: '已启用连续生成' },
  ja: { same: '設定を再利用（同じシード）', random: 'プロンプト再利用（ランダムシード）', single: '1 曲に戻す', armed: '連続生成を有効化' },
  ko: { same: '설정 재사용 (같은 시드)', random: '프롬프트 재사용 (무작위 시드)', single: '한 곡으로 재설정', armed: '연속 생성 활성화' },
  pt: { same: 'Reutilizar ajustes (mesma seed)', random: 'Reutilizar prompt (seed aleatória)', single: 'Repor uma faixa', armed: 'Geração contínua ativada' },
  hu: { same: 'Beállítások átvétele (azonos seed)', random: 'Prompt újrahasználata (véletlen seed)', single: 'Visszaállítás egy számra', armed: 'Folyamatos generálás bekapcsolva' },
};
