import type { Language } from './translations';

type Text = {
  prompt: string;
  instrumental: string;
  score: string;
  noAdapter: string;
  listen: string;
  libraryScore: string;
  adapterFolder: string;
  search: string;
  presets: string;
  inputScore: string;
};

export const recipeText: Record<Language, Text> = {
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
    listen: 'Hallgatás készítés közben',
  },
};
