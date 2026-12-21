import type { Language } from './translations';

export const settingsTails: Record<Language | 'sl', {
  coverModel: string;
  coverNeedsKey: string;
  coverLoading: string;
  ownSet: string;
  storage: string;
  needsCuda13: string;
  separatorHint: Record<'deformer_s' | 'deformer_m' | 'bs_roformer_sw', string>;
}> = {
  de: {
    separatorHint: {
      deformer_s: 'DeFormer S ist das kleinere der beiden Modelle. Spuren: {count}.',
      deformer_m: 'DeFormer M ist das größere der beiden Modelle. Spuren: {count}.',
      bs_roformer_sw: 'BS-RoFormer-SW trennt Gesang und Instrumente. Spuren: {count}.',
    },
    coverModel: 'Modell für Cover-Bilder',
    coverNeedsKey: 'Füge unter „Cloud und Netzwerk“ einen Schlüssel hinzu, um Cover über OpenRouter zu erstellen.',
    coverLoading: 'Modellliste wird geladen …',
    ownSet: 'Eigener Modellsatz nach Rollen: Quantisierungen, Ruach, eigenes Modell',
    storage: 'Speicherort',
    needsCuda13: 'Benötigt einen NVIDIA-Treiber mit CUDA 13.',
  },
  sl: {
    separatorHint: {
      deformer_s: 'DeFormer S je manjši od obeh modelov. Število stez: {count}.',
      deformer_m: 'DeFormer M je večji od obeh modelov. Število stez: {count}.',
      bs_roformer_sw: 'BS-RoFormer-SW loči vokal in instrumente. Število stez: {count}.',
    },
    coverModel: 'Model za slike naslovnic',
    coverNeedsKey: 'Za ustvarjanje naslovnic prek OpenRouterja dodajte ključ pod „Oblak in omrežje“.',
    coverLoading: 'Nalagam seznam modelov …',
    ownSet: 'Lasten nabor modelov po vlogah: kvantizacije, Ruach, lasten model',
    storage: 'Mesto shranjevanja',
    needsCuda13: 'Potrebuje gonilnik NVIDIA s CUDA 13.',
  },
  en: {
    separatorHint: {
      deformer_s: 'DeFormer S is the smaller of the two models. Stems: {count}.',
      deformer_m: 'DeFormer M is the larger of the two models. Stems: {count}.',
      bs_roformer_sw: 'BS-RoFormer-SW separates vocals and instruments. Stems: {count}.',
    },
    coverModel: 'What draws the covers',
    coverNeedsKey: 'To draw covers through OpenRouter, add a key in Cloud and network.',
    coverLoading: 'Loading the model list…',
    ownSet: 'Own set by roles: quants, Ruach, your own model',
    storage: 'Storage',
    needsCuda13: 'Needs an NVIDIA driver with CUDA 13.',
  },
  ru: {
    separatorHint: {
      deformer_s: 'DeFormer S — меньшая из двух моделей. Дорожек: {count}.',
      deformer_m: 'DeFormer M — большая модель. Дорожек: {count}.',
      bs_roformer_sw: 'BS-RoFormer-SW разделяет вокал и инструменты. Дорожек: {count}.',
    },
    coverModel: 'Чем рисовать обложки',
    coverNeedsKey: 'Чтобы рисовать обложки через OpenRouter, добавьте ключ в «Облако и сеть».',
    coverLoading: 'Загружаем список моделей…',
    ownSet: 'Свой набор по ролям: кванты, Ruach, своя модель',
    storage: 'Хранилище',
    needsCuda13: 'Нужен драйвер NVIDIA с CUDA 13.',
  },
  zh: {
    separatorHint: {
      deformer_s: 'DeFormer S 是两款模型中较小的一款。 音轨数：{count}。',
      deformer_m: 'DeFormer M 是两款模型中较大的一款。 音轨数：{count}。',
      bs_roformer_sw: 'BS-RoFormer-SW 可分离人声和乐器。 音轨数：{count}。',
    },
    coverModel: '用什么生成封面',
    coverNeedsKey: '要通过 OpenRouter 生成封面，请在「云端和网络」中添加密钥。',
    coverLoading: '正在加载模型列表…',
    ownSet: '按角色自定义模型集：量化版本、Ruach、自有模型',
    storage: '存储',
    needsCuda13: '需要支持 CUDA 13 的 NVIDIA 驱动程序。',
  },
  ja: {
    separatorHint: {
      deformer_s: 'DeFormer S は 2 つのモデルのうち小さい方です。 トラック数：{count}。',
      deformer_m: 'DeFormer M は 2 つのモデルのうち大きい方です。 トラック数：{count}。',
      bs_roformer_sw: 'BS-RoFormer-SW はボーカルと楽器を分離します。 トラック数：{count}。',
    },
    coverModel: 'カバー画像の生成モデル',
    coverNeedsKey: 'OpenRouter でカバー画像を生成するには、「クラウドとネットワーク」でキーを追加してください。',
    coverLoading: 'モデル一覧を読み込んでいます…',
    ownSet: '役割別のカスタムセット：量子化モデル、Ruach、独自モデル',
    storage: 'ストレージ',
    needsCuda13: 'CUDA 13 に対応した NVIDIA ドライバーが必要です。',
  },
  ko: {
    separatorHint: {
      deformer_s: 'DeFormer S는 두 모델 중 더 작은 모델입니다. 트랙 수: {count}개.',
      deformer_m: 'DeFormer M은 두 모델 중 더 큰 모델입니다. 트랙 수: {count}개.',
      bs_roformer_sw: 'BS-RoFormer-SW는 보컬과 악기를 분리합니다. 트랙 수: {count}개.',
    },
    coverModel: '커버 이미지 생성 모델',
    coverNeedsKey: 'OpenRouter로 커버를 만들려면 ‘클라우드와 네트워크’에서 키를 추가하세요.',
    coverLoading: '모델 목록을 불러오는 중…',
    ownSet: '역할별 사용자 지정 세트: 양자화 모델, Ruach, 내 모델',
    storage: '저장소',
    needsCuda13: 'CUDA 13을 지원하는 NVIDIA 드라이버가 필요합니다.',
  },
  pt: {
    separatorHint: {
      deformer_s: 'DeFormer S é o menor dos dois modelos. Faixas: {count}.',
      deformer_m: 'DeFormer M é o maior dos dois modelos. Faixas: {count}.',
      bs_roformer_sw: 'BS-RoFormer-SW separa vocais e instrumentos. Faixas: {count}.',
    },
    coverModel: 'O que gera as capas',
    coverNeedsKey: 'Para gerar capas pelo OpenRouter, adicione uma chave em Nuvem e rede.',
    coverLoading: 'Carregando a lista de modelos…',
    ownSet: 'Conjunto personalizado por função: quantizações, Ruach, modelo próprio',
    storage: 'Armazenamento',
    needsCuda13: 'Requer um driver NVIDIA com CUDA 13.',
  },
  hu: {
    separatorHint: {
      deformer_s: 'A DeFormer S a két modell közül a kisebb. Sávok száma: {count}.',
      deformer_m: 'A DeFormer M a két modell közül a nagyobb. Sávok száma: {count}.',
      bs_roformer_sw: 'A BS-RoFormer-SW szétválasztja az éneket és a hangszereket. Sávok száma: {count}.',
    },
    coverModel: 'Borítóképmodell',
    coverNeedsKey: 'OpenRouteren keresztüli borítókészítéshez adj meg kulcsot a Felhő és hálózat részen.',
    coverLoading: 'Modelllista betöltése…',
    ownSet: 'Saját csomag szerepkörök szerint: kvantált változatok, Ruach, saját modell',
    storage: 'Tárhely',
    needsCuda13: 'CUDA 13-at támogató NVIDIA illesztőprogram szükséges.',
  },
};
