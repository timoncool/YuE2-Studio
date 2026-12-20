import type { Language } from './translations';
import { ptSongDetailStrings, ptSongPartHints, ptSongTokenStrings, ptSongWritingStrings } from './ptExtra';
export const songTokenStrings = {
  sl: { tokens: 'Žetoni', tokenLoading: 'Berem tokenizator kontrolne točke …' },
  en: { tokens: 'tokens', tokenLoading: 'Reading the checkpoint tokenizer…' },
  ru: { tokens: 'токенов', tokenLoading: 'Чтение токенизатора модели…' },
  zh: { tokens: '词元', tokenLoading: '正在读取模型词元…' },
  ja: { tokens: 'トークン', tokenLoading: 'モデルのトークナイザーを読み込み中…' },
  ko: { tokens: '토큰', tokenLoading: '모델 토크나이저를 읽는 중…' },
  pt: ptSongTokenStrings,
  hu: { tokens: 'token', tokenLoading: 'A modell tokenizálójának beolvasása…' },
  de: { tokens: 'Tokens', tokenLoading: 'Der Tokenizer des Checkpoints wird gelesen …' },
};
const tokenProblemsEn = {
  songTokenizeFailed: 'Could not read the model tokenizer.',
  engineOffline: 'Token boundaries are available when the music engine is running. You can still edit the lyrics.',
  tokenizerUnsupported: 'Update the music engine to see exact token boundaries.',
  lyricsNormalized: 'The model changes the Unicode normalization of these lyrics, so exact token boundaries cannot be shown.',
};
export const songTokenProblemStrings: Record<Language | 'sl', typeof tokenProblemsEn> = {
  sl: {
    songTokenizeFailed: 'Tokenizatorja modela ni bilo mogoče prebrati.',
    engineOffline: 'Meje žetonov so na voljo, ko teče glasbeni pogon. Besedilo lahko kljub temu urejate.',
    tokenizerUnsupported: 'Za natančne meje žetonov posodobite glasbeni pogon.',
    lyricsNormalized: 'Model spremeni normalizacijo Unicode tega besedila. Zato natančnih mej žetonov ni mogoče prikazati.',
  },
  en: tokenProblemsEn,
  ru: {
    songTokenizeFailed: 'Не удалось прочитать данные токенизатора модели.',
    engineOffline: 'Границы токенов появятся, когда заработает музыкальный движок. Текст можно редактировать и без них.',
    tokenizerUnsupported: 'Обновите музыкальный движок, чтобы увидеть точные границы токенов.',
    lyricsNormalized: 'Модель меняет нормализацию Юникода в этом тексте, поэтому точные границы токенов не видны.',
  },
  zh: {
    songTokenizeFailed: '无法读取模型的分词器。',
    engineOffline: '音乐引擎运行后会显示词元边界。现在仍可编辑歌词。',
    tokenizerUnsupported: '请更新音乐引擎以显示准确的词元边界。',
    lyricsNormalized: '模型会更改这段歌词的 Unicode 规范化形式，因此无法显示准确的词元边界。',
  },
  ja: {
    songTokenizeFailed: 'モデルのトークナイザーを読み込めませんでした。',
    engineOffline: '音楽エンジンが起動するとトークン境界が表示されます。歌詞は今でも編集できます。',
    tokenizerUnsupported: '正確なトークン境界を表示するには、音楽エンジンを更新してください。',
    lyricsNormalized: 'モデルが歌詞の Unicode 正規化形式を変えるため、正確なトークン境界を表示できません。',
  },
  ko: {
    songTokenizeFailed: '모델 토크나이저를 읽지 못했습니다.',
    engineOffline: '음악 엔진을 실행하면 토큰 경계가 표시됩니다. 지금도 가사는 편집할 수 있습니다.',
    tokenizerUnsupported: '정확한 토큰 경계를 보려면 음악 엔진을 업데이트하세요.',
    lyricsNormalized: '모델이 이 가사의 유니코드 정규화 형식을 바꾸므로 정확한 토큰 경계를 표시할 수 없습니다.',
  },
  pt: {
    songTokenizeFailed: 'Não foi possível ler o tokenizador do modelo.',
    engineOffline: 'Os limites dos tokens são apresentados quando o motor de música está em execução. Pode continuar a editar a letra.',
    tokenizerUnsupported: 'Atualize o motor de música para ver os limites exatos dos tokens.',
    lyricsNormalized: 'O modelo altera a normalização Unicode desta letra, pelo que não é possível mostrar os limites exatos dos tokens.',
  },
  hu: {
    songTokenizeFailed: 'Nem sikerült beolvasni a modell tokenizálóját.',
    engineOffline: 'A tokenhatárok a zenei motor futásakor láthatók. A dalszöveget addig is szerkesztheted.',
    tokenizerUnsupported: 'A pontos tokenhatárok megjelenítéséhez frissítsd a zenei motort.',
    lyricsNormalized: 'A modell megváltoztatja a dalszöveg Unicode-normalizálását, ezért a pontos tokenhatárok nem jeleníthetők meg.',
  },
  de: {
    songTokenizeFailed: 'Der Tokenizer des Modells konnte nicht gelesen werden.',
    engineOffline: 'Token-Grenzen sind verfügbar, wenn die Musik-Engine läuft. Du kannst den Songtext trotzdem bearbeiten.',
    tokenizerUnsupported: 'Aktualisiere die Musik-Engine, um genaue Token-Grenzen zu sehen.',
    lyricsNormalized: 'Das Modell ändert die Unicode-Normalisierung dieses Songtexts. Deshalb lassen sich keine genauen Token-Grenzen anzeigen.',
  },
};

