import type { Language } from './translations';

const en = { pause: 'Unload engine', resume: 'Load engine', paused: 'Engine unloaded', failed: 'Could not change the engine state.' };
export const enginePauseStrings: Record<Language | 'sl', typeof en> = {
  en,
  sl: { pause: 'Sprosti pogon', resume: 'Naloži pogon', paused: 'Pogon sproščen', failed: 'Stanja pogona YuE2 ni bilo mogoče spremeniti.' },
  ru: { pause: 'Выгрузить движок', resume: 'Загрузить движок', paused: 'Движок выгружен', failed: 'Не удалось изменить состояние движка YuE2.' },
  zh: { pause: '卸载引擎', resume: '加载引擎', paused: '引擎已卸载', failed: '无法更改 YuE2 引擎状态。' },
  ja: { pause: 'エンジンをアンロード', resume: 'エンジンをロード', paused: 'エンジン未ロード', failed: 'YuE2 エンジンの状態を変更できませんでした。' },
  ko: { pause: '엔진 언로드', resume: '엔진 로드', paused: '엔진 언로드됨', failed: 'YuE2 엔진 상태를 변경할 수 없습니다.' },
  pt: { pause: 'Descarregar motor', resume: 'Carregar motor', paused: 'Motor descarregado', failed: 'Não foi possível alterar o estado do motor YuE2.' },
  hu: { pause: 'Motor eltávolítása a memóriából', resume: 'Motor betöltése', paused: 'Motor nincs betöltve', failed: 'Nem sikerült módosítani a YuE2 motor állapotát.' },
  de: { pause: 'Engine entladen', resume: 'Engine laden', paused: 'Engine entladen', failed: 'Der Zustand der YuE2-Engine konnte nicht geändert werden.' },
};
