import type { Language } from './translations';

export const useSavedScore: Record<Language | 'sl', string> = {
  en: 'Use the saved score (ABC)',
  ru: 'Использовать сохранённую партитуру (ABC)',
  de: 'Gespeicherte Partitur verwenden (ABC)',
  ja: '保存した楽譜を使用（ABC）',
  zh: '使用已保存的乐谱（ABC）',
  ko: '저장된 악보 사용 (ABC)',
  pt: 'Usar a partitura salva (ABC)',
  hu: 'Mentett kotta használata (ABC)',
  sl: 'Uporabi shranjeni notni zapis (ABC)',
};

export const savedScoreStatus: Record<Language | 'sl', { off: string; on: string }> = {
  en: {
    off: 'The notes won’t be sent. Turn on the switch to use this melody.',
    on: 'The score will be sent with the request.',
  },
  ru: {
    off: 'Ноты не будут отправлены. Включите переключатель, чтобы использовать эту мелодию.',
    on: 'Партитура будет отправлена вместе с запросом.',
  },
  de: {
    off: 'Die Noten werden nicht gesendet. Aktiviere den Schalter, um diese Melodie zu verwenden.',
    on: 'Die Partitur wird mit der Anfrage gesendet.',
  },
  ja: {
    off: '楽譜は送信されません。このメロディーを使うにはスイッチをオンにしてください。',
    on: '楽譜はリクエストと一緒に送信されます。',
  },
  zh: {
    off: '不会发送乐谱。打开开关即可使用这段旋律。',
    on: '乐谱将随请求一起发送。',
  },
  ko: {
    off: '악보가 전송되지 않습니다. 이 멜로디를 사용하려면 스위치를 켜세요.',
    on: '악보가 요청과 함께 전송됩니다.',
  },
  pt: {
    off: 'As notas não serão enviadas. Ative a opção para usar esta melodia.',
    on: 'A partitura será enviada com a solicitação.',
  },
  hu: {
    off: 'A hangjegyeket nem küldjük el. A dallam használatához kapcsold be a kapcsolót.',
    on: 'A kottát a kéréssel együtt küldjük el.',
  },
  sl: {
    off: 'Note ne bodo poslane. Za uporabo te melodije vklopite stikalo.',
    on: 'Notni zapis bo poslan skupaj z zahtevo.',
  },
};

export const offlineAdapterHint: Record<Language | 'sl', string> = {
  en: 'LoRA needs CUDA and the Flash tools under Training. Installing them does not start training.',
  ru: 'Для LoRA нужны CUDA и инструменты Flash из раздела «Обучение». Установка не запускает обучение.',
  de: 'LoRA benötigt CUDA und die Flash-Werkzeuge unter Training. Die Installation startet kein Training.',
  ja: 'LoRA には CUDA と「学習」の Flash ツールが必要です。インストールしても学習は始まりません。',
  zh: 'LoRA 需要 CUDA 和「训练」中的 Flash 工具。安装不会启动训练。',
  ko: 'LoRA에는 CUDA와 학습 탭의 Flash 도구가 필요합니다. 설치해도 학습은 시작되지 않습니다.',
  pt: 'LoRA requer CUDA e as ferramentas Flash na seção Treinamento. A instalação não inicia o treinamento.',
  hu: 'A LoRA használatához CUDA és a Tanítás résznél található Flash eszközök szükségesek. A telepítés nem indítja el a tanítást.',
  sl: 'LoRA potrebuje CUDA in orodja Flash pod Treniranje. Namestitev ne začne treniranja.',
};

export const hissReduction: Record<Language | 'sl', string> = {
  en: 'Hiss reduction',
  ru: 'Подавление шипения',
  de: 'Rauschminderung',
  ja: 'ヒスノイズ低減',
  zh: '嘶声抑制',
  ko: '히스 노이즈 감소',
  pt: 'Redução de chiado',
  hu: 'Sziszegéscsökkentés',
  sl: 'Zmanjšanje šuma',
};

