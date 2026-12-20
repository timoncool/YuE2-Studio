import type { Language } from './translations';

export const engineUpdateTarget = 'engines:updates';

export const catalogueActions: Record<Language | 'sl', [string, string, string, string, string]> = {
  sl: ['Nov katalog', 'Uporabi katalog', 'Posodobi seznam modelov in nastavitve. Pogone in uteži prenesite posebej.', 'Nekateri vnosi niso združljivi s to različico.', 'Uporaba ni uspela. Preverite katalog in poskusite znova.'],
  en: ['New catalogue', 'Apply catalogue', 'Updates the available models and settings. Download engines and weights separately.', 'Some entries are incompatible with this Studio version.', 'Could not apply this version. Check the catalogue and try again.'],
  ru: ['Новый каталог', 'Применить каталог', 'Обновятся список моделей и настройки. Движки и веса скачиваются отдельно.', 'Часть записей несовместима с этой версией студии.', 'Не удалось применить эту версию. Проверьте каталог и повторите попытку.'],
  zh: ['新目录', '应用目录', '更新模型列表和设置。引擎和权重需另行下载。', '部分条目与此版本不兼容。', '无法应用此版本。请检查目录并重试。'],
  ja: ['新しいカタログ', 'カタログを適用', 'モデル一覧と設定を更新します。エンジンと重みは別途ダウンロードしてください。', 'このバージョンに対応していない項目があります。', '適用できませんでした。カタログを確認して再試行してください。'],
  ko: ['새 카탈로그', '카탈로그 적용', '모델 목록과 설정을 업데이트합니다. 엔진과 가중치는 별도로 다운로드하세요.', '일부 항목은 이 버전과 호환되지 않습니다.', '적용하지 못했습니다. 카탈로그를 확인하고 다시 시도하세요.'],
  pt: ['Novo catálogo', 'Aplicar catálogo', 'Atualiza os modelos disponíveis e as configurações. Baixe os motores e os pesos separadamente.', 'Alguns itens são incompatíveis com esta versão.', 'Não foi possível aplicar esta versão. Confira o catálogo e tente novamente.'],
  hu: ['Új katalógus', 'Katalógus alkalmazása', 'Frissíti a modelllistát és a beállításokat. A motorok és súlyok külön tölthetők le.', 'Egyes elemek nem kompatibilisek ezzel a verzióval.', 'Az alkalmazás sikertelen. Ellenőrizze a katalógust, majd próbálja újra.'],
  de: ['Neuer Katalog', 'Katalog übernehmen', 'Aktualisiert Modellliste und Einstellungen. Engines und Gewichte separat herunterladen.', 'Einige Einträge sind mit dieser Version nicht kompatibel.', 'Übernahme fehlgeschlagen. Katalog prüfen und erneut versuchen.'],
};

