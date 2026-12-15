// What the project page says about this studio beyond its text: the release it offers, the features
// its tiles show (places in each language's features list, with the screenshot each shows), and the answers it points to.
export const STUDIO = {
  id: 'yue2',
  name: 'Ultimate Music Studio',
  repo: 'https://github.com/timoncool/YuE2-Studio',
  site: 'https://timoncool.github.io/YuE2-Studio/',
  updated: '2026-12-15',
  flash: {
    url: 'https://timoncool.github.io/ACE-Music-Flash-Benchmark/',
    rows: [
      [
        "Serveurperso BF16",
        "47.00 / 11.79",
        "36.82 / 11.74"
      ],
      [
        "Serveurperso Q8_0",
        "34.00 / 7.98",
        "26.15 / 7.94"
      ],
      [
        "HOT-Step BF16",
        "52.12 / 11.99",
        "43.81 / 12.04"
      ],
      [
        "HOT-Step Q8_0",
        "44.24 / 8.71",
        "35.12 / 8.73"
      ],
      [
        "audio.cpp F16",
        "54.79 / 11.64",
        "43.29 / 11.45"
      ],
      [
        "audio.cpp Q8_0",
        "44.41 / 8.23",
        "33.88 / 8.08"
      ]
    ],
    labels: {
      "en": [
        "Engine",
        "With ABC",
        "Without ABC",
        "Median time from launch to WAV (s) and increase in VRAM (GiB) across three 120-second requests. ABC writes the score before rendering. Low VRAM was off.",
        "Listen to all 36 recordings"
      ],
      "ru": [
        "Движок",
        "С ABC",
        "Без ABC",
        "В каждой ячейке — время от запуска до WAV в секундах и прирост видеопамяти в ГиБ. Медианы трёх запросов на 120 секунд. С ABC движок сначала пишет партитуру. Low VRAM выключен.",
        "Послушать все 36 записей"
      ],
      "zh": [
        "引擎",
        "启用 ABC",
        "关闭 ABC",
        "每格为从启动到生成 WAV 的时间（秒）与显存增量（GiB），取三个 120 秒请求的中位数。启用 ABC 时先生成乐谱。未启用低显存模式。",
        "试听全部 36 首歌曲"
      ],
      "ja": [
        "エンジン",
        "ABC あり",
        "ABC なし",
        "各欄は起動から WAV 保存までの秒数と VRAM 増加量（GiB）です。120 秒の曲を 3 回生成した中央値です。ABC ありでは先に楽譜を作ります。省メモリモードはオフです。",
        "全 36 曲を聴く"
      ],
      "ko": [
        "엔진",
        "ABC 사용",
        "ABC 미사용",
        "각 칸은 시작부터 WAV 저장까지 걸린 시간(초)과 VRAM 증가량(GiB)입니다. 120초 곡을 세 번 요청한 중앙값입니다. ABC를 켜면 악보를 먼저 만듭니다. 저메모리 모드는 껐습니다.",
        "36곡 모두 듣기"
      ],
      "pt": [
        "Motor",
        "Com ABC",
        "Sem ABC",
        "Tempo desde a inicialização até o WAV (s) e aumento de VRAM (GiB). Medianas de três pedidos de 120 segundos. Com ABC, o motor cria a partitura primeiro. Modo de pouca VRAM desativado.",
        "Ouvir as 36 gravações"
      ],
      "hu": [
        "Motor",
        "ABC-vel",
        "ABC nélkül",
        "A cellákban az indítástól a WAV mentéséig eltelt idő (s) és a VRAM növekménye (GiB) látható. Három 120 másodperces kérés mediánja. ABC-vel először a kotta készül el. A memóriatakarékos mód ki volt kapcsolva.",
        "Mind a 36 felvétel meghallgatása"
      ]
    },
  },
  speed: {
    en: {
      title: 'How fast is it',
      sub: 'How long a 3-minute song takes, by graphics card. These are averages from what YuE2 Studio installations reported over 30 days (version 3.8, loading the models included; people run different model sets, so yours can differ).',
      head: ['Your graphics card', 'A 3-minute song', 'Speed'],
      rows: [
        ['NVIDIA, 24 GB or more', 'about 1 minute', '2.7× faster than real time'],
        ['NVIDIA, 16 GB', 'about 2 minutes', '1.6×'],
        ['NVIDIA, 12 GB', 'about 2 minutes', '1.4×'],
        ['NVIDIA, 8 GB or less', 'about 5 minutes', '0.6×'],
        ['AMD, 16 GB or more (Vulkan)', '3–4 minutes', '0.9×'],
        ['Intel Arc, 12 GB (Vulkan)', 'about 7 minutes', '0.4×'],
        ['Apple silicon, 24 GB or more', 'about 8 minutes', '0.4×'],
        ['Apple silicon, 16 GB', 'about 15 minutes', '0.2×'],
        ['AMD, 8 GB or less (Vulkan)', 'about an hour', '0.05×'],
        ['No graphics card (processor)', 'about 2.5 hours', '0.02×'],
      ],
      note: 'On our machine (RTX 4090, Ryzen 9 9950X3D, Windows 11, the Q8_0 set): a 1-minute song in 20 s, a 4-minute song in 54 s, a 10-minute song in about 3 minutes; the card holds 5–8 GB while it works.',
    },
    ru: {
      title: 'Как быстро',
      sub: 'Сколько делается песня на 3 минуты на разных видеокартах. Это средние по тому, что сообщили установки YuE2 Studio за 30 дней (версия 3.8, вместе с загрузкой моделей; у людей разные наборы моделей, поэтому у вас может быть иначе).',
      head: ['Ваша видеокарта', 'Песня на 3 минуты', 'Скорость'],
      rows: [
        ['NVIDIA, 24 ГБ и больше', 'около 1 минуты', 'в 2,7 раза быстрее реального времени'],
        ['NVIDIA, 16 ГБ', 'около 2 минут', '1,6×'],
        ['NVIDIA, 12 ГБ', 'около 2 минут', '1,4×'],
        ['NVIDIA, 8 ГБ и меньше', 'около 5 минут', '0,6×'],
        ['AMD, 16 ГБ и больше (Vulkan)', '3–4 минуты', '0,9×'],
        ['Intel Arc, 12 ГБ (Vulkan)', 'около 7 минут', '0,4×'],
        ['Apple silicon, 24 ГБ и больше', 'около 8 минут', '0,4×'],
        ['Apple silicon, 16 ГБ', 'около 15 минут', '0,2×'],
        ['AMD, 8 ГБ и меньше (Vulkan)', 'около часа', '0,05×'],
        ['Без видеокарты (процессор)', 'около 2,5 часа', '0,02×'],
      ],
      note: 'На нашей машине (RTX 4090, Ryzen 9 9950X3D, Windows 11, набор Q8_0): песня на 1 минуту за 20 с, на 4 минуты — за 54 с, на 10 минут — примерно за 3 минуты; карта занята на 5–8 ГБ, пока работает.',
    },
    zh: {
      title: '速度如何',
      sub: '一首 3 分钟的歌在不同显卡上需要多久。数据是 YuE2 Studio 安装在 30 天内报告的平均值（3.8 版，含加载模型的时间；大家用的模型套装不同，你的结果可能不一样）。',
      head: ['你的显卡', '一首 3 分钟的歌', '速度'],
      rows: [
        ['NVIDIA，24 GB 及以上', '约 1 分钟', '实时的 2.7 倍'],
        ['NVIDIA，16 GB', '约 2 分钟', '1.6×'],
        ['NVIDIA，12 GB', '约 2 分钟', '1.4×'],
        ['NVIDIA，8 GB 及以下', '约 5 分钟', '0.6×'],
        ['AMD，16 GB 及以上（Vulkan）', '3–4 分钟', '0.9×'],
        ['Intel Arc，12 GB（Vulkan）', '约 7 分钟', '0.4×'],
        ['Apple 芯片，24 GB 及以上', '约 8 分钟', '0.4×'],
        ['Apple 芯片，16 GB', '约 15 分钟', '0.2×'],
        ['AMD，8 GB 及以下（Vulkan）', '约 1 小时', '0.05×'],
        ['没有显卡（处理器）', '约 2.5 小时', '0.02×'],
      ],
      note: '在我们的机器上（RTX 4090、Ryzen 9 9950X3D、Windows 11、Q8_0 套装）：1 分钟的歌 20 秒，4 分钟的歌 54 秒，10 分钟的歌约 3 分钟；运行时显卡占用 5–8 GB。',
    },
    ja: {
      title: 'どのくらい速いか',
      sub: '3 分の曲がグラフィックカードごとにどれだけかかるか。YuE2 Studio のインストールが 30 日間に報告した平均です（バージョン 3.8、モデルの読み込みを含む。使うモデルセットは人によって違うので、結果は異なることがあります）。',
      head: ['お使いのグラフィックカード', '3 分の曲', '速度'],
      rows: [
        ['NVIDIA、24 GB 以上', '約 1 分', '実時間の 2.7 倍'],
        ['NVIDIA、16 GB', '約 2 分', '1.6×'],
        ['NVIDIA、12 GB', '約 2 分', '1.4×'],
        ['NVIDIA、8 GB 以下', '約 5 分', '0.6×'],
        ['AMD、16 GB 以上（Vulkan）', '3〜4 分', '0.9×'],
        ['Intel Arc、12 GB（Vulkan）', '約 7 分', '0.4×'],
        ['Apple シリコン、24 GB 以上', '約 8 分', '0.4×'],
        ['Apple シリコン、16 GB', '約 15 分', '0.2×'],
        ['AMD、8 GB 以下（Vulkan）', '約 1 時間', '0.05×'],
        ['グラフィックカードなし（プロセッサ）', '約 2.5 時間', '0.02×'],
      ],
      note: '私たちのマシン（RTX 4090、Ryzen 9 9950X3D、Windows 11、Q8_0 セット）では、1 分の曲が 20 秒、4 分の曲が 54 秒、10 分の曲が約 3 分。動作中のカード使用量は 5〜8 GB です。',
    },
    ko: {
      title: '얼마나 빠른가',
      sub: '3분짜리 노래가 그래픽 카드별로 얼마나 걸리는지입니다. YuE2 Studio 설치본이 30일 동안 보고한 평균입니다(버전 3.8, 모델 불러오기 포함. 사람마다 쓰는 모델 세트가 달라 결과가 다를 수 있습니다).',
      head: ['내 그래픽 카드', '3분짜리 노래', '속도'],
      rows: [
        ['NVIDIA, 24 GB 이상', '약 1분', '실시간의 2.7배'],
        ['NVIDIA, 16 GB', '약 2분', '1.6×'],
        ['NVIDIA, 12 GB', '약 2분', '1.4×'],
        ['NVIDIA, 8 GB 이하', '약 5분', '0.6×'],
        ['AMD, 16 GB 이상 (Vulkan)', '3–4분', '0.9×'],
        ['Intel Arc, 12 GB (Vulkan)', '약 7분', '0.4×'],
        ['Apple 실리콘, 24 GB 이상', '약 8분', '0.4×'],
        ['Apple 실리콘, 16 GB', '약 15분', '0.2×'],
        ['AMD, 8 GB 이하 (Vulkan)', '약 1시간', '0.05×'],
        ['그래픽 카드 없음 (프로세서)', '약 2.5시간', '0.02×'],
      ],
      note: '우리 컴퓨터(RTX 4090, Ryzen 9 9950X3D, Windows 11, Q8_0 세트)에서는 1분 노래 20초, 4분 노래 54초, 10분 노래 약 3분이 걸리며, 작업 중 카드는 5–8 GB를 씁니다.',
    },
    pt: {
      title: 'Quão rápido é',
      sub: 'Quanto demora uma música de 3 minutos, por placa gráfica. São médias do que as instalações do YuE2 Studio comunicaram em 30 dias (versão 3.8, com o carregamento dos modelos incluído; as pessoas usam conjuntos de modelos diferentes, por isso o seu resultado pode ser outro).',
      head: ['A sua placa gráfica', 'Uma música de 3 minutos', 'Velocidade'],
      rows: [
        ['NVIDIA, 24 GB ou mais', 'cerca de 1 minuto', '2,7× mais rápido do que o tempo real'],
        ['NVIDIA, 16 GB', 'cerca de 2 minutos', '1,6×'],
        ['NVIDIA, 12 GB', 'cerca de 2 minutos', '1,4×'],
        ['NVIDIA, 8 GB ou menos', 'cerca de 5 minutos', '0,6×'],
        ['AMD, 16 GB ou mais (Vulkan)', '3–4 minutos', '0,9×'],
        ['Intel Arc, 12 GB (Vulkan)', 'cerca de 7 minutos', '0,4×'],
        ['Apple silicon, 24 GB ou mais', 'cerca de 8 minutos', '0,4×'],
        ['Apple silicon, 16 GB', 'cerca de 15 minutos', '0,2×'],
        ['AMD, 8 GB ou menos (Vulkan)', 'cerca de uma hora', '0,05×'],
        ['Sem placa gráfica (processador)', 'cerca de 2,5 horas', '0,02×'],
      ],
      note: 'Na nossa máquina (RTX 4090, Ryzen 9 9950X3D, Windows 11, conjunto Q8_0): uma música de 1 minuto em 20 s, uma de 4 minutos em 54 s, uma de 10 minutos em cerca de 3 minutos; a placa ocupa 5–8 GB enquanto trabalha.',
    },
  },
  bento: [
    { feature: 1, shot: '02-score' },
    { feature: 3, shot: '04-cover' },
    { feature: 14, shot: '09-midi' },
    { feature: 10, shot: '08-training' },
    { feature: 19, shot: '15-covers' },
    { feature: 13, shot: '11-agent' },
  ],
  faq: { lora: 10, mcp: 13 },
  arch: "React UI ─┐\n          ├─ YuE2-Studio.exe   (Tauri window + Rust/Axum service)\nRust axum ┘        │\n                   └─ yue2.cpp `yue-server`   (C++/CUDA, GGUF)",
  // Community video reviews whose description links this repository. The first `reviewsFeatured`
  // are shown; the rest open under "more". Order is the ranking; view counts are not stored (they go stale).
  reviewsFeatured: 6,
  reviews: [
    { id: '6OnV_80f6ko', by: 'AI Controversy', lang: 'EN' },
    { id: 'JrNTvpoh318', by: 'ArtSonica', lang: 'ID' },
    { id: 'XxkGZU89FII', by: 'AI VINCI', lang: 'EN' },
    { id: 'kpaV_1jyO3E', by: 'Mamedov Info', lang: 'RU' },
    { id: 'JPUU9zB7yio', by: 'ЮЛАВИ Studio', lang: 'RU' },
    { id: '-TjHGgxKwBU', by: 'Wizzdome-Music', lang: 'EN' },
    { id: 'GmrstqfzC9k', by: 'Dream Travel', lang: 'RU' },
    { id: 'c5kwPNpkAO8', by: 'Luki AI Lab', lang: 'EN' },
    { id: '8AIaqTRrdPc', by: 'Skillo Labs', lang: 'PT' },
    { id: '08yKZTgMK_k', by: '아빠너구리 TV', lang: 'KO' },
    { id: 'dBetNSxbo-A', by: 'Frihandhika', lang: 'ID' },
    { id: 'BtlPRhbLNoM', by: 'Run It Local', lang: 'EN' },
    { id: 'Br6ABTJflPg', by: 'Franck D Digital AI', lang: 'FR' },
    { id: 'EFv_zOXyn5E', by: 'EZTV', lang: 'ZH' },
  ],
};