export const offlineHissHint: Record<Language | 'sl', string> = {
  en: 'Hiss reduction is unavailable with LoRA.',
  ru: 'С LoRA очистка шипения недоступна.',
  zh: '使用 LoRA 时无法消除嘶声。',
  ja: 'LoRA 使用時はヒスノイズを低減できません。',
  ko: 'LoRA 사용 시 히스 노이즈를 줄일 수 없습니다.',
  pt: 'A redução de chiado não está disponível com LoRA.',
  hu: 'LoRA használatakor a sziszegéscsökkentés nem érhető el.',
  de: 'Mit LoRA ist die Rauschminderung nicht verfügbar.',
  sl: 'Z LoRA zmanjšanje šuma ni na voljo.',
};

type Text = {
  prompt: string;
  instrumental: string;
  score: string;
  noAdapter: string;
  adapterSlot: { lm: string; dit: string };
  replayStepsInvalid: string;
  listen: string;
  libraryScore: string;
  adapterFolder: string;
  search: string;
  presets: string;
  inputScore: string;
};

export const recipeText: Record<Language | 'sl', Text> = {
  en: {
    libraryScore: 'Score from the library',
    adapterFolder: 'Use only .safetensors LoRAs made for this exact model and runtime. Place them in:',
    search: 'Search for LoRAs',
    presets: 'Presets',
    inputScore: 'Original score',
    prompt: 'Describe the music to create.',
    instrumental: 'Leave the lyrics empty for an instrumental.',
    score: 'Add a melody to follow, or leave the score empty to write a new one.',
    noAdapter: 'No LoRA',
    adapterSlot: { lm: 'LM (composition)', dit: 'DiT (sound)' },
    replayStepsInvalid: 'Enter a whole number of steps within the allowed range.',
    listen: 'Listen while the song is being made',
  },
  ru: {
    libraryScore: 'Партитура из библиотеки',
    adapterFolder: 'Подойдут только LoRA в формате .safetensors для этой модели и движка. Поместите их в папку:',
    search: 'Найти LoRA',
    presets: 'Пресеты',
    inputScore: 'Исходная партитура',
    prompt: 'Опишите, какую музыку создать.',
    instrumental: 'Для инструментала оставьте текст песни пустым.',
    score: 'Добавьте мелодию для кавера или оставьте партитуру пустой, чтобы модель сочинила новую.',
    noAdapter: 'Без LoRA',
    adapterSlot: { lm: 'LM (композиция)', dit: 'DiT (звук)' },
    replayStepsInvalid: 'Введите целое число шагов в допустимом диапазоне.',
    listen: 'Слушать во время генерации',
  },
  de: {
    libraryScore: 'Partitur aus der Bibliothek',
    adapterFolder: 'Nutze nur .safetensors-LoRAs für dieses Modell und diese Engine. Lege sie in diesen Ordner:',
    search: 'LoRAs suchen',
    presets: 'Voreinstellungen',
    inputScore: 'Ursprüngliche Partitur',
    prompt: 'Beschreibe die gewünschte Musik.',
    instrumental: 'Lass den Liedtext für ein Instrumental leer.',
    score: 'Gib eine Melodie vor oder lass die Partitur für eine neue Melodie leer.',
    noAdapter: 'Ohne LoRA',
    adapterSlot: { lm: 'LM (Komposition)', dit: 'DiT (Klang)' },
    replayStepsInvalid: 'Gib eine ganze Schrittzahl im zulässigen Bereich ein.',
    listen: 'Während der Generierung anhören',
  },
  ja: {
    libraryScore: 'ライブラリの楽譜',
    adapterFolder: 'このモデルとエンジン専用の .safetensors 形式の LoRA のみを次のフォルダーに入れてください。',
    search: 'LoRA を検索',
    presets: 'プリセット',
    inputScore: '元の楽譜',
    prompt: '作りたい音楽を説明してください。',
    instrumental: 'インスト曲を作るには歌詞を空欄にします。',
    score: 'カバー用のメロディーを追加します。空欄のままなら新しいメロディーを作曲します。',
    noAdapter: 'LoRA なし',
    adapterSlot: { lm: 'LM（作曲）', dit: 'DiT（音色）' },
    replayStepsInvalid: '範囲内の整数でステップ数を入力してください。',
    listen: '生成中に試聴',
  },
  zh: {
    libraryScore: '从曲库选取乐谱',
    adapterFolder: '仅使用与此模型和引擎匹配的 .safetensors 格式 LoRA。请放入以下文件夹：',
    search: '查找 LoRA',
    presets: '预设',
    inputScore: '原始乐谱',
    prompt: '请描述想要生成的音乐。',
    instrumental: '将歌词留空即可生成纯音乐。',
    score: '添加翻唱旋律，或将乐谱留空以创作新旋律。',
    noAdapter: '不使用 LoRA',
    adapterSlot: { lm: 'LM（作曲）', dit: 'DiT（声音）' },
    replayStepsInvalid: '请输入允许范围内的整数步数。',
    listen: '边生成边试听',
  },
  ko: {
    libraryScore: '라이브러리 악보',
    adapterFolder: '이 모델과 엔진용 .safetensors LoRA만 다음 폴더에 넣으세요.',
    search: 'LoRA 검색',
    presets: '프리셋',
    inputScore: '원본 악보',
    prompt: '만들고 싶은 음악을 설명하세요.',
    instrumental: '연주곡을 만들려면 가사를 비워 두세요.',
    score: '커버할 멜로디를 추가하거나 새로 작곡하려면 악보를 비워 두세요.',
    noAdapter: 'LoRA 없음',
    adapterSlot: { lm: 'LM(작곡)', dit: 'DiT(사운드)' },
    replayStepsInvalid: '허용 범위 내의 정수로 단계 수를 입력하세요.',
    listen: '생성 중에 듣기',
  },
  pt: {
    libraryScore: 'Partitura da biblioteca',
    adapterFolder: 'Use apenas LoRAs .safetensors compatíveis com este modelo e motor. Coloque os arquivos em:',
    search: 'Pesquisar LoRAs',
    presets: 'Predefinições',
    inputScore: 'Partitura original',
    prompt: 'Descreva a música que deseja criar.',
    instrumental: 'Deixe a letra em branco para criar uma faixa instrumental.',
    score: 'Adicione uma melodia para o cover ou deixe a partitura vazia para criar outra.',
    noAdapter: 'Sem LoRA',
    adapterSlot: { lm: 'LM (composição)', dit: 'DiT (som)' },
    replayStepsInvalid: 'Introduza um número inteiro de passos no intervalo permitido.',
    listen: 'Ouvir durante a geração',
  },
  hu: {
    libraryScore: 'Kotta a könyvtárból',
    adapterFolder: 'Csak ehhez a modellhez és motorhoz készült .safetensors LoRA-fájlokat tegyél ebbe a mappába:',
    search: 'LoRA-k keresése',
    presets: 'Előbeállítások',
    inputScore: 'Eredeti kotta',
    prompt: 'Írd le, milyen zenét szeretnél.',
    instrumental: 'Hangszeres zenéhez hagyd üresen a dalszöveget.',
    score: 'Adj meg egy dallamot a feldolgozáshoz, vagy hagyd üresen a kottát új dallam írásához.',
    noAdapter: 'LoRA nélkül',
    adapterSlot: { lm: 'LM (zeneszerzés)', dit: 'DiT (hangzás)' },
    replayStepsInvalid: 'A lépések számát egész számként add meg a megengedett tartományban.',
    listen: 'Hallgatás készítés közben',
  },
  sl: {
    libraryScore: 'Notni zapis iz knjižnice',
    adapterFolder: 'Za ta model in ta pogon uporabljajte le LoRA .safetensors. Postavite jih v to mapo:',
    search: 'Iskanje LoRA',
    presets: 'Prednastavitve',
    inputScore: 'Izvirni notni zapis',
    prompt: 'Opišite želeno glasbo.',
    instrumental: 'Za instrumental pustite besedilo prazno.',
    score: 'Podajte melodijo ali pustite notni zapis prazen za novo melodijo.',
    noAdapter: 'Brez LoRA',
    adapterSlot: { lm: 'LM (kompozicija)', dit: 'DiT (zvok)' },
    replayStepsInvalid: 'Vnesite celo število korakov v dovoljenem obsegu.',
    listen: 'Poslušaj med ustvarjanjem',
  },
};