export const modelPageLabels: Record<Language | 'sl', {
  updates: string; current: string; vocals: string; instrumental: string; covers: string;
  otherEngines: string; experimental: string; details: string; ownRoles: string;
  needsDownload: string; unsupported: string; showUnsupported: string; shortNav: string;
  storageUsage: string; engines: string; builtIn: string; unsupportedEngine: string; noEngineDetails: string;
}> = {
  sl: { updates: 'Posodobitve', current: 'Vse je posodobljeno', vocals: 'Pesmi z vokalom', instrumental: 'Instrumentalna glasba in zvok', covers: 'Priredbe in glas',
    otherEngines: 'Drugi pogoni · poskusno', experimental: 'Poskusno', details: 'Podrobnosti', ownRoles: 'Lasten nabor po vlogah',
    needsDownload: 'Potreben je prenos', unsupported: 'Na tem računalniku ni na voljo', showUnsupported: 'Pokaži modele, ki na tem računalniku niso na voljo', shortNav: 'Modeli',
    storageUsage: 'Prosto {free} od {total} · modeli zasedajo {used}', engines: 'Pogoni', builtIn: 'Vgrajeno',
    unsupportedEngine: 'Na tem računalniku ni na voljo', noEngineDetails: 'Ni podatkov o pogonu.' },
  en: { updates: 'Updates', current: 'Up to date', vocals: 'Songs with vocals', instrumental: 'Instrumentals and sound', covers: 'Covers and voice',
    otherEngines: 'Other engines · experimental', experimental: 'Experimental', details: 'Details', ownRoles: 'Custom set by role',
    needsDownload: 'Download needed', unsupported: 'Unavailable on this computer', showUnsupported: 'Show what is unavailable on this computer', shortNav: 'Models',
    storageUsage: '{free} free out of {total} · models use {used}', engines: 'Engines', builtIn: 'Built in',
    unsupportedEngine: 'Unavailable on this computer', noEngineDetails: 'No engine details reported.' },
  ru: { updates: 'Обновления', current: 'Всё актуально', vocals: 'Песни с вокалом', instrumental: 'Инструментал и звук', covers: 'Каверы и голос',
    otherEngines: 'Другие движки · экспериментально', experimental: 'Экспериментальная', details: 'Подробнее', ownRoles: 'Свой набор по ролям',
    needsDownload: 'Нужно скачать', unsupported: 'Недоступна на этом компьютере', showUnsupported: 'Показать недоступные на этом компьютере', shortNav: 'Модели',
    storageUsage: 'свободно {free} из {total} · модели занимают {used}', engines: 'Движки', builtIn: 'Встроенный',
    unsupportedEngine: 'Недоступен на этом компьютере', noEngineDetails: 'Нет сведений о сборке движка.' },
  zh: { updates: '更新', current: '已是最新', vocals: '人声歌曲', instrumental: '器乐与声音', covers: '翻唱与人声',
    otherEngines: '其他引擎 · 实验性', experimental: '实验性', details: '详情', ownRoles: '按用途自选组合',
    needsDownload: '需要下载', unsupported: '此电脑不支持', showUnsupported: '显示此电脑不支持的模型', shortNav: '模型',
    storageUsage: '可用 {free}，共 {total} · 模型占用 {used}', engines: '引擎', builtIn: '内置',
    unsupportedEngine: '此电脑不支持', noEngineDetails: '没有引擎构建信息。' },
  ja: { updates: '更新', current: '最新の状態です', vocals: 'ボーカル曲', instrumental: 'インストゥルメンタルと音響', covers: 'カバーと音声',
    otherEngines: 'ほかのエンジン · 実験的', experimental: '実験的', details: '詳細', ownRoles: '役割別のカスタムセット',
    needsDownload: 'ダウンロードが必要', unsupported: 'このコンピューターでは利用できません', showUnsupported: 'このコンピューターで利用できないモデルを表示', shortNav: 'モデル',
    storageUsage: '空き {free} / {total} · モデルの使用量 {used}', engines: 'エンジン', builtIn: '内蔵',
    unsupportedEngine: 'このコンピューターでは利用できません', noEngineDetails: 'エンジンのビルド情報がありません。' },
  ko: { updates: '업데이트', current: '최신 상태', vocals: '보컬이 있는 곡', instrumental: '연주곡과 사운드', covers: '커버와 음성',
    otherEngines: '다른 엔진 · 실험적', experimental: '실험적', details: '자세히', ownRoles: '역할별 사용자 지정 세트',
    needsDownload: '다운로드 필요', unsupported: '이 컴퓨터에서 사용할 수 없음', showUnsupported: '이 컴퓨터에서 사용할 수 없는 모델 표시', shortNav: '모델',
    storageUsage: '전체 {total} 중 {free} 여유 · 모델이 {used} 사용', engines: '엔진', builtIn: '내장',
    unsupportedEngine: '이 컴퓨터에서 사용할 수 없음', noEngineDetails: '엔진 빌드 정보가 없습니다.' },
  pt: { updates: 'Atualizações', current: 'Tudo atualizado', vocals: 'Canções com voz', instrumental: 'Instrumentais e som', covers: 'Covers e voz',
    otherEngines: 'Outros motores · experimental', experimental: 'Experimental', details: 'Detalhes', ownRoles: 'Conjunto próprio por função',
    needsDownload: 'É preciso descarregar', unsupported: 'Não disponível neste computador', showUnsupported: 'Mostrar o que não está disponível neste computador', shortNav: 'Modelos',
    storageUsage: '{free} livres de {total} · os modelos ocupam {used}', engines: 'Motores', builtIn: 'Incluído',
    unsupportedEngine: 'Não disponível neste computador', noEngineDetails: 'Não há informações sobre a versão do motor.' },
  hu: { updates: 'Frissítések', current: 'Minden naprakész', vocals: 'Dalok énekkel', instrumental: 'Hangszeres zene és hang', covers: 'Feldolgozások és hang',
    otherEngines: 'Más motorok · kísérleti', experimental: 'Kísérleti', details: 'Részletek', ownRoles: 'Saját készlet szerepkörönként',
    needsDownload: 'Letöltés szükséges', unsupported: 'Ezen a számítógépen nem érhető el', showUnsupported: 'A számítógépen nem elérhető modellek megjelenítése', shortNav: 'Modellek',
    storageUsage: '{free} szabad, összesen {total} · a modellek mérete {used}', engines: 'Motorok', builtIn: 'Beépített',
    unsupportedEngine: 'Ezen a számítógépen nem érhető el', noEngineDetails: 'Nincs adat a motor kiadásáról.' },
  de: { updates: 'Updates', current: 'Alles aktuell', vocals: 'Songs mit Gesang', instrumental: 'Instrumentalmusik und Klang', covers: 'Cover und Stimme',
    otherEngines: 'Andere Engines · experimentell', experimental: 'Experimentell', details: 'Details', ownRoles: 'Eigener Satz nach Rollen',
    needsDownload: 'Download erforderlich', unsupported: 'Auf diesem Computer nicht verfügbar', showUnsupported: 'Auf diesem Computer nicht verfügbare Modelle anzeigen', shortNav: 'Modelle',
    storageUsage: '{free} von {total} frei · Modelle belegen {used}', engines: 'Engines', builtIn: 'Integriert',
    unsupportedEngine: 'Auf diesem Computer nicht verfügbar', noEngineDetails: 'Keine Informationen zur Engine-Version.' },
};