const sectionPresetsEn = {
  section_intro: 'Intro', section_verse: 'Verse', section_preChorus: 'Pre-Chorus',
  section_chorus: 'Chorus', section_hook: 'Hook', section_bridge: 'Bridge', section_refrain: 'Refrain',
  section_outro: 'Outro', section_instrumental: 'Instrumental', section_interlude: 'Interlude',
};
export const songSectionPresetStrings: Record<Language | 'sl', typeof sectionPresetsEn> = {
  sl: {
    section_intro: 'Uvod', section_verse: 'Kitica', section_preChorus: 'Predrefren',
    section_chorus: 'Refren', section_hook: 'Hook', section_bridge: 'Most', section_refrain: 'Pripev',
    section_outro: 'Zaključek', section_instrumental: 'Instrumental', section_interlude: 'Vmesni del',
  },
  en: sectionPresetsEn,
  ru: {
    section_intro: 'Вступление', section_verse: 'Куплет', section_preChorus: 'Предприпев',
    section_chorus: 'Припев', section_hook: 'Хук', section_bridge: 'Переход', section_refrain: 'Рефрен',
    section_outro: 'Заключение', section_instrumental: 'Инструментальная часть', section_interlude: 'Интерлюдия',
  },
  zh: {
    section_intro: '前奏', section_verse: '主歌', section_preChorus: '预副歌',
    section_chorus: '副歌', section_hook: '记忆点', section_bridge: '桥段', section_refrain: '反复句',
    section_outro: '尾奏', section_instrumental: '器乐段', section_interlude: '间奏',
  },
  ja: {
    section_intro: 'イントロ', section_verse: 'ヴァース', section_preChorus: 'サビ前',
    section_chorus: 'サビ', section_hook: 'フック', section_bridge: 'ブリッジ', section_refrain: 'リフレイン',
    section_outro: 'アウトロ', section_instrumental: 'インスト', section_interlude: '間奏',
  },
  ko: {
    section_intro: '도입부', section_verse: '벌스', section_preChorus: '프리코러스',
    section_chorus: '후렴', section_hook: '훅', section_bridge: '브리지', section_refrain: '반복구',
    section_outro: '마무리', section_instrumental: '연주 부분', section_interlude: '간주',
  },
  pt: {
    section_intro: 'Introdução', section_verse: 'Estrofe', section_preChorus: 'Pré-refrão',
    section_chorus: 'Refrão', section_hook: 'Motivo marcante', section_bridge: 'Ponte', section_refrain: 'Verso recorrente',
    section_outro: 'Final', section_instrumental: 'Parte instrumental', section_interlude: 'Interlúdio',
  },
  hu: {
    section_intro: 'Bevezetés', section_verse: 'Versszak', section_preChorus: 'Refrén előtti rész',
    section_chorus: 'Refrén', section_hook: 'Fülbemászó motívum', section_bridge: 'Átvezetés', section_refrain: 'Visszatérő sor',
    section_outro: 'Lezárás', section_instrumental: 'Hangszeres rész', section_interlude: 'Közjáték',
  },
  de: {
    section_intro: 'Intro', section_verse: 'Strophe', section_preChorus: 'Pre-Chorus',
    section_chorus: 'Chorus', section_hook: 'Hook', section_bridge: 'Bridge', section_refrain: 'Refrain',
    section_outro: 'Outro', section_instrumental: 'Instrumental', section_interlude: 'Zwischenspiel',
  },
};

