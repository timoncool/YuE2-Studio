import type { Language } from './translations';

export const updateRuntimeLabel: Record<Language | 'sl', string> = {
  en: '{engine} runtime',
  de: '{engine}-Laufzeit',
  sl: 'Izvajalno okolje {engine}',
  ru: 'Рантайм {engine}',
  zh: '{engine} 运行时',
  ja: '{engine} ランタイム',
  ko: '{engine} 런타임',
  pt: 'Ambiente de execução do {engine}',
  hu: '{engine} futtatókörnyezet',
};

export const updateHintStrings: Record<Language | 'sl', { resume: string }> = {
  en: { resume: 'Finished parts stay; the file it stopped on may download again. Press Update to carry on.' },
  de: { resume: 'Fertige Teile bleiben erhalten. Die Datei, bei der der Download abbrach, wird möglicherweise erneut heruntergeladen. Klick auf „Aktualisieren“, um fortzufahren.' },
  sl: { resume: 'Končani deli ostanejo. Datoteka, pri kateri se je prenos prekinil, se bo morda prenesla znova. Za nadaljevanje kliknite „Posodobi“.' },
  ru: { resume: 'Готовые части остаются; файл, на котором остановилось, может скачаться заново. Нажмите «Обновить», чтобы продолжить.' },
  zh: { resume: '已完成的部分会保留；中断时的文件可能需要重新下载。按“更新”继续。' },
  ja: { resume: '完了した部分は残ります。止まったファイルは最初からダウンロードし直すことがあります。「更新」を押すと続きます。' },
  ko: { resume: '끝난 부분은 남습니다. 멈춘 파일은 다시 내려받을 수 있습니다. «업데이트»를 누르면 이어서 진행합니다.' },
  pt: { resume: 'As partes concluídas ficam; o ficheiro onde parou pode ser descarregado de novo. Carregue em Atualizar para continuar.' },
  hu: { resume: 'A befejezett részek megmaradnak. Lehet, hogy a megszakadt fájl letöltése újrakezdődik. A folytatáshoz válaszd a Frissítés gombot.' },
};