export const showUnsupportedEngines: Record<Language | 'sl', string> = {
  sl: 'Pokaži nepodprte pogone',
  en: 'Show unsupported engines',
  ru: 'Показать несовместимые движки',
  zh: '显示不兼容的引擎',
  ja: '非対応のエンジンを表示',
  ko: '지원되지 않는 엔진 표시',
  pt: 'Mostrar motores incompatíveis',
  hu: 'Nem támogatott motorok megjelenítése',
  de: 'Nicht unterstützte Engines anzeigen',
};


/** The component catalogue line: the list number and date, when it was last checked, and a failed check. */
export const componentCatalogueStrings: Record<Language | 'sl', {
  list: (sequence: number, date: string) => string;
  builtIn: string;
  checked: (when: string) => string;
  failed: (reason: string) => string;
}> = {
  sl: {
    list: (sequence, date) => `Katalog komponent št. ${sequence} z dne ${date}`,
    builtIn: 'vključeno v to različico',
    checked: when => `preverjeno: ${when}`,
    failed: reason => `Novejšega seznama ni bilo mogoče preveriti: ${reason}. Uporablja se shranjeni seznam.`,
  },
  en: {
    list: (sequence, date) => `Component catalogue no. ${sequence} of ${date}`,
    builtIn: 'the one built into this version',
    checked: when => `checked ${when}`,
    failed: reason => `A newer list could not be checked: ${reason}. The saved list is in use.`,
  },
  ru: {
    list: (sequence, date) => `Каталог компонентов № ${sequence} от ${date}`,
    builtIn: 'встроен в эту версию',
    checked: when => `проверен ${when}`,
    failed: reason => `Не удалось проверить, есть ли список новее: ${reason}. Работает сохранённый.`,
  },
  zh: {
    list: (sequence, date) => `组件目录 第 ${sequence} 版（${date}）`,
    builtIn: '本版本内置',
    checked: when => `检查于 ${when}`,
    failed: reason => `无法检查是否有更新的列表：${reason}。正在使用已保存的列表。`,
  },
  ja: {
    list: (sequence, date) => `コンポーネントカタログ No.${sequence}（${date}）`,
    builtIn: 'このバージョンに内蔵',
    checked: when => `${when} に確認`,
    failed: reason => `新しい一覧を確認できませんでした: ${reason}。保存済みの一覧を使用しています。`,
  },
  ko: {
    list: (sequence, date) => `구성 요소 카탈로그 ${sequence}번 (${date})`,
    builtIn: '이 버전에 내장',
    checked: when => `${when} 확인`,
    failed: reason => `더 새로운 목록을 확인하지 못했습니다: ${reason}. 저장된 목록을 사용합니다.`,
  },
  pt: {
    list: (sequence, date) => `Catálogo de componentes n.º ${sequence} de ${date}`,
    builtIn: 'incluída nesta versão',
    checked: when => `verificada ${when}`,
    failed: reason => `Não foi possível verificar se há uma lista mais recente: ${reason}. A lista guardada está em uso.`,
  },
  hu: {
    list: (sequence, date) => `${sequence}. összetevőkatalógus, ${date}`,
    builtIn: 'a verzióba beépített lista',
    checked: when => `ellenőrizve: ${when}`,
    failed: reason => `Nem sikerült frissebb listát keresni: ${reason}. A mentett lista van használatban.`,
  },
  de: {
    list: (sequence, date) => `Komponentenkatalog Nr. ${sequence} vom ${date}`,
    builtIn: 'in dieser Version enthalten',
    checked: when => `geprüft: ${when}`,
    failed: reason => `Eine neuere Liste konnte nicht geprüft werden: ${reason}. Die gespeicherte Liste wird verwendet.`,
  },
};

