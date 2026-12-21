import type { Language } from './translations';

type TagChoice = Record<'label' | 'hint' | 'off' | 'abc' | 'tokens' | 'locked', string>;

export const yueTagChoice: Record<Language | 'sl', TagChoice> = {
  en: {
    label: 'Follow the structure of the lyrics',
    hint: 'Use tags like [Verse] and [Chorus] to plan the song.',
    off: 'Turn on planning to use tags.', abc: 'The ABC score sets the structure.',
    tokens: 'Semantic tokens replace planning.', locked: 'The score is locked.',
  },
  ru: {
    label: 'Повторять структуру текста по меткам',
    hint: 'Метки [Verse] и [Chorus] задают порядок куплетов и припевов.',
    off: 'Чтобы использовать метки, включите планирование.', abc: 'Структуру задаёт партитура ABC.',
    tokens: 'Вместо плана используются семантические токены.', locked: 'Партитура заблокирована.',
  },
  zh: {
    label: '按歌词标签安排歌曲结构',
    hint: '用 [Verse] 和 [Chorus] 等标签规划歌曲。',
    off: '请开启规划以使用标签。', abc: '歌曲结构由 ABC 乐谱决定。',
    tokens: '使用语义令牌时会跳过规划。', locked: '乐谱已锁定。',
  },
  ja: {
    label: '歌詞のタグに沿って曲を構成する',
    hint: '[Verse] や [Chorus] などのタグで曲を構成します。',
    off: 'タグを使うにはプランニングを有効にしてください。', abc: 'ABC 楽譜が曲の構成を決めます。',
    tokens: 'プランの代わりに意味トークンを使います。', locked: '楽譜がロックされています。',
  },
  ko: {
    label: '가사 태그에 따라 곡 구성하기',
    hint: '[Verse], [Chorus] 등의 태그로 곡을 구성합니다.',
    off: '태그를 사용하려면 계획 기능을 켜세요.', abc: 'ABC 악보가 곡의 구조를 결정합니다.',
    tokens: '계획 대신 의미 토큰을 사용합니다.', locked: '악보가 잠겨 있습니다.',
  },
  pt: {
    label: 'Seguir a estrutura das etiquetas da letra',
    hint: 'Use etiquetas como [Verse] e [Chorus] para planear a música.',
    off: 'Ative o planeamento para usar etiquetas.', abc: 'A partitura ABC define a estrutura.',
    tokens: 'Os tokens semânticos substituem o plano.', locked: 'A partitura está bloqueada.',
  },
  hu: {
    label: 'A dalszöveg címkéi szerinti szerkezet',
    hint: 'A [Verse] és a [Chorus] címkék adják meg a dal szerkezetét.',
    off: 'A címkékhez kapcsold be a tervezést.', abc: 'Az ABC-kotta határozza meg a szerkezetet.',
    tokens: 'A szemantikai tokenek helyettesítik a tervet.', locked: 'A kotta zárolva van.',
  },
  de: {
    label: 'Den Tags im Songtext folgen',
    hint: 'Tags wie [Verse] und [Chorus] geben den Aufbau vor.',
    off: 'Aktiviere die Planung, um Tags zu nutzen.', abc: 'Die ABC-Partitur gibt den Aufbau vor.',
    tokens: 'Semantische Token ersetzen die Planung.', locked: 'Die Partitur ist gesperrt.',
  },
  sl: {
    label: 'Sledi zgradbi besedila po oznakah',
    hint: 'Oznake, kot sta [Verse] in [Chorus], določajo zgradbo pesmi.',
    off: 'Za uporabo oznak vklopite načrtovanje.', abc: 'Zgradbo določa partitura ABC.',
    tokens: 'Semantični žetoni nadomestijo načrtovanje.', locked: 'Partitura je zaklenjena.',
  },
};