const en = { parts: 'Edit style parts', sections: 'Edit sections', add: 'Add', duplicate: 'Duplicate', remove: 'Delete', up: 'Move up', down: 'Move down', tag: 'Section tag', words: 'Words', language: 'Vocal language', auto: 'Automatic', lines: 'Sung lines', instructions: 'Additional instructions', descriptor: 'Style descriptor' };
export const songWritingStrings: Record<Language | 'sl', typeof en> = {
  sl: { parts: 'Uredi dele sloga', sections: 'Uredi dele', add: 'Dodaj', duplicate: 'Podvoji', remove: 'Izbriši', up: 'Navzgor', down: 'Navzdol', tag: 'Oznaka dela', words: 'Besede', language: 'Jezik petja', auto: 'Samodejno', lines: 'Zapete vrstice', instructions: 'Dodatna navodila', descriptor: 'Opis sloga' },
  en,
  ru: { parts: 'Стиль по частям', sections: 'Редактор секций', add: 'Добавить', duplicate: 'Дублировать', remove: 'Удалить', up: 'Выше', down: 'Ниже', tag: 'Название секции', words: 'Слова', language: 'Язык вокала', auto: 'Автоматически', lines: 'Строки вокала', instructions: 'Дополнительные указания', descriptor: 'Описание звучания' },
  zh: { parts: '编辑风格元素', sections: '编辑段落', add: '添加', duplicate: '复制', remove: '删除', up: '上移', down: '下移', tag: '段落标签', words: '歌词', language: '演唱语言', auto: '自动', lines: '演唱行数', instructions: '附加说明', descriptor: '风格描述' },
  ja: { parts: 'スタイル要素を編集', sections: 'セクションを編集', add: '追加', duplicate: '複製', remove: '削除', up: '上へ', down: '下へ', tag: 'セクション名', words: '歌詞', language: '歌唱言語', auto: '自動', lines: '歌詞の行数', instructions: '追加の指示', descriptor: '音楽スタイル' },
  ko: { parts: '스타일 요소 편집', sections: '섹션 편집', add: '추가', duplicate: '복제', remove: '삭제', up: '위로', down: '아래로', tag: '섹션 이름', words: '가사', language: '보컬 언어', auto: '자동', lines: '가사 줄 수', instructions: '추가 지시', descriptor: '스타일 설명' },
  pt: ptSongWritingStrings,
  hu: { parts: 'Stíluselemek szerkesztése', sections: 'Szakaszok szerkesztése', add: 'Hozzáadás', duplicate: 'Másolat', remove: 'Törlés', up: 'Feljebb', down: 'Lejjebb', tag: 'Szakaszcímke', words: 'Szöveg', language: 'Ének nyelve', auto: 'Automatikus', lines: 'Énekelt sorok', instructions: 'További utasítások', descriptor: 'Stílusleírás' },
  de: { parts: 'Stilteile bearbeiten', sections: 'Abschnitte bearbeiten', add: 'Hinzufügen', duplicate: 'Duplizieren', remove: 'Löschen', up: 'Nach oben', down: 'Nach unten', tag: 'Abschnitts-Tag', words: 'Wörter', language: 'Gesangssprache', auto: 'Automatisch', lines: 'Gesungene Zeilen', instructions: 'Zusätzliche Anweisungen', descriptor: 'Stilbeschreibung' },
};
export const songDetailStrings = {
  sl: { tempo: 'Tempo', voice: 'Glasovi', preset: 'Predloga delov', cycle: 'Naslednja oznaka dela', lineEditor: 'Uredi vrstice in velike/male črke', addLine: 'Dodaj vrstico', duplicateStanza: 'Podvoji kitico', deleteStanza: 'Izbriši kitico', flipCase: 'Obrni velike/male črke', sound: 'Zvok / žanr', caseHint: 'Kliknite črko, da spremenite veliko/malo začetnico. Model dobi urejene črke.' },
  en: { tempo: 'Tempo', voice: 'Voices', preset: 'Section preset', cycle: 'Next section tag', lineEditor: 'Edit lines and letter case', addLine: 'Add line', duplicateStanza: 'Duplicate stanza', deleteStanza: 'Delete stanza', flipCase: 'Flip letter case', sound: 'Sound / genre', caseHint: 'Click a letter to change its case. The model receives the edited letters.' },
  ru: { tempo: 'Темп', voice: 'Голоса', preset: 'Тип секции', cycle: 'Следующий тип секции', lineEditor: 'Строки и регистр букв', addLine: 'Добавить строку', duplicateStanza: 'Дублировать строфу', deleteStanza: 'Удалить строфу', flipCase: 'Сменить регистр буквы', sound: 'Звучание / жанр', caseHint: 'Нажмите букву, чтобы сменить регистр. Модель получает изменённые буквы.' },
  zh: { tempo: '速度', voice: '人声', preset: '段落类型', cycle: '下一个段落类型', lineEditor: '编辑歌词行和字母大小写', addLine: '添加行', duplicateStanza: '复制诗节', deleteStanza: '删除诗节', flipCase: '切换字母大小写', sound: '音色 / 风格', caseHint: '点击字母切换大小写。模型接收修改后的文字。' },
  ja: { tempo: 'テンポ', voice: '歌声', preset: 'セクションの種類', cycle: '次のセクション名', lineEditor: '行と文字の大小を編集', addLine: '行を追加', duplicateStanza: '詩節を複製', deleteStanza: '詩節を削除', flipCase: '大文字・小文字を切替', sound: 'サウンド / ジャンル', caseHint: '文字をクリックして大文字・小文字を切り替えます。変更後の文字がモデルに送られます。' },
  ko: { tempo: '템포', voice: '목소리', preset: '섹션 유형', cycle: '다음 섹션 유형', lineEditor: '줄과 대소문자 편집', addLine: '줄 추가', duplicateStanza: '연 복제', deleteStanza: '연 삭제', flipCase: '대소문자 전환', sound: '사운드 / 장르', caseHint: '글자를 클릭해 대소문자를 바꿉니다. 수정된 글자가 모델에 전달됩니다.' },
  pt: ptSongDetailStrings,
  hu: { tempo: 'Tempó', voice: 'Énekhangok', preset: 'Szakasztípus', cycle: 'Következő szakaszcímke', lineEditor: 'Sorok, kis- és nagybetűk szerkesztése', addLine: 'Sor hozzáadása', duplicateStanza: 'Versszak másolása', deleteStanza: 'Versszak törlése', flipCase: 'Kis- és nagybetű váltása', sound: 'Hangzás / műfaj', caseHint: 'Kattints egy betűre a kis- és nagybetű váltásához. A modell a módosított betűket kapja.' },
  de: { tempo: 'Tempo', voice: 'Stimmen', preset: 'Abschnittsvorlage', cycle: 'Nächstes Abschnitts-Tag', lineEditor: 'Zeilen und Groß-/Kleinschreibung bearbeiten', addLine: 'Zeile hinzufügen', duplicateStanza: 'Strophe duplizieren', deleteStanza: 'Strophe löschen', flipCase: 'Groß-/Kleinschreibung umkehren', sound: 'Klang / Genre', caseHint: 'Klick auf einen Buchstaben, um Groß-/Kleinschreibung zu ändern. Das Modell bekommt die bearbeiteten Buchstaben.' },
};
/** One line under each field of the style's parts: what it sets, what Automatic leaves to the model, what to type. */
export const songPartHints = {
  sl: {
    languageHint: 'Jezik, v katerem se poje besedilo. Samodejno: model ga prepozna iz besedila.',
    tempoHint: 'Udarci na minuto, zapisani v slog. Samodejno: model izbere tempo, ki ustreza žanru; nastavite ga, če pesem potrebuje določen tempo.',
    voiceHint: 'Kdo poje, z angleškimi besedami: "sweet female vocal", "raspy male voice". Samodejno: model glas izpelje iz žanra.',
    soundHint: 'Še en del sloga: žanr, razpoloženje ali inštrument, z angleškimi besedami, ki jih model pozna ("lo-fi", "warm piano").',
  },
  en: {
    languageHint: 'The language the lyrics are sung in. Automatic: the model hears it from the lyrics.',
    tempoHint: 'Beats per minute, written into the style. Automatic: the model picks a tempo for the genre; set it when the song needs a given speed.',
    voiceHint: 'Who sings, in English words: "sweet female vocal", "raspy male voice". Automatic: the model takes the voice from the genre.',
    soundHint: 'One more part of the style: a genre, a mood or an instrument, in English words the model knows ("lo-fi", "warm piano").',
  },
  ru: {
    languageHint: 'Язык, на котором поются слова. Автоматически: модель поймёт его по тексту песни.',
    tempoHint: 'Удары в минуту, вписываются в стиль. Автоматически: модель подберёт темп под жанр; задайте, если песне нужна определённая скорость.',
    voiceHint: 'Кто поёт, английскими словами: "sweet female vocal", "raspy male voice". Автоматически: модель возьмёт голос из жанра.',
    soundHint: 'Ещё одна часть стиля: жанр, настроение или инструмент — английскими словами, которые модель знает ("lo-fi", "warm piano").',
  },
  zh: {
    languageHint: '歌词演唱所用的语言。自动：模型根据歌词判断。',
    tempoHint: '每分钟拍数，会写入风格。自动：模型按曲风选择速度；歌曲需要特定快慢时再设置。',
    voiceHint: '谁来唱，用英文词描述："sweet female vocal"（甜美女声）、"raspy male voice"（沙哑男声）。自动：模型根据曲风决定人声。',
    soundHint: '风格的又一个元素：曲风、情绪或乐器，用模型认识的英文词（"lo-fi"、"warm piano" 温暖钢琴）。',
  },
  ja: {
    languageHint: '歌詞を歌う言語。自動：モデルが歌詞から判断します。',
    tempoHint: '1分あたりの拍数で、スタイルに書き込まれます。自動：モデルがジャンルに合うテンポを選びます。速さを決めたいときに設定します。',
    voiceHint: '誰が歌うかを英語で："sweet female vocal"（甘い女性ボーカル）、"raspy male voice"（かすれた男性の声）。自動：モデルがジャンルから声を決めます。',
    soundHint: 'スタイルの要素をもう一つ：ジャンル、雰囲気、楽器を、モデルが知っている英語で（"lo-fi"、"warm piano"）。',
  },
  ko: {
    languageHint: '가사를 부르는 언어. 자동: 모델이 가사를 보고 판단합니다.',
    tempoHint: '분당 박자 수로, 스타일에 적힙니다. 자동: 모델이 장르에 맞는 템포를 고릅니다. 정해진 빠르기가 필요할 때 설정하세요.',
    voiceHint: '누가 부르는지 영어로: "sweet female vocal"(달콤한 여성 보컬), "raspy male voice"(거친 남성 목소리). 자동: 모델이 장르에서 목소리를 정합니다.',
    soundHint: '스타일 요소 하나 더: 장르, 분위기, 악기를 모델이 아는 영어로("lo-fi", "warm piano").',
  },
  pt: ptSongPartHints,
  hu: {
    languageHint: 'Az ének nyelve. Automatikus módban a modell a dalszövegből állapítja meg.',
    tempoHint: 'Percenkénti ütésszám, amely bekerül a stílusleírásba. Automatikusan a modell a műfajhoz igazítja; adott tempóhoz állítsd be kézzel.',
    voiceHint: 'Ki énekel, angol kifejezésekkel: „sweet female vocal”, „raspy male voice”. Automatikusan a modell a műfajhoz igazítja a hangot.',
    soundHint: 'További stíluselem, például műfaj, hangulat vagy hangszer, a modell számára érthető angol kifejezésekkel („lo-fi”, „warm piano”).',
  },
  de: {
    languageHint: 'Die Sprache, in der der Songtext gesungen wird. Automatisch: Das Modell erkennt sie am Songtext.',
    tempoHint: 'Schläge pro Minute, in den Stil geschrieben. Automatisch: Das Modell wählt ein Tempo passend zum Genre; stell es ein, wenn der Song ein bestimmtes Tempo braucht.',
    voiceHint: 'Wer singt, in englischen Wörtern: "sweet female vocal", "raspy male voice". Automatisch: Das Modell leitet die Stimme aus dem Genre ab.',
    soundHint: 'Noch ein Teil des Stils: ein Genre, eine Stimmung oder ein Instrument, in englischen Wörtern, die das Modell kennt ("lo-fi", "warm piano").',
  },
};
