import type { Language } from './translations';

export const settingsTails: Record<Language | 'sl', {
  coverModel: string;
  coverNeedsKey: string;
  coverLoading: string;
  ownSet: string;
  storage: string;
  needsCuda13: string;
}> = {
  de: {
    coverModel: 'Modell für Cover-Bilder',
    coverNeedsKey: 'Füge unter „Cloud und Netzwerk“ einen Schlüssel hinzu, um Cover über OpenRouter zu erstellen.',
    coverLoading: 'Modellliste wird geladen …',
    ownSet: 'Eigener Modellsatz nach Rollen: Quantisierungen, Ruach, eigenes Modell',
    storage: 'Speicherort',
    needsCuda13: 'Benötigt einen NVIDIA-Treiber mit CUDA 13.',
  },
  sl: {
    coverModel: 'Model za slike naslovnic',
    coverNeedsKey: 'Za ustvarjanje naslovnic prek OpenRouterja dodajte ključ pod „Oblak in omrežje“.',
    coverLoading: 'Nalagam seznam modelov …',
    ownSet: 'Lasten nabor modelov po vlogah: kvantizacije, Ruach, lasten model',
    storage: 'Mesto shranjevanja',
    needsCuda13: 'Potrebuje gonilnik NVIDIA s CUDA 13.',
  },
  en: {
    coverModel: 'What draws the covers',
    coverNeedsKey: 'To draw covers through OpenRouter, add a key in Cloud and network.',
    coverLoading: 'Loading the model list…',
    ownSet: 'Own set by roles: quants, Ruach, your own model',
    storage: 'Storage',
    needsCuda13: 'Needs an NVIDIA driver with CUDA 13.',
  },
  ru: {
    coverModel: 'Чем рисовать обложки',
    coverNeedsKey: 'Чтобы рисовать обложки через OpenRouter, добавьте ключ в «Облако и сеть».',
    coverLoading: 'Загружаем список моделей…',
    ownSet: 'Свой набор по ролям: кванты, Ruach, своя модель',
    storage: 'Хранилище',
    needsCuda13: 'Нужен драйвер NVIDIA с CUDA 13.',
  },
  zh: {
    coverModel: '用什么生成封面',
    coverNeedsKey: '要通过 OpenRouter 生成封面，请在「云端和网络」中添加密钥。',
    coverLoading: '正在加载模型列表…',
    ownSet: '按角色自定义模型集：量化版本、Ruach、自有模型',
    storage: '存储',
    needsCuda13: '需要支持 CUDA 13 的 NVIDIA 驱动程序。',
  },
  ja: {
    coverModel: 'カバー画像の生成モデル',
    coverNeedsKey: 'OpenRouter でカバー画像を生成するには、「クラウドとネットワーク」でキーを追加してください。',
    coverLoading: 'モデル一覧を読み込んでいます…',
    ownSet: '役割別のカスタムセット：量子化モデル、Ruach、独自モデル',
    storage: 'ストレージ',
    needsCuda13: 'CUDA 13 に対応した NVIDIA ドライバーが必要です。',
  },
  ko: {
    coverModel: '커버 이미지 생성 모델',
    coverNeedsKey: 'OpenRouter로 커버를 만들려면 ‘클라우드와 네트워크’에서 키를 추가하세요.',
    coverLoading: '모델 목록을 불러오는 중…',
    ownSet: '역할별 사용자 지정 세트: 양자화 모델, Ruach, 내 모델',
    storage: '저장소',
    needsCuda13: 'CUDA 13을 지원하는 NVIDIA 드라이버가 필요합니다.',
  },
  pt: {
    coverModel: 'O que gera as capas',
    coverNeedsKey: 'Para gerar capas pelo OpenRouter, adicione uma chave em Nuvem e rede.',
    coverLoading: 'Carregando a lista de modelos…',
    ownSet: 'Conjunto personalizado por função: quantizações, Ruach, modelo próprio',
    storage: 'Armazenamento',
    needsCuda13: 'Requer um driver NVIDIA com CUDA 13.',
  },
  hu: {
    coverModel: 'Borítóképmodell',
    coverNeedsKey: 'OpenRouteren keresztüli borítókészítéshez adj meg kulcsot a Felhő és hálózat részen.',
    coverLoading: 'Modelllista betöltése…',
    ownSet: 'Saját csomag szerepkörök szerint: kvantált változatok, Ruach, saját modell',
    storage: 'Tárhely',
    needsCuda13: 'CUDA 13-at támogató NVIDIA illesztőprogram szükséges.',
  },
};
