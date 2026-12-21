import type { Guide } from './trainingGuide';
import type { Language } from './translations';

export const flashTrainingGuide: Record<Language | 'sl', Required<Pick<Guide, 'title' | 'intro' | 'sections'>>> = {
  en: {
    title: 'ACE Music V1 Flash · LoRA',
    intro: 'Train a LoRA on your own recordings. This does not guarantee a copy of a voice.',
    sections: [
      {
        title: 'Prepare your tracks',
        steps: [
          'Select ACE Music V1 Flash · HOT-Step. Install the compatible package for recordings when Studio prompts you. You need a supported NVIDIA GPU with CUDA.',
          'Build a dataset from your own recordings, up to 600 seconds each. Remove duplicates and damaged files.',
          'Describe the style of each track. Add lyrics or mark it as instrumental. Optionally set a rare trigger word for the dataset. A style filter includes only matching tracks.',
          'If any fields are blank, click “Fill in what is missing”. A connected audio model describes the style, and speech recognition (ASR), if enabled, transcribes the lyrics. Mark tracks without lyrics as instrumental. Review and correct the results by hand before training.',
        ],
      },
      {
        title: 'Choose a LoRA target',
        steps: [
          'LM learns musical sequences. DiT learns how to render sound. They produce different adapters.',
          'LM only: at 25 tokens per second, a 512-token window needs at least 20.48 seconds. For shorter clips, choose a smaller supported window or use longer recordings.',
          'For LM, reserve fewer tracks for validation than remain eligible after filtering. With two eligible tracks, reserve 0 or 1.',
        ],
      },
      {
        title: 'Before you start',
        checklist: [
          'My recordings are intact, unique and labelled.',
          'The target is correct. For LM, at least one usable track remains for training.',
        ],
      },
      {
        title: 'Train and resume',
        steps: [
          'Start training and save intermediate checkpoints.',
          'To resume, keep the run directory, prepared data and both files from the same step: the adapter and optimizer state. The finished LoRA alone cannot restore training.',
          'If CUDA is active and the step counter is advancing, there’s no need to fill all video memory. Memory usage and GPU utilization measure different things.',
        ],
      },
      {
        title: 'Apply the adapter',
        steps: [
          'For generation, select a compatible HOT-Step Flash profile that supports LoRA.',
          'Select the saved adapter for the matching target (LM or DiT). Add the trigger word to the style if you set one, then start generation.',
        ],
      },
      {
        title: 'Troubleshooting',
        list: [
          'No usable tracks? Check the style filter and, for LM, clip length, window and validation count.',
          'Adapter missing? Check the package, profile and target. Make sure saving has finished.',
        ],
      },
    ],
  },
  ru: {
    title: 'ACE Music V1 Flash · LoRA',
    intro: 'Обучите LoRA на своих записях. Точное воспроизведение голоса не гарантируется.',
    sections: [
      {
        title: 'Подготовьте треки',
        steps: [
          'Выберите ACE Music V1 Flash · HOT-Step. По предложению студии установите совместимый комплект для записей. Нужна поддерживаемая видеокарта NVIDIA с CUDA.',
          'Соберите набор из своих записей длительностью до 600 секунд каждая. Уберите дубли и повреждённые файлы.',
          'Укажите стиль каждого трека. Добавьте слова песни или отметьте инструментальную запись. При желании задайте для набора редкое слово-триггер. Фильтр по стилю оставляет только совпадения.',
          'Если заполнены не все поля, нажмите «Заполнить недостающее». Подключённая модель прослушает запись и опишет стиль, а распознавание речи (ASR), если оно включено, даст текст песни. Треки без слов отметьте как инструментальные. Перед обучением проверьте разметку и вручную исправьте ошибки.',
        ],
      },
      {
        title: 'Выберите цель LoRA',
        steps: [
          'LM учится строить музыкальные последовательности, а DiT — отрисовывать звук. Для них создаются разные адаптеры.',
          'Только для LM: при 25 токенах в секунду окно в 512 токенов требует не менее 20,48 с. Если запись короче, выберите меньшее допустимое окно или возьмите запись длиннее.',
          'Для LM отложите на проверку меньше треков, чем осталось подходящих после фильтрации. Из двух отложите 0 или 1.',
        ],
      },
      {
        title: 'Перед запуском',
        checklist: [
          'Записи целы, дубли удалены, стили и тексты проверены.',
          'Цель выбрана верно. Для LM на обучение остался хотя бы один подходящий трек.',
        ],
      },
      {
        title: 'Обучение и продолжение',
        steps: [
          'Запустите обучение и сохраняйте промежуточные шаги.',
          'Чтобы продолжить, сохраните каталог запуска, подготовленные данные и оба файла одного шага: адаптер и состояние оптимизатора. Одной готовой LoRA для продолжения недостаточно.',
          'Если CUDA активна и счётчик шагов растёт, занимать всю видеопамять не нужно. Объём занятой памяти и загрузка GPU — разные показатели.',
        ],
      },
      {
        title: 'Примените адаптер',
        steps: [
          'Для генерации выберите совместимый профиль HOT-Step Flash с поддержкой LoRA.',
          'Выберите сохранённый адаптер нужного типа (LM или DiT). Если задавали триггер, добавьте его к стилю и запустите генерацию.',
        ],
      },
      {
        title: 'Устранение ошибок',
        list: [
          'Нет подходящих треков? Проверьте фильтр по стилю, а для LM ещё и длину записей, окно и число треков для проверки.',
          'Адаптер не виден? Проверьте комплект, профиль и цель. Убедитесь, что сохранение завершено.',
        ],
      },
    ],
  },
  de: {
    title: 'ACE Music V1 Flash · LoRA',
    intro: 'Trainieren Sie eine LoRA mit eigenen Aufnahmen. Eine exakte Kopie der Stimme ist nicht garantiert.',
    sections: [
      {
        title: 'Aufnahmen vorbereiten',
        steps: [
          'Wählen Sie ACE Music V1 Flash · HOT-Step. Installieren Sie das von Studio vorgeschlagene kompatible Paket für Aufnahmen. Sie benötigen eine unterstützte NVIDIA-Grafikkarte mit CUDA.',
          'Erstellen Sie einen Datensatz aus eigenen Aufnahmen von jeweils höchstens 600 Sekunden. Entfernen Sie Duplikate und beschädigte Dateien.',
          'Beschreiben Sie den Stil jedes Stücks. Ergänzen Sie den Liedtext oder markieren Sie das Stück als instrumental. Optional können Sie ein seltenes Schlüsselwort für den Datensatz festlegen. Der Stilfilter lässt nur Treffer zu.',
          'Sind noch Felder leer, klicken Sie auf „Fehlendes ergänzen“. Ein verbundenes Audiomodell beschreibt den Stil, die Spracherkennung (ASR) schreibt den Liedtext mit, sofern sie aktiviert ist. Markieren Sie Stücke ohne Text als instrumental. Prüfen und korrigieren Sie die Angaben vor dem Training von Hand.',
        ],
      },
      {
        title: 'LoRA-Ziel wählen',
        steps: [
          'LM lernt musikalische Sequenzen, DiT die Klangerzeugung. Dafür entstehen unterschiedliche Adapter.',
          'Nur für LM: Bei 25 Tokens pro Sekunde braucht ein Fenster mit 512 Tokens mindestens 20,48 Sekunden. Wählen Sie bei kürzeren Aufnahmen ein kleineres zulässiges Fenster oder längere Aufnahmen.',
          'Reservieren Sie für LM weniger Stücke zur Validierung, als nach dem Filtern geeignet sind. Bei zwei Stücken sind das 0 oder 1.',
        ],
      },
      {
        title: 'Vor dem Start',
        checklist: [
          'Die Aufnahmen sind intakt, eindeutig und beschriftet.',
          'Das Ziel stimmt. Für LM bleibt mindestens ein geeignetes Stück zum Trainieren.',
        ],
      },
      {
        title: 'Training starten und fortsetzen',
        steps: [
          'Starten Sie das Training und speichern Sie Zwischenstände.',
          'Bewahren Sie zum Fortsetzen das Laufverzeichnis, die vorbereiteten Daten und beide Dateien desselben Schritts auf: Adapter und Optimiererzustand. Die fertige LoRA allein reicht nicht aus.',
          'Wenn CUDA aktiv ist und der Schrittzähler weiterläuft, muss der Grafikspeicher nicht voll sein. Speicherbelegung und GPU-Auslastung sind unterschiedliche Messwerte.',
        ],
      },
      {
        title: 'Adapter anwenden',
        steps: [
          'Wählen Sie zur Generierung ein kompatibles HOT-Step Flash-Profil mit LoRA-Unterstützung.',
          'Wählen Sie den gespeicherten Adapter für das passende Ziel (LM oder DiT). Ergänzen Sie gegebenenfalls das Schlüsselwort im Stil und starten Sie die Generierung.',
        ],
      },
      {
        title: 'Fehler beheben',
        list: [
          'Keine passenden Stücke? Prüfen Sie den Stilfilter und bei LM auch Aufnahmelänge, Fenster und Anzahl der Validierungsstücke.',
          'Adapter nicht sichtbar? Prüfen Sie Paket, Profil und Ziel sowie den Abschluss des Speichervorgangs.',
        ],
      },
    ],
  },
  pt: {
    title: 'ACE Music V1 Flash · LoRA',
    intro: 'Treine uma LoRA com suas próprias gravações. Não há garantia de reproduzir a voz com exatidão.',
    sections: [
      {
        title: 'Prepare as faixas',
        steps: [
          'Selecione ACE Music V1 Flash · HOT-Step. Instale o pacote compatível para gravações sugerido pelo estúdio. É preciso ter uma placa NVIDIA compatível com CUDA e aceita pelo estúdio.',
          'Crie um conjunto com suas gravações de até 600 segundos cada. Remova duplicatas e arquivos danificados.',
          'Descreva o estilo de cada faixa. Adicione a letra ou marque a faixa como instrumental. Se quiser, defina uma palavra rara como gatilho do conjunto. O filtro de estilo mantém apenas as faixas correspondentes.',
          'Se houver campos em branco, clique em “Completar o que falta”. O modelo de áudio, se conectado, descreve o estilo. O reconhecimento de fala (ASR), se ativado, transcreve a letra. Marque as faixas sem letra como instrumentais. Antes do treino, confira os dados e corrija os erros manualmente.',
        ],
      },
      {
        title: 'Escolha o alvo da LoRA',
        steps: [
          'O LM aprende sequências musicais e o DiT aprende a renderizar o som. Cada um gera um adaptador diferente.',
          'Só para LM: a 25 tokens por segundo, uma janela de 512 tokens exige pelo menos 20,48 segundos. Para trechos curtos, escolha uma janela menor permitida ou gravações mais longas.',
          'Para LM, reserve para validação menos faixas do que o total de faixas aptas após a filtragem. Se restarem duas, reserve 0 ou 1.',
        ],
      },
      {
        title: 'Antes de começar',
        checklist: [
          'As gravações estão íntegras, sem duplicatas e com as descrições preenchidas.',
          'O alvo está correto. Para LM, sobrou pelo menos uma faixa apta para treino.',
        ],
      },
      {
        title: 'Treine e retome',
        steps: [
          'Inicie o treino e salve etapas intermediárias.',
          'Para retomar, mantenha a pasta da execução, os dados preparados e os dois arquivos da mesma etapa: o adaptador e o estado do otimizador. A LoRA pronta não basta para retomar o treino.',
          'Com CUDA ativa e o contador de etapas avançando, não é preciso ocupar toda a memória de vídeo. A memória ocupada e a utilização da GPU são medidas diferentes.',
        ],
      },
      {
        title: 'Aplique o adaptador',
        steps: [
          'Para gerar música, escolha um perfil HOT-Step Flash compatível com LoRA.',
          'Selecione o adaptador salvo para o alvo correto (LM ou DiT). Se definiu uma palavra de gatilho, adicione-a ao estilo. Inicie a geração.',
        ],
      },
      {
        title: 'Resolução de problemas',
        list: [
          'Nenhuma faixa apta? Confira o filtro de estilo e, para LM, a duração, a janela e a quantidade de faixas para validação.',
          'O adaptador não aparece? Confira o pacote, o perfil e o alvo. Verifique se o salvamento terminou.',
        ],
      },
    ],
  },
  hu: {
    title: 'ACE Music V1 Flash · LoRA',
    intro: 'Taníts LoRA-adaptert saját felvételeiddel. Az énekhang pontos másolása nem garantált.',
    sections: [
      {
        title: 'A felvételek előkészítése',
        steps: [
          'Válaszd az ACE Music V1 Flash · HOT-Step modellt. Telepítsd a stúdió által a felvételekhez javasolt kompatibilis csomagot. Támogatott, CUDA-képes NVIDIA videokártya szükséges.',
          'Állíts össze adathalmazt saját, egyenként legfeljebb 600 másodperces felvételeidből. Távolítsd el a másolatokat és a sérült fájlokat.',
          'Add meg minden szám stílusát és dalszövegét, vagy jelöld hangszeresnek, ha nincs benne ének. Az adathalmazhoz egy ritka hívószót is megadhatsz. A stílusszűrő csak az egyező számokat tartja meg.',
          'Ha maradt üres mező, kattints a „Hiányok kitöltése” gombra. A csatlakoztatott hangmodell leírja a stílust, a beszédfelismerés (ASR) pedig leírja a dalszöveget, ha be van kapcsolva. A szöveg nélküli számokat jelöld hangszeresnek. Tanítás előtt ellenőrizd az adatokat, és kézzel javítsd a hibákat.',
        ],
      },
      {
        title: 'A LoRA céljának kiválasztása',
        steps: [
          'Az LM zenei sorozatokat tanul, a DiT a hang előállítását tanulja meg. Külön adapter készül hozzájuk.',
          'Csak LM esetén: másodpercenként 25 tokennel egy 512 tokenes ablakhoz legalább 20,48 másodperc kell. Rövidebb felvételnél válassz kisebb megengedett ablakot vagy hosszabb felvételt.',
          'LM esetén kevesebb számot tegyél félre ellenőrzésre, mint ahány alkalmas szám a szűrés után maradt. Két számból 0 vagy 1 tehető félre.',
        ],
      },
      {
        title: 'Indítás előtt',
        checklist: [
          'A felvételek épek, nincs ismétlődés, és minden adatot megadtam.',
          'A cél megfelelő. Az LM tanításához maradt legalább egy alkalmas szám.',
        ],
      },
      {
        title: 'Tanítás és folytatás',
        steps: [
          'Indítsd el a tanítást, és ments köztes állapotokat.',
          'A folytatáshoz őrizd meg a futás mappáját, az előkészített adatokat és ugyanazon lépés két fájlját: az adaptert és az optimalizáló állapotát. A kész LoRA önmagában nem elég.',
          'Ha a CUDA aktív és a lépésszámláló halad, nem kell megtölteni a videomemóriát. A foglalt memória mennyisége és a GPU kihasználtsága két külön mutató.',
        ],
      },
      {
        title: 'Az adapter alkalmazása',
        steps: [
          'A zenegeneráláshoz válassz kompatibilis, LoRA-t támogató HOT-Step Flash profilt.',
          'Válaszd ki a célhoz (LM vagy DiT) illő mentett adaptert. Ha megadtál hívószót, add hozzá a stílushoz, majd indítsd el a generálást.',
        ],
      },
      {
        title: 'Hibaelhárítás',
        list: [
          'Nincs alkalmas szám? Ellenőrizd a stílusszűrőt, LM esetén a felvételek hosszát, az ablakméretet és a félretett számok mennyiségét is.',
          'Nem látszik az adapter? Ellenőrizd a csomagot, a profilt és a célt. Győződj meg róla, hogy a mentés befejeződött.',
        ],
      },
    ],
  },
  zh: {
    title: 'ACE Music V1 Flash · LoRA',
    intro: '用自己的录音训练 LoRA。训练不保证能精确复现人声。',
    sections: [
      {
        title: '准备曲目',
        steps: [
          '选择 ACE Music V1 Flash · HOT-Step。按工作室提示安装适用于录音的兼容组件包。需要受支持的 NVIDIA 显卡和 CUDA。',
          '用自己的录音建立数据集，每段最长 600 秒。移除重复或损坏的文件。',
          '为每首曲目填写风格，添加歌词或标记为纯音乐。可以为数据集设置一个少见的词作为触发词。风格筛选器只保留匹配的曲目。',
          '如果有字段未填写，请点击“补全缺失内容”。已连接的音频模型会听取录音并描述风格，启用语音识别（ASR）后还可转写歌词。没有歌词的曲目请标记为纯音乐。训练前请核对并手动纠正错误。',
        ],
      },
      {
        title: '选择 LoRA 训练目标',
        steps: [
          'LM 学习音乐序列，DiT 学习如何渲染声音。两者生成不同的适配器。',
          '仅适用于 LM：每秒 25 个词元，512 个词元的窗口需要至少 20.48 秒的录音。录音太短时，请选择允许的较小窗口或换用更长的录音。',
          '训练 LM 时，预留的验证曲目数必须小于筛选后符合条件的曲目总数。如果只有两首，可预留 0 或 1 首。',
        ],
      },
      {
        title: '开始前检查',
        checklist: [
          '录音完好、没有重复，曲目信息已填好。',
          '目标正确。训练 LM 时至少留有一首合格曲目用于训练。',
        ],
      },
      {
        title: '训练与续训',
        steps: [
          '启动训练，定期保存中间检查点。',
          '如需续训，请保留运行目录、预处理后的数据和同一步的两个文件：适配器和优化器状态。仅有训练好的 LoRA 无法恢复训练。',
          '只要 CUDA 已启用且训练步数在增加，就不必占满显存。显存占用量和 GPU 利用率是两个不同的指标。',
        ],
      },
      {
        title: '使用适配器',
        steps: [
          '生成音乐时，选择支持 LoRA 的兼容 HOT-Step Flash 配置。',
          '选择已保存且与目标（LM 或 DiT）匹配的适配器。如果设置过触发词，将其加到风格中，然后开始生成。',
        ],
      },
      {
        title: '排查问题',
        list: [
          '没有可用曲目？检查风格筛选条件。对于 LM，还要检查录音长度、窗口大小和验证曲目数。',
          '找不到适配器？检查组件包、配置和训练目标，并确认保存已完成。',
        ],
      },
    ],
  },
  ja: {
    title: 'ACE Music V1 Flash · LoRA',
    intro: '自分の録音で LoRA を学習させます。声を正確に再現できるとは限りません。',
    sections: [
      {
        title: '楽曲の準備',
        steps: [
          'ACE Music V1 Flash · HOT-Step を選び、スタジオの案内に従って録音用の互換パッケージをインストールします。CUDA が使えるサポート対象の NVIDIA GPU が必要です。',
          '自分の録音を集めてデータセットを作ります。各録音は最長 600 秒です。重複や破損のあるファイルは除きます。',
          '各曲のスタイルを記入し、歌詞を入力するか、インストゥルメンタルに指定します。必要なら珍しい単語をデータセットのトリガーワードにします。スタイルの絞り込みでは一致した曲だけが残ります。',
          '空欄があれば「足りないものを埋める」を押します。音声モデルが接続されていれば録音からスタイルを記述し、音声認識（ASR）が有効なら歌詞を書き起こします。歌詞のない曲はインストゥルメンタルに指定します。学習前に内容を確認し、誤りは手動で修正します。',
        ],
      },
      {
        title: 'LoRA の学習対象',
        steps: [
          'LM は音楽の系列を、DiT は音のレンダリングを学習します。作成されるアダプターは別々です。',
          'LM のみ：毎秒 25 トークンなので、512 トークンのウィンドウには最低 20.48 秒必要です。短すぎる場合は設定可能な小さいウィンドウか、より長い録音を選びます。',
          'LM では検証用の曲数を、絞り込み後に条件を満たす曲数より少なくします。2 曲なら検証用は 0 または 1 曲です。',
        ],
      },
      {
        title: '開始前の確認',
        checklist: [
          '録音に破損や重複がなく、各曲の情報を入力した。',
          '学習対象が正しい。LM では学習に使える曲が最低 1 曲残っている。',
        ],
      },
      {
        title: '学習の開始と再開',
        steps: [
          '学習を開始し、途中のチェックポイントを保存します。',
          '再開には実行フォルダー、準備済みのデータ、同じステップのアダプターとオプティマイザー状態の両ファイルを残します。完成した LoRA だけでは再開できません。',
          'CUDA が有効でステップ数が増えていれば、ビデオメモリを使い切る必要はありません。メモリ使用量と GPU 使用率は別の指標です。',
        ],
      },
      {
        title: 'アダプターの適用',
        steps: [
          '音楽の生成には、LoRA に対応する互換性のある HOT-Step Flash プロファイルを選びます。',
          '対象（LM または DiT）に合う保存済みアダプターを選びます。トリガーワードを設定した場合はスタイルに追加し、生成を開始します。',
        ],
      },
      {
        title: 'トラブルの対処',
        list: [
          '使える曲がない場合はスタイルの絞り込みを確認します。LM では録音の長さ、ウィンドウ幅、検証用の曲数も確認します。',
          'アダプターが表示されない場合はパッケージ、プロファイル、学習対象を確認し、保存が完了したか確かめます。',
        ],
      },
    ],
  },
  ko: {
    title: 'ACE Music V1 Flash · LoRA',
    intro: '직접 녹음한 곡으로 LoRA를 학습합니다. 목소리가 똑같이 재현된다는 보장은 없습니다.',
    sections: [
      {
        title: '곡 준비',
        steps: [
          'ACE Music V1 Flash · HOT-Step을 선택하고 스튜디오에서 안내하는 녹음용 호환 패키지를 설치하세요. CUDA를 사용할 수 있는 지원 대상 NVIDIA GPU가 필요합니다.',
          '직접 녹음한 곡으로 데이터 세트를 만드세요. 곡당 최대 600초이며 중복되거나 손상된 파일은 제외하세요.',
          '곡마다 스타일을 입력하고 가사를 넣거나 연주곡으로 표시하세요. 원하면 데이터 세트에 드문 단어를 트리거로 지정하세요. 스타일 필터는 일치하는 곡만 남깁니다.',
          '빈칸이 있으면 ‘빠진 것 채우기’를 누르세요. 오디오 모델이 연결되어 있으면 녹음을 듣고 스타일을 설명하고, 음성 인식(ASR)이 켜져 있으면 가사를 받아씁니다. 가사가 없는 곡은 연주곡으로 표시하세요. 학습 전에 결과를 확인하고 오류를 직접 수정하세요.',
        ],
      },
      {
        title: 'LoRA 학습 대상 선택',
        steps: [
          'LM은 음악 시퀀스를, DiT는 소리를 렌더링하는 방법을 학습합니다. 서로 다른 어댑터가 만들어집니다.',
          'LM에만 해당합니다. 초당 25토큰이므로 512토큰 창에는 최소 20.48초가 필요합니다. 너무 짧으면 허용되는 더 작은 창을 선택하거나 더 긴 녹음을 사용하세요.',
          'LM에서는 검증용 곡 수가 필터링 후 남은 적합한 곡 수보다 적어야 합니다. 두 곡이라면 검증용으로 0곡 또는 1곡을 지정하세요.',
        ],
      },
      {
        title: '시작 전 확인',
        checklist: [
          '녹음 파일에 손상이나 중복이 없고 곡 정보를 입력했습니다.',
          '학습 대상이 맞습니다. LM의 경우 학습에 쓸 수 있는 곡이 한 곡 이상 남았습니다.',
        ],
      },
      {
        title: '학습 시작 및 재개',
        steps: [
          '학습을 시작하고 중간 체크포인트를 저장하세요.',
          '재개하려면 실행 폴더, 준비된 데이터, 같은 단계에서 저장한 어댑터와 옵티마이저 상태 파일을 모두 보관하세요. 완성된 LoRA만으로는 학습을 재개할 수 없습니다.',
          'CUDA가 활성화되어 있고 단계 수가 늘고 있다면 비디오 메모리를 모두 쓸 필요는 없습니다. 메모리 사용량과 GPU 사용률은 서로 다른 지표입니다.',
        ],
      },
      {
        title: '어댑터 적용',
        steps: [
          '음악을 생성할 때 LoRA를 지원하는 호환 HOT-Step Flash 프로필을 선택하세요.',
          '대상(LM 또는 DiT)에 맞는 저장된 어댑터를 선택하세요. 트리거를 지정했다면 스타일에 추가한 뒤 생성을 시작하세요.',
        ],
      },
      {
        title: '문제 해결',
        list: [
          '사용할 곡이 없나요? 스타일 필터를 확인하세요. LM이라면 녹음 길이와 창 크기, 검증용 곡 수도 확인하세요.',
          '어댑터가 보이지 않나요? 패키지, 프로필, 학습 대상을 확인하고 저장이 끝났는지 확인하세요.',
        ],
      },
    ],
  },
  sl: {
    title: 'ACE Music V1 Flash · LoRA',
    intro: 'Natrenirajte LoRA na lastnih posnetkih. Natančna poustvaritev glasu ni zagotovljena.',
    sections: [
      {
        title: 'Priprava skladb',
        steps: [
          'Izberite ACE Music V1 Flash · HOT-Step. Namestite združljiv paket za posnetke, ki ga predlaga studio. Potrebujete podprto grafično kartico NVIDIA s podporo za CUDA.',
          'Sestavite nabor lastnih posnetkov, dolgih največ 600 sekund vsak. Odstranite dvojnike in poškodovane datoteke.',
          'Opišite slog vsake skladbe. Dodajte besedilo ali označite skladbo kot instrumentalno. Po želji za nabor izberite redko sprožilno besedo. Filter sloga ohrani le skladbe, ki se ujemajo.',
          'Če so nekatera polja prazna, kliknite »Dopolni, kar manjka«. Če je zvočni model povezan, posluša posnetek in opiše slog. Če je prepoznavanje govora (ASR) vključeno, prepiše besedilo. Skladbe brez besedila označite kot instrumentalne. Pred treniranjem preverite podatke in ročno popravite napake.',
        ],
      },
      {
        title: 'Izbira cilja LoRA',
        steps: [
          'LM se uči glasbenih zaporedij, DiT pa upodabljanja zvoka. Nastaneta različna adapterja.',
          'Samo za LM: pri hitrosti 25 žetonov na sekundo zahteva okno s 512 žetoni vsaj 20,48 sekunde. Če je posnetek prekratek, izberite manjše dovoljeno okno ali daljši posnetek.',
          'Pri LM za preverjanje namenite manj skladb, kot jih po filtriranju ustreza pogojem. Če ostaneta dve, izberite 0 ali 1.',
        ],
      },
      {
        title: 'Pred začetkom',
        checklist: [
          'Posnetki so nepoškodovani, brez dvojnikov in opremljeni z opisi.',
          'Cilj je pravilen. Za treniranje LM je ostala vsaj ena primerna skladba.',
        ],
      },
      {
        title: 'Treniranje in nadaljevanje',
        steps: [
          'Začnite treniranje in shranjujte vmesne kontrolne točke.',
          'Za nadaljevanje ohranite mapo zagona, pripravljene podatke in obe datoteki istega koraka: adapter in stanje optimizatorja. Končana LoRA sama ne zadostuje.',
          'Če je CUDA aktivna in števec korakov napreduje, ni treba zapolniti celotnega videopomnilnika. Zasedenost pomnilnika in obremenitev GPU sta različni merili.',
        ],
      },
      {
        title: 'Uporaba adapterja',
        steps: [
          'Za ustvarjanje glasbe izberite združljiv profil HOT-Step Flash s podporo za LoRA.',
          'Izberite shranjeni adapter za ustrezen cilj (LM ali DiT). Če ste določili sprožilno besedo, jo dodajte slogu in začnite ustvarjanje.',
        ],
      },
      {
        title: 'Odpravljanje težav',
        list: [
          'Ni primernih skladb? Preverite filter sloga, pri LM pa tudi dolžino posnetkov, velikost okna in število skladb za preverjanje.',
          'Adapter ni viden? Preverite paket, profil in cilj ter se prepričajte, da se je shranjevanje končalo.',
        ],
      },
    ],
  },
};
