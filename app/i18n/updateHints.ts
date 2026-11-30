import type { Language } from './translations';

export const updateHintStrings: Record<Language, { resume: string }> = {
  en: { resume: 'What it downloaded stays; press Update to carry on.' },
  ru: { resume: 'Скачанное остаётся — нажмите «Обновить», чтобы продолжить.' },
  zh: { resume: '已下载的内容会保留；按“更新”继续。' },
  ja: { resume: 'ダウンロード済みのものは残ります。「更新」を押すと続きから再開します。' },
  ko: { resume: '내려받은 것은 남아 있습니다. «업데이트»를 누르면 이어서 진행합니다.' },
  pt: { resume: 'O que já foi descarregado fica; carregar em Atualizar para continuar.' },
};
