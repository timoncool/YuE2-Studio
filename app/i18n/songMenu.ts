import type { Language } from './translations';

/** The headings that group a song's menu: what changes its sound, what turns it into notes, what makes it again. */
export const songMenuStrings: Record<Language, { sound: string; notes: string; again: string; score: string }> = {
  en: { sound: 'Change the sound', notes: 'Notes', again: 'Make again', score: 'Score' },
  de: { sound: 'Klang ändern', notes: 'Noten', again: 'Erneut erstellen', score: 'Partitur' },
  ru: { sound: 'Изменить звук', notes: 'Ноты', again: 'Ещё раз', score: 'Партитура' },
  zh: { sound: '修改声音', notes: '乐谱', again: '再来一次', score: '乐谱' },
  ja: { sound: '音を変える', notes: '楽譜', again: 'もう一度', score: '楽譜' },
  ko: { sound: '소리 바꾸기', notes: '악보', again: '다시 만들기', score: '악보' },
  pt: { sound: 'Mudar o som', notes: 'Partitura', again: 'Fazer de novo', score: 'Partitura' },
  hu: { sound: 'Hangzás módosítása', notes: 'Hangjegyek', again: 'Újra elkészítés', score: 'Kotta' },
};

export const reuseSeedStrings: Record<Language, { same: string; random: string; single: string; armed: string }> = {
  en: { same: 'Reuse Prompt (same seed)', random: 'Reuse Prompt (random seed)', single: 'Reset to one track', armed: 'Continuous generation armed' },
  de: { same: 'Prompt wiederverwenden (gleicher Seed)', random: 'Prompt wiederverwenden (zufälliger Seed)', single: 'Auf einen Titel zurücksetzen', armed: 'Dauergenerierung aktiviert' },
  ru: { same: 'Повторить запрос (тот же seed)', random: 'Повторить запрос (случайный seed)', single: 'Вернуть один трек', armed: 'Непрерывная генерация включена' },
  zh: { same: '重用提示词（相同种子）', random: '重用提示词（随机种子）', single: '重置为一首', armed: '已启用连续生成' },
  ja: { same: 'プロンプト再利用（同じシード）', random: 'プロンプト再利用（ランダムシード）', single: '1 曲に戻す', armed: '連続生成を有効化' },
  ko: { same: '프롬프트 재사용 (같은 시드)', random: '프롬프트 재사용 (무작위 시드)', single: '한 곡으로 재설정', armed: '연속 생성 활성화' },
  pt: { same: 'Reutilizar prompt (mesma seed)', random: 'Reutilizar prompt (seed aleatória)', single: 'Repor uma faixa', armed: 'Geração contínua ativada' },
  hu: { same: 'Prompt újrahasználata (azonos seed)', random: 'Prompt újrahasználata (véletlen seed)', single: 'Visszaállítás egy számra', armed: 'Folyamatos generálás bekapcsolva' },
};
