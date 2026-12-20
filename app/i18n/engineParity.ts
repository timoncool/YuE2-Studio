import { ptEngineParityLabels, ptPlanLabel } from './ptExtra';

export const engineParityLabels = {
  en: { realaudio: 'Realaudio decoder', realaudioHint: 'Mothersuperior\'s sound adapter. Auto enables it only with a LoRA trained in the studio.', realaudioHintMore: 'Trained on real recordings with the same author\'s tokenizer. Without it, you get the YuE2 checkpoint sound as the model authors, audio.cpp and ComfyUI render it. Studio LoRAs were trained on top of it, so they need it.', realaudioAuto: 'Auto', realaudioOn: 'On', realaudioOff: 'Off', lyricTiming: 'Words follow the score', lyricTimingHint: 'Each section\'s words wait until the score reaches it, so the voice keeps to the band on a long song or a cover.', transpose: 'Transpose score', transposeHint: 'Semitones before singing. Compose or load a score first; an existing performance cannot be transposed.', vocals: 'Vocals only', vocalsHint: 'Extract the voice after generation with the installed stem separator. The voice is kept in the format below, lossless FLAC or MP3.' },
  ru: { realaudio: 'Декодер realaudio', realaudioHint: 'Адаптер звука от Mothersuperior. «Авто» включает его только под LoRA, обученной в студии.', realaudioHintMore: 'Обучен вместе с токенизатором того же автора на реальных записях. Без него звук — как у чекпоинта YuE2, у авторов модели, в audio.cpp и ComfyUI. LoRA студии учили поверх него, поэтому под ней он нужен.', realaudioAuto: 'Авто', realaudioOn: 'Вкл', realaudioOff: 'Выкл', lyricTiming: 'Текст по ходу партитуры', lyricTimingHint: 'Слова каждой секции ждут, пока партитура до неё дойдёт: голос не уходит от музыки на длинной песне и в кавере.', transpose: 'Транспонировать партитуру', transposeHint: 'Полутона перед пением. Сначала создайте или загрузите партитуру; готовое исполнение не транспонируется.', vocals: 'Только вокал', vocalsHint: 'Выделить голос после генерации установленной моделью разделения. Голос сохраняется в формате ниже — FLAC без потерь или MP3.' },
  zh: { realaudio: 'realaudio 解码器', realaudioHint: 'Mothersuperior 的声音适配器。“自动”仅在使用工作室训练的 LoRA 时开启。', realaudioHintMore: '此适配器与同一作者的分词器一起在真实录音上训练。关闭后，声音与模型作者、audio.cpp 和 ComfyUI 使用 YuE2 检查点生成的原声相同。工作室的 LoRA 是在此适配器之上训练的，因此使用这些 LoRA 时需要它。', realaudioAuto: '自动', realaudioOn: '开', realaudioOff: '关', lyricTiming: '歌词跟随乐谱', lyricTimingHint: '每个段落的歌词等乐谱进行到该段落时才出现，长歌曲和翻唱中人声不会脱离伴奏。', transpose: '乐谱移调', transposeHint: '演唱前移动的半音数。请先创作或加载乐谱；已有演奏不能移调。', vocals: '仅人声', vocalsHint: '生成后使用已安装的分轨模型提取人声。人声按下方格式保存：无损 FLAC 或 MP3。' },
  ja: { realaudio: 'realaudio デコーダー', realaudioHint: 'Mothersuperior の音声アダプターです。「自動」では、スタジオで学習した LoRA を使うときだけオンになります。', realaudioHintMore: '同じ作者のトークナイザーとともに、実際の録音で学習しています。オフにすると、モデル作者の環境や audio.cpp、ComfyUI と同じ YuE2 チェックポイントの音になります。スタジオの LoRA はこのアダプターを前提に学習しているため、使用時に必要です。', realaudioAuto: '自動', realaudioOn: 'オン', realaudioOff: 'オフ', lyricTiming: '歌詞を楽譜に合わせる', lyricTimingHint: '各セクションの歌詞は楽譜がそこに達するまで待つので、長い曲やカバーでも声が伴奏からずれません。', transpose: '楽譜の移調', transposeHint: '歌唱前に移動する半音数。先に楽譜を作成または読み込んでください。既存の演奏は移調できません。', vocals: 'ボーカルのみ', vocalsHint: '生成後、インストール済みの分離モデルで声を抽出します。声は下の形式（ロスレス FLAC または MP3）で保存されます。' },
  ko: { realaudio: 'realaudio 디코더', realaudioHint: 'Mothersuperior의 오디오 어댑터입니다. 「자동」에서는 스튜디오에서 학습한 LoRA를 사용할 때만 켜집니다.', realaudioHintMore: '같은 제작자의 토크나이저와 함께 실제 녹음으로 학습되었습니다. 끄면 모델 제작자, audio.cpp, ComfyUI에서와 같은 YuE2 체크포인트 소리가 납니다. 스튜디오의 LoRA는 이 어댑터를 바탕으로 학습했으므로 사용할 때도 어댑터가 필요합니다.', realaudioAuto: '자동', realaudioOn: '켜기', realaudioOff: '끄기', lyricTiming: '가사를 악보에 맞추기', lyricTimingHint: '각 섹션의 가사는 악보가 그 섹션에 이를 때까지 기다리므로, 긴 곡이나 커버에서도 목소리가 반주에서 벗어나지 않습니다.', transpose: '악보 조옮김', transposeHint: '노래하기 전에 이동할 반음 수. 먼저 악보를 만들거나 불러오세요. 기존 연주는 조옮김할 수 없습니다.', vocals: '보컬만', vocalsHint: '생성 후 설치된 분리 모델로 목소리를 추출합니다. 목소리는 아래 형식(무손실 FLAC 또는 MP3)으로 저장됩니다.' },
  pt: {
    ...ptEngineParityLabels,
    realaudioHint: 'Adaptador de áudio de Mothersuperior. Em «Auto», só é ligado com uma LoRA treinada no estúdio.',
    realaudioHintMore: 'Foi treinado em gravações reais junto com o tokenizador do mesmo autor. Sem ele, o som é o do checkpoint YuE2, como na versão dos autores do modelo, no audio.cpp e no ComfyUI. As LoRAs do estúdio foram treinadas sobre esse adaptador e precisam dele.',
  },
  hu: {
    realaudio: 'Realaudio-dekóder',
    realaudioHint: 'Mothersuperior hangadaptere. Automatikus módban csak a stúdióban tanított LoRA mellett kapcsol be.',
    realaudioHintMore: 'Valódi felvételeken tanították, ugyanannak a szerzőnek a tokenizálójával együtt. Nélküle a hangzás a YuE2 ellenőrzőpontjáé, ahogy a modell szerzőinél, az audio.cpp-ben és a ComfyUI-ban. A stúdió LoRA-it erre tanították, ezért mellettük szükség van rá.',
    realaudioAuto: 'Automatikus', realaudioOn: 'Be', realaudioOff: 'Ki',
    lyricTiming: 'A szöveg követi a kottát',
    lyricTimingHint: 'A szakasz szavai akkor kezdődnek, amikor a kotta odaér, így az ének hosszú dalban és feldolgozásban is együtt halad a kísérettel.',
    transpose: 'Kotta transzponálása',
    transposeHint: 'Félhangok éneklés előtt. Előbb komponálj vagy tölts be kottát; kész előadás nem transzponálható.',
    vocals: 'Csak ének',
    vocalsHint: 'Létrehozás után a telepített sávszétválasztó kiemeli az éneket. A hang az alább választott formátumban marad meg: veszteségmentes FLAC vagy MP3.',
  },
  de: { realaudio: 'Realaudio-Decoder', realaudioHint: 'Realaudio-Adapter von Mothersuperior. „Auto“ schaltet ihn nur mit einer im Studio trainierten LoRA ein.', realaudioHintMore: 'Der Adapter wurde zusammen mit dem Tokenizer desselben Autors an echten Aufnahmen trainiert. Ohne ihn klingt der YuE2-Checkpoint so, wie ihn die Modellautoren, audio.cpp und ComfyUI rendern. Die LoRAs des Studios wurden mit diesem Adapter trainiert und brauchen ihn deshalb.', realaudioAuto: 'Auto', realaudioOn: 'An', realaudioOff: 'Aus', lyricTiming: 'Wörter folgen der Partitur', lyricTimingHint: 'Die Wörter jedes Abschnitts warten, bis die Partitur ihn erreicht, damit die Stimme bei einem langen Song oder einem Cover bei der Band bleibt.', transpose: 'Partitur transponieren', transposeHint: 'Halbtöne vor dem Singen. Komponiere oder lade zuerst eine Partitur; eine vorhandene Darbietung lässt sich nicht transponieren.', vocals: 'Nur Gesang', vocalsHint: 'Nach der Generierung die Stimme mit dem installierten Stem-Separator herauslösen. Die Stimme wird im Format unten gespeichert, verlustfreies FLAC oder MP3.' },
  sl: {
    realaudio: 'Dekoder Realaudio',
    realaudioHint: 'Adapter Realaudio avtorja Mothersuperior. „Samodejno“ ga vklopi le z LoRA, trenirano v studiu.',
    realaudioHintMore: 'Adapter je bil skupaj s tokenizatorjem istega avtorja treniran na pravih posnetkih. Brez njega kontrolna točka YuE2 zveni tako, kot jo izdelajo avtorji modela, audio.cpp in ComfyUI. LoRA studia so bile trenirane s tem adapterjem in ga zato potrebujejo.',
    realaudioAuto: 'Samodejno',
    realaudioOn: 'Vklopljeno',
    realaudioOff: 'Izklopljeno',
    lyricTiming: 'Besede sledijo notnemu zapisu',
    lyricTimingHint: 'Besede vsakega dela počakajo, da ga notni zapis doseže, da glas pri dolgi pesmi ali priredbi ostane z zasedbo.',
    transpose: 'Transponiraj notni zapis',
    transposeHint: 'Poltoni pred petjem. Najprej sestavite ali naložite notni zapis; obstoječe izvedbe ni mogoče transponirati.',
    vocals: 'Samo vokal',
    vocalsHint: 'Po ustvarjanju z nameščenim ločevalnikom stez izloči glas. Glas se shrani v spodnjem formatu, FLAC brez izgub ali MP3.',
  },
};
export const planLabels = { en: 'Score plans', ru: 'Варианты партитуры', zh: '乐谱方案', ja: '楽譜の候補', ko: '악보 후보', pt: ptPlanLabel, hu: 'Kottatervek', de: 'Partiturvarianten', sl: 'Različice notnega zapisa' };