/** The engine cards: their details, the models line, and a catalogue check that could not reach the site. */
export const engineCardStrings: Record<Language | 'sl', { retry: string; offline: string; unsupported: string }> = {
  sl: { retry: 'Poskusi znova', offline: 'Novejšega seznama prenosov ni bilo mogoče poiskati: spletno mesto se ni odzvalo. Uporablja se shranjeni seznam.', unsupported: 'Ni na voljo' },
  en: { retry: 'Try again', offline: 'Could not check for a newer download list: the site did not answer. The saved list is in use.', unsupported: 'Not available' },
  ru: { retry: 'Повторить', offline: 'Не удалось проверить, есть ли список загрузок новее: сайт не ответил. Работает сохранённый список.', unsupported: 'Недоступен' },
  zh: { retry: '重试', offline: '无法检查是否有更新的下载列表：网站没有响应。正在使用已保存的列表。', unsupported: '不可用' },
  ja: { retry: '再試行', offline: '新しいダウンロード一覧を確認できませんでした：サイトが応答しませんでした。保存済みの一覧を使用しています。', unsupported: '利用不可' },
  ko: { retry: '다시 시도', offline: '더 새로운 다운로드 목록을 확인하지 못했습니다: 사이트가 응답하지 않았습니다. 저장된 목록을 사용합니다.', unsupported: '사용 불가' },
  pt: { retry: 'Tentar de novo', offline: 'Não foi possível verificar se há uma lista de downloads mais recente: o site não respondeu. A lista guardada está em uso.', unsupported: 'Indisponível' },
  hu: { retry: 'Újra', offline: 'Nem sikerült frissebb letöltési listát keresni: a webhely nem válaszolt. A mentett lista van használatban.', unsupported: 'Nem érhető el' },
  de: { retry: 'Erneut versuchen', offline: 'Es konnte nicht nach einer neueren Downloadliste gesucht werden: Die Website hat nicht geantwortet. Die gespeicherte Liste wird verwendet.', unsupported: 'Nicht verfügbar' },
};

export const enginePageStrings: Record<Language | 'sl', readonly [string, string, string]> = {
  sl: ['Modeli in pogoni', 'Preverjam …', 'Stanje ni na voljo'],
  en: ['Models and engines', 'Checking…', 'Status unavailable'],
  ru: ['Модели и движки', 'Проверка…', 'Статус недоступен'],
  zh: ['模型和引擎', '正在检查…', '无法获取状态'],
  ja: ['モデルとエンジン', '確認中…', '状態を確認できません'],
  ko: ['모델과 엔진', '확인 중…', '상태를 확인할 수 없음'],
  pt: ['Modelos e motores', 'A verificar…', 'Estado indisponível'],
  hu: ['Modellek és motorok', 'Ellenőrzés…', 'Az állapot nem érhető el'],
  de: ['Modelle und Engines', 'Wird geprüft …', 'Status nicht verfügbar'],
};
