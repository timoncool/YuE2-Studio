const audioMassLocales = ["en", "ru", "zh", "ja", "ko", "pt"];
const audioMassMessages = {
  "audioMass.file.menu": ["File", "Файл", "文件", "ファイル", "파일", "Arquivo"],
  "audioMass.export.menu": ["Export / Download", "Экспорт / скачивание", "导出 / 下载", "書き出し / ダウンロード", "내보내기 / 다운로드", "Exportar / Baixar"],
  "audioMass.export.action": ["Export", "Экспортировать", "导出", "書き出す", "내보내기", "Exportar"],
  "audioMass.export.fileName": ["File Name", "Имя файла", "文件名", "ファイル名", "파일 이름", "Nome do arquivo"],
  "audioMass.export.filePlaceholder": ["mp3 filename", "Имя файла MP3", "MP3 文件名", "MP3 ファイル名", "MP3 파일 이름", "Nome do arquivo MP3"],
  "audioMass.export.format": ["Format", "Формат", "格式", "形式", "형식", "Formato"],
  "audioMass.export.flacCompression": ["Flac: Compression Level", "FLAC: уровень сжатия", "FLAC 压缩级别", "FLAC 圧縮レベル", "FLAC 압축 수준", "FLAC: nível de compressão"],
  "audioMass.export.mono": ["Mono", "Моно", "单声道", "モノラル", "모노", "Mono"],
  "audioMass.export.stereo": ["Stereo", "Стерео", "立体声", "ステレオ", "스테레오", "Estéreo"],
  "audioMass.export.whole": ["Export whole file", "Весь файл", "导出整个文件", "ファイル全体を書き出す", "전체 파일 내보내기", "Exportar o arquivo inteiro"],
  "audioMass.export.selection": ["Export Selection Only", "Только выделение", "仅导出选区", "選択範囲のみ書き出す", "선택 영역만 내보내기", "Exportar apenas a seleção"],
  "audioMass.file.loadComputer": ["Load from Computer", "Открыть с компьютера", "从电脑加载", "コンピューターから開く", "컴퓨터에서 열기", "Abrir do computador"],
  "audioMass.file.loadSample": ["Load Sample File", "Открыть пример", "加载示例文件", "サンプルを開く", "샘플 파일 열기", "Abrir arquivo de exemplo"],
  "audioMass.file.loadUrl": ["Load From URL", "Открыть по URL", "从网址加载", "URL から開く", "URL에서 열기", "Abrir por URL"],
  "audioMass.open.urlTitle": ["Load audio from remote url", "Загрузка аудио по URL", "从网址加载音频", "URL から音声を読み込む", "URL에서 오디오 불러오기", "Carregar áudio de um URL"],
  "audioMass.open.load": ["Load Asset", "Загрузить", "加载音频", "読み込む", "불러오기", "Carregar áudio"],
  "audioMass.open.badUrl": ["Invalid URL entered", "Некорректный URL", "输入的网址无效", "URL が無効です", "잘못된 URL입니다", "URL inválido"],
  "audioMass.open.urlLabel": ["Insert url", "URL", "输入网址", "URL を入力", "URL 입력", "Digite o URL"],
  "audioMass.open.urlPlaceholder": ["Please insert url", "Введите URL", "请输入网址", "URL を入力してください", "URL을 입력하세요", "Insira o URL"],
  "audioMass.file.newRecording": ["New Recording", "Новая запись", "新建录音", "新規録音", "새 녹음", "Nova gravação"],
  "audioMass.error.title": ["Oops! Something is not right", "Что-то пошло не так", "出错了", "問題が発生しました", "문제가 발생했습니다", "Algo deu errado"],
  "audioMass.draft.save": ["Save Draft Locally", "Сохранить черновик локально", "保存本地草稿", "下書きをローカルに保存", "임시본 로컬에 저장", "Salvar rascunho local"],
  "audioMass.draft.saveTitle": ["Save Local Draft of...", "Сохранить локальный черновик", "保存本地草稿", "ローカルの下書きに保存", "로컬 임시본 저장", "Salvar como rascunho local"],
  "audioMass.dialog.save": ["Save", "Сохранить", "保存", "保存", "저장", "Salvar"],
  "audioMass.draft.chooseSource": ["Please choose source...", "Выберите источник…", "请选择来源…", "保存する音声を選んでください…", "소스를 선택하세요…", "Selecione a origem…"],
  "audioMass.draft.wholeTrack": ["Whole Track", "Вся дорожка", "整条音轨", "トラック全体", "전체 트랙", "Faixa inteira"],
  "audioMass.draft.selection": ["Selection", "Выделение", "选区", "選択範囲", "선택 영역", "Seleção"],
  "audioMass.draft.clipboard": ["\"Copy\" clipboard/buffer", "Буфер обмена («Копировать»)", "「复制」到剪贴板的内容", "コピーした内容（クリップボード）", "복사한 내용 (클립보드)", "Conteúdo copiado (área de transferência)"],
  "audioMass.draft.name": ["Draft Name", "Имя черновика", "草稿名称", "下書きの名前", "임시본 이름", "Nome do rascunho"],
  "audioMass.draft.filePlaceholder": ["(optional) filename", "Имя файла (необязательно)", "文件名（可选）", "ファイル名（任意）", "파일 이름 (선택 사항)", "Nome do arquivo (opcional)"],
  "audioMass.draft.saved": ["Succesfully Stored", "Черновик сохранён", "已保存草稿", "下書きを保存しました", "임시본을 저장했습니다", "Rascunho salvo"],
  "audioMass.draft.openNewWindow": ["OPEN IN NEW WINDOW", "В НОВОМ ОКНЕ", "在新窗口打开", "新しいウィンドウで開く", "새 창에서 열기", "ABRIR EM NOVA JANELA"],
  "audioMass.draft.askNewWindow": ["Open in new window?", "Открыть в новом окне?", "在新窗口中打开？", "新しいウィンドウで開きますか？", "새 창에서 열까요?", "Abrir em uma nova janela?"],
  "audioMass.draft.open": ["Open Local Drafts", "Открыть локальные черновики", "打开本地草稿", "ローカルの下書きを開く", "로컬 임시본 열기", "Abrir rascunhos locais"],
  "audioMass.draft.title": ["Local Drafts", "Локальные черновики", "本地草稿", "ローカルの下書き", "로컬 임시본", "Rascunhos locais"],
  "audioMass.draft.empty": ["No drafts found...", "Черновиков нет…", "没有草稿…", "下書きがありません…", "임시본이 없습니다…", "Nenhum rascunho encontrado…"],
  "audioMass.draft.openHereTitle": ["Open in Existing?", "Открыть в текущем окне?", "在当前窗口打开？", "現在のウィンドウで開きますか？", "현재 창에서 열까요?", "Abrir na janela atual?"],
  "audioMass.draft.chooseWindow": ["Open in new window, or in the current one?", "Открыть в новом или в текущем окне?", "在新窗口还是当前窗口打开？", "新しいウィンドウと現在のウィンドウ、どちらで開きますか？", "새 창에서 열까요, 현재 창에서 열까요?", "Abrir em nova janela ou na atual?"],
  "audioMass.dialog.open": ["OPEN", "ОТКРЫТЬ", "打开", "開く", "열기", "ABRIR"],
  "audioMass.draft.openInNew": ["OPEN IN NEW", "В НОВОМ ОКНЕ", "在新窗口打开", "新しいウィンドウで開く", "새 창에서 열기", "ABRIR EM NOVA JANELA"],
  "audioMass.draft.storageError": ["db error", "Ошибка базы данных", "数据库错误", "データベースエラー", "데이터베이스 오류", "Erro no banco de dados"],
  "audioMass.draft.itemName": ["name:", "имя:", "名称：", "名前:", "이름:", "nome:"],
  "audioMass.draft.id": ["id:", "ID:", "编号：", "ID:", "ID:", "ID:"],
  "audioMass.draft.channelsShort": ["chn:", "кан.:", "声道：", "ch:", "채널:", "canais:"],
  "audioMass.draft.date": ["date:", "дата:", "日期：", "日時:", "날짜:", "data:"],
  "audioMass.draft.duration": ["durr:", "длит.:", "时长：", "長さ:", "길이:", "duração:"],
  "audioMass.draft.play": ["PLAY", "СЛУШАТЬ", "播放", "再生", "재생", "REPRODUZIR"],
  "audioMass.draft.openItem": ["Open", "Открыть", "打开", "開く", "열기", "Abrir"],
  "audioMass.draft.append": ["Append to Current Track", "Добавить в текущую дорожку", "追加到当前音轨", "現在のトラックに追加", "현재 트랙에 추가", "Adicionar à faixa atual"],
  "audioMass.draft.delete": ["Del", "Удалить", "删除", "削除", "삭제", "Excluir"],
  "audioMass.edit.menu": ["Edit", "Правка", "编辑", "編集", "편집", "Editar"],
  "audioMass.edit.undo": ["Undo", "Отменить", "撤销", "元に戻す", "실행 취소", "Desfazer"],
  "audioMass.edit.redo": ["Redo", "Повторить", "重做", "やり直す", "다시 실행", "Refazer"],
  "audioMass.edit.play": ["Play", "Воспроизвести", "播放", "再生", "재생", "Reproduzir"],
  "audioMass.edit.stop": ["Stop", "Остановить", "停止", "停止", "정지", "Parar"],
  "audioMass.edit.selectAll": ["Select All", "Выделить всё", "全选", "すべて選択", "모두 선택", "Selecionar tudo"],
  "audioMass.edit.deselectAll": ["Deselect All", "Снять выделение", "取消全选", "選択を解除", "선택 해제", "Limpar seleção"],
  "audioMass.edit.channelInfo": ["Channel Info/Flip", "Сведения о каналах / обмен каналов", "声道信息 / 交换声道", "チャンネル情報 / 入れ替え", "채널 정보 / 바꾸기", "Informações / troca de canais"],
  "audioMass.effects.menu": ["Effects", "Эффекты", "效果", "エフェクト", "효과", "Efeitos"],
  "audioMass.effects.gain.label": ["Gain", "Усиление", "增益", "ゲイン", "게인", "Ganho"],
  "audioMass.effects.fadeIn.label": ["Fade In", "Нарастание", "淡入", "フェードイン", "페이드 인", "Fade in"],
  "audioMass.effects.fadeOut.label": ["Fade Out", "Затухание", "淡出", "フェードアウト", "페이드 아웃", "Fade out"],
  "audioMass.effects.noiseReduction.label": ["Noise Reduction (Voice)", "Шумоподавление (голос)", "降噪（人声）", "ノイズ低減（音声）", "노이즈 감소 (음성)", "Redução de ruído (voz)"],
  "audioMass.effects.paragraphicEq.label": ["Paragraphic EQ", "Параграфический эквалайзер", "图示参数均衡器", "パラグラフィック EQ", "파라그래픽 EQ", "Equalizador paragráfico"],
  "audioMass.effects.compressor.label": ["Compressor", "Компрессор", "压缩器", "コンプレッサー", "컴프레서", "Compressor"],
  "audioMass.effects.normalize.label": ["Normalize", "Нормализация", "归一化", "ノーマライズ", "정규화", "Normalizar"],
  "audioMass.effects.graphicEq.label": ["Graphic EQ", "Графический эквалайзер", "图示均衡器", "グラフィック EQ", "그래픽 EQ", "Equalizador gráfico"],
  "audioMass.effects.graphicEq.twentyBands": ["Graphic EQ (20 bands)", "Графический эквалайзер (20 полос)", "图示均衡器（20 段）", "グラフィック EQ（20 バンド）", "그래픽 EQ (20밴드)", "Equalizador gráfico (20 bandas)"],
  "audioMass.effects.hardLimiter.label": ["Hard Limiter", "Жёсткий лимитер", "硬限幅器", "ハードリミッター", "하드 리미터", "Limitador rígido"],
  "audioMass.effects.delay.label": ["Delay", "Задержка", "延迟", "ディレイ", "딜레이", "Delay"],
  "audioMass.effects.distortion.label": ["Distortion", "Искажение", "失真", "ディストーション", "디스토션", "Distorção"],
  "audioMass.effects.reverb.label": ["Reverb", "Реверберация", "混响", "リバーブ", "리버브", "Reverberação"],
  "audioMass.effects.speed.label": ["Speed Up / Slow Down (pitch)", "Ускорить / замедлить (с высотой тона)", "加速 / 减速（改变音高）", "速度変更（ピッチも変更）", "속도 변경 (피치도 변경)", "Acelerar / desacelerar (tom)"],
  "audioMass.effects.rate.label": ["Playback Rate", "Скорость воспроизведения", "播放速率", "再生速度", "재생 속도", "Velocidade de reprodução"],
  "audioMass.effects.reverse.label": ["Reverse", "Развернуть", "反转播放方向", "逆再生", "역재생", "Inverter no tempo"],
  "audioMass.effects.invert.label": ["Invert", "Инвертировать полярность", "反相", "位相反転", "위상 반전", "Inverter polaridade"],
  "audioMass.effects.removeSilence.label": ["Remove Silence", "Удалить тишину", "移除静音", "無音部分を削除", "무음 제거", "Remover silêncio"],
  "audioMass.view.menu": ["View", "Вид", "视图", "表示", "보기", "Exibir"],
  "audioMass.view.followCursor": ["Follow Cursor", "Следить за курсором", "跟随光标", "カーソルを追従", "커서 따라가기", "Seguir cursor"],
  "audioMass.view.peakSeparators": ["Peak Separators", "Разделители пиков", "峰值分隔线", "ピークの区切り線", "피크 구분선", "Separadores de picos"],
  "audioMass.view.timeline": ["Timeline", "Шкала времени", "时间轴", "タイムライン", "타임라인", "Linha do tempo"],
  "audioMass.view.frequencyAnalyser": ["Frequency Analyser", "Анализатор частот", "频率分析器", "周波数アナライザー", "주파수 분석기", "Analisador de frequência"],
  "audioMass.view.spectrumAnalyser": ["Spectrum Analyser", "Анализатор спектра", "频谱分析器", "スペクトラムアナライザー", "스펙트럼 분석기", "Analisador de espectro"],
  "audioMass.view.tempo": ["Tempo Tools", "Инструменты темпа", "节拍工具", "テンポツール", "템포 도구", "Ferramentas de andamento"],
  "audioMass.view.id3": ["ID3 Tags", "Теги ID3", "ID3 标签", "ID3 タグ", "ID3 태그", "Tags ID3"],
  "audioMass.view.centerCursor": ["Center to Cursor", "По центру на курсоре", "将光标居中", "カーソルを中央に", "커서를 가운데로", "Centralizar no cursor"],
  "audioMass.view.resetZoom": ["Reset Zoom", "Сбросить масштаб", "重置缩放", "ズームをリセット", "확대/축소 초기화", "Redefinir zoom"],
  "audioMass.help.menu": ["Help", "Справка", "帮助", "ヘルプ", "도움말", "Ajuda"],
  "audioMass.help.storeOffline": ["Store Offline Version", "Сохранить офлайн-версию", "保存离线版本", "オフライン版を保存", "오프라인 버전 저장", "Salvar versão offline"],
  "audioMass.help.refreshOffline": [
    "Would you like to refresh the page to load the newer version?",
    "Обновить страницу, чтобы загрузить новую версию?",
    "刷新页面以加载新版本？",
    "ページを更新して新しいバージョンを読み込みますか？",
    "새 버전을 불러오도록 페이지를 새로 고칠까요?",
    "Atualizar a página para carregar a nova versão?"
  ],
  "audioMass.help.downloadingOffline": ["Downloading newer version", "Загружается новая версия", "正在下载新版本", "新しいバージョンをダウンロード中", "새 버전 다운로드 중", "Baixando a nova versão"],
  "audioMass.help.offlineExplanation": [
    "This will open a new window that will try to store a local version in your browser",
    "В новом окне браузер попробует сохранить локальную версию",
    "将在新窗口中尝试把离线版本保存到浏览器",
    "新しいウィンドウでブラウザーへのローカル保存を試みます",
    "새 창에서 브라우저에 로컬 버전 저장을 시도합니다",
    "Uma nova janela tentará salvar uma versão local no navegador"
  ],
  "audioMass.help.openOffline": ["Open Offline Version?", "Открыть офлайн-версию?", "打开离线版本？", "オフライン版を開きますか？", "오프라인 버전을 열까요?", "Abrir versão offline?"],
  "audioMass.help.updateOffline": ["Update Offline Version", "Обновить офлайн-версию", "更新离线版本", "オフライン版を更新", "오프라인 버전 업데이트", "Atualizar versão offline"],
  "audioMass.help.about": ["About", "О программе", "关于", "このアプリについて", "정보", "Sobre"],
  "audioMass.help.welcome": ["See Welcome Message", "Показать приветствие", "查看欢迎信息", "ようこそメッセージを表示", "환영 메시지 보기", "Ver mensagem de boas-vindas"],
  "audioMass.help.sourceCode": ["SourceCode on Github", "Исходный код на GitHub", "在 GitHub 上查看源代码", "GitHub でソースコードを見る", "GitHub에서 소스 코드 보기", "Código-fonte no GitHub"],
  "audioMass.shortcut.shiftShort": ["Shft", "Shift", "Shift", "Shift", "Shift", "Shift"],
  "audioMass.shortcut.space": ["Space", "Пробел", "空格", "スペース", "스페이스", "Espaço"],
  "audioMass.transport.selectVisible": ["Select Visible View", "Выделить видимый участок", "选择可见范围", "表示範囲を選択", "보이는 범위 선택", "Selecionar trecho visível"],
  "audioMass.transport.setVolume": ["Set Volume/Gain", "Изменить громкость / усиление", "设置音量 / 增益", "音量 / ゲインを設定", "볼륨 / 게인 설정", "Ajustar volume / ganho"],
  "audioMass.edit.copy": ["Copy", "Копировать", "复制", "コピー", "복사", "Copiar"],
  "audioMass.edit.paste": ["Paste", "Вставить", "粘贴", "貼り付け", "붙여넣기", "Colar"],
  "audioMass.edit.cut": ["Cut", "Вырезать", "剪切", "切り取り", "잘라내기", "Recortar"],
  "audioMass.edit.insertSilence": ["Insert Silence", "Вставить тишину", "插入静音", "無音を挿入", "무음 삽입", "Inserir silêncio"],
  "audioMass.transport.zoomInH": ["Zoom In Horiz (+)", "Приблизить по горизонтали (+)", "横向放大 (+)", "横方向に拡大 (+)", "가로 확대 (+)", "Ampliar na horizontal (+)"],
  "audioMass.transport.zoomOutH": ["Zoom Out Horiz (-)", "Отдалить по горизонтали (-)", "横向缩小 (-)", "横方向に縮小 (-)", "가로 축소 (-)", "Reduzir na horizontal (-)"],
  "audioMass.transport.resetZoom": ["Reset Zoom (0)", "Сбросить масштаб (0)", "重置缩放 (0)", "ズームをリセット (0)", "확대/축소 초기화 (0)", "Redefinir zoom (0)"],
  "audioMass.transport.zoomInV": ["Zoom In Vertically", "Приблизить по вертикали", "纵向放大", "縦方向に拡大", "세로 확대", "Ampliar na vertical"],
  "audioMass.transport.zoomOutV": ["Zoom Out Vertically", "Отдалить по вертикали", "纵向缩小", "縦方向に縮小", "세로 축소", "Reduzir na vertical"],
  "audioMass.transport.stop": ["Stop Playback (Space)", "Остановить воспроизведение (пробел)", "停止播放（空格键）", "再生を停止（スペース）", "재생 정지 (스페이스바)", "Parar reprodução (Espaço)"],
  "audioMass.transport.play": ["Play (Space)", "Воспроизвести (пробел)", "播放（空格键）", "再生（スペース）", "재생 (스페이스바)", "Reproduzir (Espaço)"],
  "audioMass.transport.pause": ["Pause (Shift+Space)", "Приостановить (Shift+пробел)", "暂停（Shift+空格键）", "一時停止（Shift+スペース）", "일시 정지 (Shift+스페이스바)", "Pausar (Shift+Espaço)"],
  "audioMass.transport.loop": ["Toggle Loop (L)", "Вкл./выкл. повтор (L)", "切换循环 (L)", "ループを切り替え (L)", "반복 켜기/끄기 (L)", "Ativar ou desativar repetição (L)"],
  "audioMass.transport.seekLeft": ["Seek (left arrow)", "Перемотать назад (←)", "向后跳转 (←)", "後ろに移動 (←)", "뒤로 이동 (←)", "Voltar (←)"],
  "audioMass.transport.seekRight": ["Seek (right arrow)", "Перемотать вперёд (→)", "向前跳转 (→)", "前に移動 (→)", "앞으로 이동 (→)", "Avançar (→)"],
  "audioMass.transport.seekStart": ["Seek Start (Shift + left arrow)", "К началу (Shift + ←)", "跳到开头 (Shift + ←)", "先頭に移動 (Shift + ←)", "시작으로 이동 (Shift + ←)", "Ir para o início (Shift + ←)"],
  "audioMass.transport.seekEnd": ["Seek End (Shift + right arrow)", "К концу (Shift + →)", "跳到末尾 (Shift + →)", "末尾に移動 (Shift + →)", "끝으로 이동 (Shift + →)", "Ir para o fim (Shift + →)"],
  "audioMass.transport.record": ["Record (R)", "Записать (R)", "录音 (R)", "録音 (R)", "녹음 (R)", "Gravar (R)"],
  "audioMass.transport.copy": ["Copy Selection (Shift + C)", "Копировать выделение (Shift + C)", "复制选区 (Shift + C)", "選択範囲をコピー (Shift + C)", "선택 영역 복사 (Shift + C)", "Copiar seleção (Shift + C)"],
  "audioMass.transport.paste": ["Paste Selection (Shift + V)", "Вставить выделение (Shift + V)", "粘贴选区 (Shift + V)", "選択範囲を貼り付け (Shift + V)", "선택 영역 붙여넣기 (Shift + V)", "Colar seleção (Shift + V)"],
  "audioMass.transport.cut": ["Cut Selection (Shift + X)", "Вырезать выделение (Shift + X)", "剪切选区 (Shift + X)", "選択範囲を切り取り (Shift + X)", "선택 영역 잘라내기 (Shift + X)", "Recortar seleção (Shift + X)"],
  "audioMass.transport.silence": ["Insert Silence (Shift + N)", "Вставить тишину (Shift + N)", "插入静音 (Shift + N)", "無音を挿入 (Shift + N)", "무음 삽입 (Shift + N)", "Inserir silêncio (Shift + N)"],
  "audioMass.selection.title": ["Selection:", "Выделение:", "选区：", "選択範囲:", "선택 영역:", "Seleção:"],
  "audioMass.selection.start": ["Start:", "Начало:", "起点：", "開始:", "시작:", "Início:"],
  "audioMass.selection.end": ["End:", "Конец:", "终点：", "終了:", "끝:", "Fim:"],
  "audioMass.selection.duration": ["Duration:", "Длительность:", "时长：", "長さ:", "길이:", "Duração:"],
  "audioMass.selection.clearShortcut": ["Clear Selection (Q key)", "Снять выделение (Q)", "清除选区 (Q 键)", "選択を解除（Q キー）", "선택 해제 (Q 키)", "Limpar seleção (tecla Q)"],
  "audioMass.selection.clear": ["clear selection", "снять выделение", "清除选区", "選択を解除", "선택 해제", "limpar seleção"],
  "audioMass.selection.clearShort": ["clear", "снять", "清除", "解除", "해제", "limpar"],
  "audioMass.status.wait": ["Please Wait...", "Подождите…", "请稍候…", "お待ちください…", "잠시만 기다리세요…", "Aguarde…"],
  "audioMass.status.cancel": ["cancel", "отмена", "取消", "キャンセル", "취소", "cancelar"],
  "audioMass.status.peakAt": ["Peak at {time}", "Пик на {time}", "峰值时间：{time}", "ピーク位置: {time}", "피크 위치: {time}", "Pico em {time}"],
  "audioMass.open.dropHint": [
    "Drag n drop an Audio File in this window, or click {sample}",
    "Перетащите аудиофайл в это окно или {sample}",
    "将音频文件拖入此窗口，或{sample}",
    "このウィンドウに音声ファイルをドロップするか、{sample}。",
    "이 창에 오디오 파일을 끌어다 놓거나 {sample}.",
    "Arraste um arquivo de áudio para esta janela ou {sample}"
  ],
  "audioMass.open.sampleLink": ["here to use a sample", "откройте пример", "打开示例", "サンプルを開いてください", "샘플을 열어 보세요", "clique aqui para abrir um exemplo"],
  "audioMass.draft.range": ["{start} to {end}", "с {start} до {end}", "{start} 至 {end}", "{start} 〜 {end}", "{start} ~ {end}", "{start} a {end}"],
  "audioMass.draft.channel": ["chan:", "канал:", "声道：", "チャンネル:", "채널:", "canal:"],
  "audioMass.draft.mono": ["mono", "моно", "单声道", "モノラル", "모노", "mono"],
  "audioMass.draft.stereo": ["stereo", "стерео", "立体声", "ステレオ", "스테레오", "estéreo"],
  "audioMass.error.noRecordingDevice": ["No recording device found", "Устройство записи не найдено", "未找到录音设备", "録音デバイスが見つかりません", "녹음 장치를 찾을 수 없습니다", "Nenhum dispositivo de gravação encontrado"],
  "audioMass.error.readFile": ["Error reading file", "Не удалось прочитать файл", "无法读取文件", "ファイルを読み取れませんでした", "파일을 읽지 못했습니다", "Não foi possível ler o arquivo"],
  "audioMass.error.loadMedia": ["Error loading media element", "Не удалось загрузить медиа", "无法加载媒体元素", "メディアを読み込めませんでした", "미디어를 불러오지 못했습니다", "Não foi possível carregar a mídia"],
  "audioMass.error.decodeAudio": [
    "Error decoding audiobuffer. Did you make sure to supply a valid audio file? ",
    "Не удалось декодировать аудио. Убедитесь, что выбран корректный аудиофайл.",
    "音频解码失败。请确认所选文件是有效的音频文件。",
    "音声をデコードできませんでした。有効な音声ファイルか確認してください。",
    "오디오를 디코딩하지 못했습니다. 올바른 오디오 파일인지 확인하세요.",
    "Não foi possível decodificar o áudio. Confira se o arquivo de áudio é válido."
  ],
  "audioMass.error.loadRemote": [
    "Could not load remote URL. Make sure the url exists, is a valid audio file,<br />  or that is supports Cross Origin requests (Access-Control-Allow-Origin header) <br />{status}",
    "Не удалось загрузить аудио по URL. Проверьте адрес, аудиофайл и разрешение на междоменные запросы (заголовок Access-Control-Allow-Origin).<br />{status}",
    "无法从网址加载音频。请检查网址和音频文件是否有效，以及服务器是否允许跨域请求（Access-Control-Allow-Origin 标头）。<br />{status}",
    "URL から音声を読み込めませんでした。URL と音声ファイルが有効か、オリジン間リクエストが許可されているか（Access-Control-Allow-Origin ヘッダー）を確認してください。<br />{status}",
    "URL에서 오디오를 불러오지 못했습니다. URL과 오디오 파일이 유효한지, 교차 출처 요청이 허용되는지(Access-Control-Allow-Origin 헤더) 확인하세요.<br />{status}",
    "Não foi possível carregar o áudio pelo URL. Confira o endereço, se o arquivo de áudio é válido e se o servidor permite solicitações entre origens (cabeçalho Access-Control-Allow-Origin).<br />{status}"
  ],
  "audioMass.effects.gain.title": ["Apply Gain to selected range", "Усиление выделенного участка", "对选区应用增益", "選択範囲にゲインを適用", "선택 영역에 게인 적용", "Aplicar ganho à seleção"],
  "audioMass.effects.gain.apply": ["Apply Gain", "Применить усиление", "应用增益", "ゲインを適用", "게인 적용", "Aplicar ganho"],
  "audioMass.effects.gain.percent": ["Gain percentage", "Усиление в процентах", "增益百分比", "ゲイン（%）", "게인 백분율", "Ganho em porcentagem"],
  "audioMass.effects.speed.title": ["Change Speed", "Изменить скорость", "更改速度", "速度を変更", "속도 변경", "Alterar velocidade"],
  "audioMass.effects.rate.apply": ["Apply Rate", "Применить скорость", "应用播放速率", "速度を適用", "속도 적용", "Aplicar velocidade"],
  "audioMass.effects.channels.title": ["Channel Info", "Сведения о каналах", "声道信息", "チャンネル情報", "채널 정보", "Informações dos canais"],
  "audioMass.dialog.applyChanges": ["Apply Changes", "Применить изменения", "应用更改", "変更を適用", "변경 사항 적용", "Aplicar alterações"],
  "audioMass.effects.channels.makeMono": ["Make Mono", "Преобразовать в моно", "转为单声道", "モノラルに変換", "모노로 변환", "Converter para mono"],
  "audioMass.effects.channels.left": ["Left Channel", "Левый канал", "左声道", "左チャンネル", "왼쪽 채널", "Canal esquerdo"],
  "audioMass.effects.channels.right": ["Right Channel", "Правый канал", "右声道", "右チャンネル", "오른쪽 채널", "Canal direito"],
  "audioMass.effects.channels.flip": ["Flip Channels", "Поменять каналы местами", "交换声道", "チャンネルを入れ替える", "채널 바꾸기", "Trocar canais"],
  "audioMass.effects.channels.makeStereo": ["Make Stereo", "Преобразовать в стерео", "转为立体声", "ステレオに変換", "스테레오로 변환", "Converter para estéreo"],
  "audioMass.effects.silence.atStart": ["Insert silence at beginning", "Вставить тишину в начало", "在开头插入静音", "先頭に無音を挿入", "시작 부분에 무음 삽입", "Inserir silêncio no início"],
  "audioMass.effects.silence.atCursor": [
    "Insert silence at current cursor ({position})",
    "Вставить тишину в позиции курсора ({position})",
    "在当前光标处插入静音（{position}）",
    "カーソル位置に無音を挿入（{position}）",
    "현재 커서 위치({position})에 무음 삽입",
    "Inserir silêncio na posição atual do cursor ({position})"
  ],
  "audioMass.effects.silence.seconds": ["Silence in seconds", "Длительность тишины (с)", "静音时长（秒）", "無音の長さ（秒）", "무음 길이 (초)", "Silêncio em segundos"],
  "audioMass.effects.compressor.title": ["Apply Compression to selected range", "Компрессия выделенного участка", "对选区应用压缩", "選択範囲に圧縮を適用", "선택 영역에 압축 적용", "Aplicar compressão à seleção"],
  "audioMass.dialog.apply": ["Apply", "Применить", "应用", "適用", "적용", "Aplicar"],
  "audioMass.effects.compressor.threshold": ["Threshold", "Порог", "阈值", "スレッショルド", "임계값", "Limiar"],
  "audioMass.effects.compressor.knee": ["Knee", "Мягкость перехода", "拐点", "ニー", "니", "Joelho"],
  "audioMass.effects.compressor.ratio": ["Ratio", "Коэффициент", "压缩比", "レシオ", "비율", "Taxa"],
  "audioMass.effects.compressor.attack": ["Attack", "Атака", "起音", "アタック", "어택", "Ataque"],
  "audioMass.effects.compressor.release": ["Release", "Восстановление", "释放", "リリース", "릴리스", "Liberação"],
  "audioMass.effects.normalize.apply": ["Normalize Audio", "Нормализовать звук", "归一化音频", "音声をノーマライズ", "오디오 정규화", "Normalizar áudio"],
  "audioMass.effects.normalize.equal": ["Normalize L/R Equally", "Нормализовать Л/П одинаково", "左右声道等量归一化", "左右のチャンネルを同じ比率で処理", "좌우 채널 동일하게 정규화", "Normalizar E/D igualmente"],
  "audioMass.effects.normalize.target": ["Normalize to", "Нормализовать до", "归一化至", "目標レベル", "목표 레벨", "Normalizar para"],
  "audioMass.effects.eq.apply": ["Apply EQ", "Применить эквалайзер", "应用均衡", "EQ を適用", "EQ 적용", "Aplicar EQ"],
  "audioMass.effects.hardLimiter.title": ["Hard Limiting", "Жёсткое ограничение", "硬限幅", "ハードリミッティング", "하드 리미팅", "Limitação rígida"],
  "audioMass.effects.hardLimiter.target": ["Limit to", "Ограничить до", "限幅至", "上限レベル", "제한 레벨", "Limitar a"],
  "audioMass.effects.hardLimiter.lowHighRatio": ["Ratio between lows and highs", "Соотношение низких и высоких частот", "低频与高频的比例", "低域と高域の比率", "저역과 고역의 비율", "Proporção entre graves e agudos"],
  "audioMass.effects.hardLimiter.ratioValue": ["Ratio {percent}%", "Коэффициент {percent}%", "比例 {percent}%", "比率 {percent}%", "비율 {percent}%", "Taxa {percent}%"],
  "audioMass.effects.hardLimiter.lookAhead": ["Look Ahead (ms)", "Упреждение (мс)", "前瞻（毫秒）", "先読み（ms）", "미리 감지 (ms)", "Antecipação (ms)"],
  "audioMass.effects.delay.title": ["Apply Delay to selected range", "Задержка на выделенном участке", "对选区应用延迟", "選択範囲にディレイを適用", "선택 영역에 딜레이 적용", "Aplicar delay à seleção"],
  "audioMass.effects.delay.time": ["Delay Time", "Время задержки", "延迟时间", "ディレイ時間", "딜레이 시간", "Tempo de atraso"],
  "audioMass.effects.delay.feedback": ["Feedback", "Обратная связь", "反馈", "フィードバック", "피드백", "Realimentação"],
  "audioMass.effects.wet": ["Wet", "Доля эффекта", "效果信号量", "ウェット量", "이펙트 신호량", "Nível do efeito"],
  "audioMass.effects.distortion.title": ["Apply Distortion to selected range", "Искажение выделенного участка", "对选区应用失真", "選択範囲にディストーションを適用", "선택 영역에 디스토션 적용", "Aplicar distorção à seleção"],
  "audioMass.effects.reverb.title": ["Apply Reverb to selected range", "Реверберация выделенного участка", "对选区应用混响", "選択範囲にリバーブを適用", "선택 영역에 리버브 적용", "Aplicar reverberação à seleção"],
  "audioMass.effects.time": ["Time", "Время", "时间", "時間", "시간", "Tempo"],
  "audioMass.effects.reverb.decay": ["Decay", "Спад", "衰减", "ディケイ", "감쇠", "Decaimento"],
  "audioMass.effects.reset": ["Reset", "Сбросить", "重置", "リセット", "초기화", "Redefinir"],
  "audioMass.presets.silence": ["Silence", "Тишина", "静音", "無音", "무음", "Silêncio"],
  "audioMass.presets.aLotSlower": ["A lot slower", "Гораздо медленнее", "慢很多", "かなり遅く", "훨씬 느리게", "Muito mais lento"],
  "audioMass.presets.slightlySlower": ["Slightly slower", "Чуть медленнее", "稍慢", "少し遅く", "조금 느리게", "Um pouco mais lento"],
  "audioMass.presets.slightlyFaster": ["Slightly faster", "Чуть быстрее", "稍快", "少し速く", "조금 빠르게", "Um pouco mais rápido"],
  "audioMass.presets.blazingFast": ["Blazing Fast", "Очень быстро", "极速", "超高速", "아주 빠르게", "Muito rápido"],
  "audioMass.presets.classic": ["Classic", "Классический", "经典", "クラシック", "클래식", "Clássico"],
  "audioMass.presets.light": ["Light", "Лёгкий", "轻度", "ライト", "가볍게", "Leve"],
  "audioMass.presets.dashedDistortion": ["Dashed Distortion", "Прерывистое искажение", "断续失真", "断続的な歪み", "간헐적 왜곡", "Distorção intermitente"],
  "audioMass.presets.chaoticDistortion": ["Chaotic Distortion", "Хаотичное искажение", "混沌失真", "不規則な歪み", "불규칙한 왜곡", "Distorção caótica"],
  "audioMass.presets.oldRadio": ["Old Radio", "Старое радио", "老式收音机", "古いラジオ", "옛날 라디오", "Rádio antigo"],
  "audioMass.presets.loFi": ["Lo Fi", "Лоу-фай", "低保真", "ローファイ", "로파이", "Lo-fi"],
  "audioMass.presets.spacey": ["Spacey", "Космический", "太空感", "スペーシー", "우주 느낌", "Espacial"],
  "audioMass.metadata.title": ["ID3 Metatags Explorer", "Просмотр метаданных ID3", "ID3 元数据查看器", "ID3 メタタグを見る", "ID3 메타태그 보기", "Visualizador de metadados ID3"],
  "audioMass.metadata.chooseFile": ["Choose file to view audio metatags!", "Выберите файл для просмотра метаданных.", "选择文件以查看音频元数据。", "メタタグを表示する音声ファイルを選択してください。", "메타태그를 볼 오디오 파일을 선택하세요.", "Escolha um arquivo para ver os metadados de áudio."],
  "audioMass.metadata.empty": ["No audio metadata found...", "Метаданные не найдены…", "未找到音频元数据…", "音声のメタデータが見つかりません…", "오디오 메타데이터를 찾을 수 없습니다…", "Nenhum metadado de áudio encontrado…"],
  "audioMass.metadata.artist": ["Artist", "Исполнитель", "艺人", "アーティスト", "아티스트", "Artista"],
  "audioMass.metadata.trackTitle": ["Title", "Название", "标题", "タイトル", "제목", "Título"],
  "audioMass.metadata.album": ["Album", "Альбом", "专辑", "アルバム", "앨범", "Álbum"],
  "audioMass.metadata.year": ["Year", "Год", "年份", "年", "연도", "Ano"],
  "audioMass.metadata.genre": ["Genre", "Жанр", "流派", "ジャンル", "장르", "Gênero"],
  "audioMass.metadata.comment": ["Comment", "Комментарий", "注释", "コメント", "설명", "Comentário"],
  "audioMass.metadata.track": ["Track", "Дорожка", "音轨", "トラック", "트랙", "Faixa"],
  "audioMass.metadata.lyrics": ["Lyrics", "Текст песни", "歌词", "歌詞", "가사", "Letra"],
  "audioMass.metadata.cover": ["Cover", "Обложка", "封面", "カバー画像", "표지", "Capa"],
  "audioMass.presets.myPreset": ["My Preset", "Мой пресет", "我的预设", "マイプリセット", "내 프리셋", "Meu preset"],
  "audioMass.presets.delete": ["Delete", "Удалить", "删除", "削除", "삭제", "Excluir"],
  "audioMass.presets.update": ["Update", "Обновить", "更新", "更新", "업데이트", "Atualizar"],
  "audioMass.presets.deleted": ["Successfully deleted preset!", "Пресет удалён.", "已删除预设！", "プリセットを削除しました。", "프리셋을 삭제했습니다.", "Preset excluído!"],
  "audioMass.presets.updated": ["Successfully updated preset!", "Пресет обновлён.", "已更新预设！", "プリセットを更新しました。", "프리셋을 업데이트했습니다.", "Preset atualizado!"],
  "audioMass.presets.saved": ["Successfully saved preset!", "Пресет сохранён.", "已保存预设！", "プリセットを保存しました。", "프리셋을 저장했습니다.", "Preset salvo!"],
  "audioMass.presets.shortName": ["Name is too short...", "Имя слишком короткое…", "名称太短…", "名前が短すぎます…", "이름이 너무 짧습니다…", "O nome é muito curto…"],
  "audioMass.presets.saveTitle": [
    "Save Custom Preset for filter \"{filter}\"",
    "Сохранить свой пресет для фильтра «{filter}»",
    "保存滤镜“{filter}”的自定义预设",
    "フィルター「{filter}」のカスタムプリセットを保存",
    "‘{filter}’ 필터의 사용자 프리셋 저장",
    "Salvar preset personalizado para o filtro “{filter}”"
  ],
  "audioMass.presets.editTitle": [
    "Edit Custom Preset \"{name}\", for filter \"{filter}\"",
    "Изменить пресет «{name}» для фильтра «{filter}»",
    "编辑滤镜“{filter}”的自定义预设“{name}”",
    "フィルター「{filter}」のカスタムプリセット「{name}」を編集",
    "‘{filter}’ 필터의 사용자 프리셋 ‘{name}’ 편집",
    "Editar preset personalizado “{name}” do filtro “{filter}”"
  ],
  "audioMass.presets.saveAsNew": ["Save As New", "Сохранить как новый", "另存为新预设", "新規として保存", "새 프리셋으로 저장", "Salvar como novo"],
  "audioMass.presets.name": ["Preset Name", "Имя пресета", "预设名称", "プリセット名", "프리셋 이름", "Nome do preset"],
  "audioMass.presets.placeholder": ["Please type a name, eg: My Preset", "Введите имя, например «Мой пресет»", "输入名称，例如「我的预设」", "名前を入力してください（例：マイプリセット）", "이름을 입력하세요 (예: 내 프리셋)", "Digite um nome, por exemplo: Meu preset"],
  "audioMass.view.mobileUnsupported": ["unsupported on mobile", "Недоступно на мобильных устройствах", "移动设备不支持", "モバイル端末では利用できません", "모바일 기기에서 지원하지 않습니다", "Não disponível em dispositivos móveis"],
  "audioMass.view.mobileCurrentlyUnsupported": ["Currently unsupported on mobile", "Пока недоступно на мобильных устройствах", "暂不支持移动设备", "現在、モバイル端末では利用できません", "현재 모바일 기기에서 지원하지 않습니다", "Ainda não disponível em dispositivos móveis"],
  "audioMass.view.frequencyAnalysis": ["Frequency Analysis", "Анализ частот", "频率分析", "周波数分析", "주파수 분석", "Análise de frequência"],
  "audioMass.view.spectrumAnalysis": ["Spectrum Analysis", "Анализ спектра", "频谱分析", "スペクトラム分析", "스펙트럼 분석", "Análise de espectro"],
  "audioMass.view.allowPopups": ["Please allow pop-ups for AudioMass!", "Разрешите всплывающие окна для AudioMass.", "请允许 AudioMass 打开弹出窗口！", "AudioMass のポップアップを許可してください！", "AudioMass의 팝업을 허용하세요!", "Permita janelas pop-up para o AudioMass!"],
  "audioMass.effects.eq.type": ["type", "тип", "类型", "種類", "유형", "tipo"],
  "audioMass.effects.eq.gain": ["gain", "усиление", "增益", "ゲイン", "게인", "ganho"],
  "audioMass.effects.eq.frequency": ["freq", "частота", "频率", "周波数", "주파수", "freq."],
  "audioMass.effects.eq.peaking": ["peaking", "колокольный", "峰值", "ピーキング", "피킹", "pico"],
  "audioMass.effects.eq.lowpass": ["lowpass", "ФНЧ", "低通", "ローパス", "저역 통과", "passa-baixas"],
  "audioMass.effects.eq.highpass": ["highpass", "ФВЧ", "高通", "ハイパス", "고역 통과", "passa-altas"],
  "audioMass.effects.eq.delete": ["DELETE", "УДАЛИТЬ", "删除", "削除", "삭제", "EXCLUIR"],
  "audioMass.presets.oldTelephone": ["Old Telephone", "Старый телефон", "老式电话", "古い電話", "옛날 전화기", "Telefone antigo"],
  "audioMass.tempo.bpm": ["BPM", "Уд/мин", "BPM", "BPM", "BPM", "BPM"],
  "audioMass.tempo.volume": ["Volume", "Громкость", "音量", "音量", "볼륨", "Volume"],
  "audioMass.tempo.accent": ["Accentuate metronome click", "Акцентировать первую долю", "突出节拍器重拍", "メトロノームの頭拍を強調", "메트로놈 첫 박자 강조", "Acentuar o primeiro clique do metrônomo"],
  "audioMass.tempo.metronome": ["Metronome", "Метроном", "节拍器", "メトロノーム", "메트로놈", "Metrônomo"],
  "audioMass.tempo.playTrack": ["Play Track", "Воспроизвести дорожку", "播放音轨", "トラックを再生", "트랙 재생", "Reproduzir faixa"],
  "audioMass.tempo.stopTrack": ["Stop Track", "Остановить дорожку", "停止音轨", "トラックを停止", "트랙 정지", "Parar faixa"],
  "audioMass.tempo.playBoth": ["Play Both", "Дорожка и метроном", "同时播放", "両方を再生", "둘 다 재생", "Reproduzir ambos"],
  "audioMass.tempo.average": ["Average BPM", "Средний темп", "平均 BPM", "平均 BPM", "평균 BPM", "BPM médio"],
  "audioMass.tempo.nearest": ["Nearest BPM", "Ближайший целый темп", "最接近的整数 BPM", "最も近い整数 BPM", "가장 가까운 정수 BPM", "BPM inteiro mais próximo"],
  "audioMass.tempo.taps": ["Timing Taps", "Число ударов", "敲击次数", "タップ数", "탭 횟수", "Batidas marcadas"],
  "audioMass.tempo.loop": ["Loop", "Зациклить", "循环播放", "ループ", "반복", "Repetir"],
  "audioMass.tempo.cleared": ["CLEARED...", "СБРОШЕНО…", "已清除…", "リセット済み…", "초기화됨…", "LIMPO…"],
  "audioMass.tempo.standBy": ["STAND BY...", "ОЖИДАНИЕ…", "等待输入…", "入力待ち…", "대기 중…", "AGUARDANDO…"],
  "audioMass.tempo.tapHint": [
    "Tap in this area, or hit [SPACE] rhythmically, to measure BPM.",
    "Для измерения темпа нажимайте ритмично на эту область или пробел.",
    "在此区域按节奏轻点，或按空格键以测量 BPM。",
    "このエリアをタップするか、スペースキーをリズムに合わせて押して BPM を測定します。",
    "이 영역을 두드리거나 스페이스바를 리듬에 맞춰 눌러 BPM을 측정하세요.",
    "Toque nesta área ou pressione a barra de espaço no ritmo para medir o BPM."
  ],
  "audioMass.tempo.firstBeat": ["First Beat", "Первый удар", "第一拍", "最初の拍", "첫 박자", "Primeira batida"],
  "audioMass.tempo.wholeTrack": ["Whole track", "Вся дорожка", "整条音轨", "トラック全体", "전체 트랙", "Faixa inteira"],
  "audioMass.tempo.selectionOnly": ["Estimate for Selection Only", "Оценить только выделение", "仅估算选区", "選択範囲のみ推定", "선택 영역만 추정", "Estimar apenas a seleção"],
  "audioMass.tempo.estimate": ["Estimate", "Оценить", "估算", "推定する", "추정", "Estimar"],
  "audioMass.tempo.title": ["Tempo & Rhythm Tools", "Инструменты темпа и ритма", "节奏与速度工具", "テンポとリズムのツール", "템포 및 리듬 도구", "Ferramentas de andamento e ritmo"],
  "audioMass.tempo.estimation": ["Tempo Estimation", "Оценка темпа", "速度估算", "テンポの推定", "템포 추정", "Estimar andamento"],
  "audioMass.tempo.tap": ["Tempo Tap", "Отбить темп", "敲击测速", "タップでテンポ測定", "탭으로 템포 측정", "Marcar batidas"],
  "audioMass.recording.devices": ["Devices:", "Устройства:", "设备：", "デバイス:", "장치:", "Dispositivos:"],
  "audioMass.recording.waveform": ["Waveform", "Форма волны", "波形", "波形", "파형", "Forma de onda"],
  "audioMass.recording.start": ["START RECORDING", "НАЧАТЬ ЗАПИСЬ", "开始录音", "録音開始", "녹음 시작", "INICIAR GRAVAÇÃO"],
  "audioMass.recording.finish": ["FINISH RECORDING", "ЗАВЕРШИТЬ ЗАПИСЬ", "结束录音", "録音終了", "녹음 종료", "ENCERRAR GRAVAÇÃO"],
  "audioMass.recording.pause": ["PAUSE", "ПАУЗА", "暂停", "一時停止", "일시 정지", "PAUSAR"],
  "audioMass.recording.resume": ["UN-PAUSE", "ПРОДОЛЖИТЬ", "继续", "再開", "계속", "RETOMAR"],
  "audioMass.recording.open": ["OPEN RECORDING", "ОТКРЫТЬ ЗАПИСЬ", "打开录音", "録音を開く", "녹음 열기", "ABRIR GRAVAÇÃO"],
  "audioMass.recording.append": ["APPEND TO EXISTING", "ДОБАВИТЬ К ТЕКУЩЕЙ", "追加到当前音轨", "現在のトラックに追加", "현재 트랙에 추가", "ADICIONAR À FAIXA ATUAL"],
  "audioMass.recording.denied": ["no microphone permissions found!", "Нет доступа к микрофону.", "没有麦克风权限！", "マイクへのアクセスが許可されていません。", "마이크 접근 권한이 없습니다.", "Sem permissão para usar o microfone!"],
  "audioMass.recording.discard": ["Are you sure? This will discard the current recording.", "Отменить текущую запись? Она не будет сохранена.", "确定放弃当前录音吗？", "現在の録音を破棄しますか？", "현재 녹음을 버리시겠어요?", "Descartar a gravação atual?"],
  "audioMass.dialog.on": ["ON", "ВКЛ", "开", "オン", "켜짐", "LIG"],
  "audioMass.dialog.off": ["OFF", "ВЫКЛ", "关", "オフ", "꺼짐", "DESL"],
  "audioMass.open.openOrAppend": ["Replace the track or append to the end?", "Заменить трек или добавить в конец?", "替换当前音轨还是追加到末尾？", "トラックを置き換えますか？ 末尾に追加しますか？", "트랙을 교체할까요, 끝에 추가할까요?", "Substituir a faixa ou adicionar ao final?"],
  "audioMass.open.openNew": ["OPEN NEW", "Открыть отдельно", "打开新文件", "新しいファイルを開く", "새 파일 열기", "ABRIR NOVO ARQUIVO"],
  "audioMass.open.append": ["APPEND TO END", "Добавить в конец", "追加到末尾", "末尾に追加", "끝에 추가", "ADICIONAR AO FINAL"],
  "audioMass.open.appendQuestion": ["Append the take to the end to copy a section from it and paste it over the selection. Opening the new file replaces the current track in the editor.", "Добавьте дубль в конец, чтобы скопировать из него фрагмент и вставить вместо выделения. Если открыть новый файл, он заменит текущий в редакторе.", "将这次录音追加到末尾，就能从中复制片段并粘贴到选区，替换原有内容。直接打开新文件会替换编辑器中的当前音轨。", "テイクを末尾に追加すると、その一部をコピーして選択範囲に上書きできます。新しいファイルを開くと、編集中のトラックが置き換わります。", "테이크를 끝에 추가하면 원하는 부분을 복사해 선택 영역에 덮어쓸 수 있습니다. 새 파일을 열면 편집 중인 트랙이 새 파일로 바뀝니다.", "Adicione a gravação ao final para copiar um trecho dela e colá-lo no lugar da seleção. Ao abrir o novo arquivo, você substitui a faixa atual no editor."],
  "audioMass.open.canceled": ["Canceled Loading", "Загрузка отменена", "已取消加载", "読み込みをキャンセルしました", "불러오기를 취소했습니다", "Carregamento cancelado"],
  "audioMass.open.loaded": ["Loaded Successfully", "Загрузка завершена", "加载成功", "読み込みました", "불러왔습니다", "Carregamento concluído"],
  "audioMass.edit.delete": ["Delete", "Удалить", "删除", "削除", "삭제", "Excluir"],
  "audioMass.edit.recordAudio": ["Record Audio", "Записать звук", "录制音频", "音声を録音", "오디오 녹음", "Gravar áudio"],
  "audioMass.status.cutRange": ["Cut :: {start} to {end}", "Вырезано: с {start} до {end}", "已剪切：{start} 至 {end}", "切り取り: {start} 〜 {end}", "잘라냄: {start} ~ {end}", "Recortado: {start} a {end}"],
  "audioMass.status.deleteRange": ["Delete :: {start} to {end}", "Удалено: с {start} до {end}", "已删除：{start} 至 {end}", "削除: {start} 〜 {end}", "삭제됨: {start} ~ {end}", "Excluído: {start} a {end}"],
  "audioMass.status.copied": ["Copied range", "Участок скопирован", "已复制选区", "範囲をコピーしました", "영역을 복사했습니다", "Trecho copiado"],
  "audioMass.status.silenceInserted": ["Inserted Silence", "Вставлена тишина", "已插入静音", "無音を挿入しました", "무음을 삽입했습니다", "Silêncio inserido"],
  "audioMass.status.pastedAt": ["Paste to {time}", "Вставлено в {time}", "已粘贴到 {time}", "{time} に貼り付けました", "{time}에 붙여넣었습니다", "Colado em {time}"],
  "audioMass.status.recordedAt": ["Recorded Audio {time}", "Звук записан: {time}", "已录制音频 {time}", "音声を録音しました: {time}", "오디오를 녹음했습니다: {time}", "Áudio gravado: {time}"],
  "audioMass.status.undo": ["Undo {action}", "Отмена: {action}", "已撤销：{action}", "元に戻しました: {action}", "실행 취소: {action}", "Desfeito: {action}"],
  "audioMass.status.redo": ["Redo {action}", "Повтор: {action}", "已重做：{action}", "やり直しました: {action}", "다시 실행: {action}", "Refeito: {action}"],
  "audioMass.effects.hardLimiter.history": ["Apply Hard Limit (fx)", "Жёсткое ограничение", "应用硬限幅", "ハードリミットを適用", "하드 리미트 적용", "Aplicar limitação rígida"],
  "audioMass.effects.hardLimiter.done": ["Applied Hard Limit (fx)", "Применено жёсткое ограничение", "已应用硬限幅", "ハードリミットを適用しました", "하드 리미트를 적용했습니다", "Limitação rígida aplicada"],
  "audioMass.effects.paragraphicEq.history": ["Apply Parametric EQ (fx)", "Параметрический эквалайзер", "应用参数均衡", "パラメトリック EQ を適用", "파라메트릭 EQ 적용", "Aplicar EQ paramétrico"],
  "audioMass.effects.paragraphicEq.done": ["Applied Parametric EQ (fx)", "Применён параметрический эквалайзер", "已应用参数均衡", "パラメトリック EQ を適用しました", "파라메트릭 EQ를 적용했습니다", "EQ paramétrico aplicado"],
  "audioMass.effects.distortion.history": ["Apply Distortion (fx)", "Искажение", "应用失真", "ディストーションを適用", "디스토션 적용", "Aplicar distorção"],
  "audioMass.effects.distortion.done": ["Applied Distortion (fx)", "Применено искажение", "已应用失真", "ディストーションを適用しました", "디스토션을 적용했습니다", "Distorção aplicada"],
  "audioMass.effects.delay.history": ["Apply Delay (fx)", "Задержка", "应用延迟", "ディレイを適用", "딜레이 적용", "Aplicar delay"],
  "audioMass.effects.delay.done": ["Applied Delay (fx)", "Применена задержка", "已应用延迟", "ディレイを適用しました", "딜레이를 적용했습니다", "Delay aplicado"],
  "audioMass.effects.reverb.history": ["Apply Reverb (fx)", "Реверберация", "应用混响", "リバーブを適用", "리버브 적용", "Aplicar reverberação"],
  "audioMass.effects.reverb.done": ["Applied Reverb (fx)", "Применена реверберация", "已应用混响", "リバーブを適用しました", "리버브를 적용했습니다", "Reverberação aplicada"],
  "audioMass.effects.compressor.history": ["Apply Compressor (fx)", "Компрессия", "应用压缩", "コンプレッサーを適用", "컴프레서 적용", "Aplicar compressor"],
  "audioMass.effects.compressor.done": ["Applied Compressor (fx)", "Применена компрессия", "已应用压缩", "コンプレッサーを適用しました", "컴프레서를 적용했습니다", "Compressor aplicado"],
  "audioMass.effects.normalize.history": ["Normalize ", "Нормализация", "归一化", "ノーマライズ", "정규화", "Normalizar"],
  "audioMass.effects.normalize.done": ["Applied Normalize", "Звук нормализован", "已归一化", "ノーマライズしました", "정규화했습니다", "Normalização aplicada"],
  "audioMass.effects.invert.history": ["Invert ", "Инверсия полярности", "反相", "位相反転", "위상 반전", "Inverter polaridade"],
  "audioMass.effects.invert.done": ["Applied Invert", "Полярность инвертирована", "已反相", "位相を反転しました", "위상을 반전했습니다", "Polaridade invertida"],
  "audioMass.effects.removeSilence.history": ["Remove Silence ", "Удаление тишины", "移除静音", "無音部分を削除", "무음 제거", "Remover silêncio"],
  "audioMass.effects.removeSilence.done": ["Applied :: Remove Silence", "Тишина удалена", "已移除静音", "無音部分を削除しました", "무음을 제거했습니다", "Silêncio removido"],
  "audioMass.effects.channels.done": ["Applied Channel Change: {mode}", "Каналы изменены: {mode}", "声道已更改：{mode}", "チャンネルを変更しました: {mode}", "채널을 변경했습니다: {mode}", "Canais modificados: {mode}"],
  "audioMass.effects.channels.flipMode": ["flip", "обмен", "交换", "入れ替え", "바꾸기", "troca"],
  "audioMass.effects.reverse.history": ["Reverse ", "Разворот", "反转播放方向", "逆再生", "역재생", "Inverter no tempo"],
  "audioMass.effects.reverse.done": ["Applied Reverse", "Звук развёрнут", "已反转播放方向", "逆再生にしました", "역재생을 적용했습니다", "Faixa invertida no tempo"],
  "audioMass.effects.noiseReduction.history": ["Apply Noise RNN (fx)", "Шумоподавление (RNN)", "应用 RNN 降噪", "RNN ノイズ低減を適用", "RNN 노이즈 감소 적용", "Aplicar redução de ruído RNN"],
  "audioMass.effects.noiseReduction.done": ["Applied Noise RNN (fx)", "Применено шумоподавление (RNN)", "已应用 RNN 降噪", "RNN ノイズ低減を適用しました", "RNN 노이즈 감소를 적용했습니다", "Redução de ruído RNN aplicada"],
  "audioMass.error.noiseReductionDownload": [
    "Could not download noise Reduction script",
    "Не удалось загрузить скрипт шумоподавления",
    "无法下载降噪脚本",
    "ノイズ低減スクリプトをダウンロードできませんでした",
    "노이즈 감소 스크립트를 다운로드할 수 없습니다",
    "Não foi possível baixar o script de redução de ruído"
  ],
  "audioMass.effects.fadeIn.history": ["Apply Fade In (fx)", "Нарастание", "应用淡入", "フェードインを適用", "페이드 인 적용", "Aplicar fade in"],
  "audioMass.effects.fadeIn.done": ["Applied Fade In (fx)", "Применено нарастание", "已应用淡入", "フェードインを適用しました", "페이드 인을 적용했습니다", "Fade in aplicado"],
  "audioMass.effects.fadeOut.history": ["Apply Fade Out (fx)", "Затухание", "应用淡出", "フェードアウトを適用", "페이드 아웃 적용", "Aplicar fade out"],
  "audioMass.effects.fadeOut.done": ["Applied Fade Out (fx)", "Применено затухание", "已应用淡出", "フェードアウトを適用しました", "페이드 아웃을 적용했습니다", "Fade out aplicado"],
  "audioMass.effects.gain.history": ["Apply Gain (fx)", "Усиление", "应用增益", "ゲインを適用", "게인 적용", "Aplicar ganho"],
  "audioMass.effects.gain.done": ["Applied Gain (fx)", "Применено усиление", "已应用增益", "ゲインを適用しました", "게인을 적용했습니다", "Ganho aplicado"],
  "audioMass.effects.rate.history": ["Apply Rate (fx)", "Скорость воспроизведения", "应用播放速率", "再生速度を適用", "재생 속도 적용", "Aplicar velocidade de reprodução"],
  "audioMass.effects.rate.done": ["Applied Rate (fx)", "Скорость воспроизведения изменена", "已应用播放速率", "再生速度を変更しました", "재생 속도를 변경했습니다", "Velocidade de reprodução aplicada"],
  "audioMass.effects.speed.history": ["Apply Speed (fx)", "Изменение скорости и высоты тона", "应用速度变更", "速度変更を適用", "속도 변경 적용", "Aplicar alteração de velocidade"],
  "audioMass.effects.speed.done": ["Applied Speed (fx)", "Скорость и высота тона изменены", "已应用速度变更", "速度を変更しました", "속도를 변경했습니다", "Alteração de velocidade aplicada"],
  "audioMass.editorTitle": ["AudioMass - Audio Editor", "AudioMass — аудиоредактор", "AudioMass - 音频编辑器", "AudioMass - オーディオエディター", "AudioMass - 오디오 편집기", "AudioMass - Editor de áudio"],
  "audioMass.frequencyAnalysisTitle": ["AudioMass - Frequency Analysis", "AudioMass — анализ частот", "AudioMass - 频率分析", "AudioMass - 周波数分析", "AudioMass - 주파수 분석", "AudioMass - Análise de frequência"],
  "audioMass.spectrumAnalysisTitle": ["AudioMass - Spectrum Analyzer", "AudioMass — анализатор спектра", "AudioMass - 频谱分析器", "AudioMass - スペクトラムアナライザー", "AudioMass - 스펙트럼 분석기", "AudioMass - Analisador de espectro"],
  "audioMass.aboutTitle": ["AudioMass - About", "AudioMass — о программе", "AudioMass - 关于", "AudioMass - このアプリについて", "AudioMass - 정보", "AudioMass - Sobre"],
  "audioMass.view.frequencyHeading": ["FREQUENCY ANALYSER", "АНАЛИЗАТОР ЧАСТОТ", "频率分析器", "周波数アナライザー", "주파수 분석기", "ANALISADOR DE FREQUÊNCIA"],
  "audioMass.view.spectrumHeading": ["SPECTRUM ANALYSER", "АНАЛИЗАТОР СПЕКТРА", "频谱分析器", "スペクトラムアナライザー", "스펙트럼 분석기", "ANALISADOR DE ESPECTRO"],
  "audioMass.view.dock": ["DOCK INTERFACE", "ЗАКРЕПИТЬ", "停靠面板", "パネルをドッキング", "패널 고정", "ACOPLAR PAINEL"],
  "audioMass.welcome": ["Welcome to AudioMass", "Добро пожаловать в AudioMass", "欢迎使用 AudioMass", "AudioMass へようこそ", "AudioMass에 오신 것을 환영합니다", "Boas-vindas ao AudioMass"],
  "audioMass.tips": ["Tips:", "Советы:", "提示：", "ヒント:", "팁:", "Dicas:"],
  "audioMass.silentModeTip": [
    "Please make sure your device is not in silent mode. You might need to physically flip the silent switch.",
    "Убедитесь, что на устройстве выключен беззвучный режим. Возможно, нужно передвинуть физический переключатель.",
    "请确认设备未处于静音模式。您可能需要拨动实体静音开关。",
    "端末が消音モードでないことを確認してください。本体の消音スイッチを切り替える必要がある場合があります。",
    "기기가 무음 모드인지 확인하세요. 기기의 무음 스위치를 전환해야 할 수 있습니다.",
    "Verifique se o dispositivo não está no modo silencioso. Talvez seja necessário mover a chave física de silêncio."
  ],
  "audioMass.shortcutsTip": [
    "Please keep in mind that most key shortcuts rely on the <strong>Shift + <u>key</u></strong> combo. (eg Shift+Z for undo, Shift+C copy, Shift+X cut... etc )",
    "Для большинства сочетаний нужно удерживать <strong>Shift + <u>клавишу</u></strong>. Например, Shift+Z — отменить, Shift+C — копировать, Shift+X — вырезать.",
    "大多数快捷键使用 <strong>Shift + <u>按键</u></strong> 组合。例如 Shift+Z 撤销，Shift+C 复制，Shift+X 剪切。",
    "ほとんどのショートカットは <strong>Shift + <u>キー</u></strong> の組み合わせです。例: Shift+Z で元に戻す、Shift+C でコピー、Shift+X で切り取り。",
    "대부분의 단축키는 <strong>Shift + <u>키</u></strong> 조합을 사용합니다. 예: Shift+Z 실행 취소, Shift+C 복사, Shift+X 잘라내기.",
    "A maioria dos atalhos usa a combinação <strong>Shift + <u>tecla</u></strong>; por exemplo, Shift+Z para desfazer, Shift+C para copiar e Shift+X para recortar."
  ],
  "audioMass.welcome.intro": [
    "AudioMass is a free, open source, web-based Audio and Waveform Editor.<br />It runs entirely in the browser with no backend and no plugins required!",
    "AudioMass — бесплатный веб-редактор звука и волновых форм с открытым кодом.<br />Он работает прямо в браузере, без сервера и плагинов.",
    "AudioMass 是一款免费的开源网页音频和波形编辑器。<br />它完全在浏览器中运行，无需后端和插件。",
    "AudioMass は無料のオープンソースのウェブ音声・波形エディターです。<br />バックエンドやプラグインなしでブラウザーだけで動作します。",
    "AudioMass는 무료 오픈 소스 웹 오디오·파형 편집기입니다.<br />백엔드나 플러그인 없이 브라우저에서 실행됩니다.",
    "O AudioMass é um editor web de áudio e formas de onda, gratuito e de código aberto.<br />Funciona inteiramente no navegador, sem servidor nem plugins."
  ],
  "audioMass.welcome.features": [
    "You can load any type of audio your browser supports and perform operations such as fade in, cut, trim, change the volume, and apply a plethora of audio effects.",
    "Открывайте любые аудиофайлы, поддерживаемые браузером: наращивайте громкость, вырезайте и обрезайте фрагменты, меняйте уровень звука и применяйте эффекты.",
    "您可以加载浏览器支持的任何音频，进行淡入、剪切、裁剪、调节音量或应用多种音频效果。",
    "ブラウザーが対応している音声を読み込み、フェードイン、切り取り、トリミング、音量調整、各種エフェクトを適用できます。",
    "브라우저가 지원하는 모든 오디오를 열고 페이드 인, 잘라내기, 다듬기, 볼륨 조절 및 다양한 오디오 효과를 적용할 수 있습니다.",
    "Carregue qualquer áudio compatível com o navegador e aplique fade in, recortes, ajustes de volume e vários outros efeitos."
  ],
  "audioMass.welcome.code": ["Check out the codebase on {github}", "Исходный код доступен на {github}", "在 {github} 查看源代码", "ソースコードは {github} で確認できます", "{github}에서 소스 코드를 확인하세요", "Confira o código-fonte no {github}"],
  "audioMass.ok": ["OK", "ОК", "确定", "OK", "확인", "OK"],
  "audioMass.dialog.cancel": ["CANCEL", "ОТМЕНА", "取消", "キャンセル", "취소", "CANCELAR"],
  "audioMass.dialog.preview": ["Preview", "Прослушать", "预听", "試聴", "미리 듣기", "Prévia"],
  "audioMass.presets.custom": ["----custom-----", "----свои-----", "----自定义-----", "----カスタム-----", "----사용자 정의-----", "----personalizados-----"],
  "audioMass.presets.label": ["Presets", "Пресеты", "预设", "プリセット", "프리셋", "Presets"],
  "audioMass.presets.manage": ["Save or Modify preset", "Сохранить или изменить пресет", "保存或修改预设", "プリセットを保存・編集", "프리셋 저장 또는 편집", "Salvar ou modificar preset"],
  "audioMass.help.article.intro": [
    "Introducing AudioMass (<a href=\"https://audiomass.co\" target=\"_blank\">https://audiomass.co</a>) an open-source web based audio and waveform editing tool.",
    "Знакомьтесь: AudioMass (<a href=\"https://audiomass.co\" target=\"_blank\">https://audiomass.co</a>) — веб-редактор звука и волновых форм с открытым кодом.",
    "认识 AudioMass（<a href=\"https://audiomass.co\" target=\"_blank\">https://audiomass.co</a>），一款开源网页音频和波形编辑器。",
    "AudioMass（<a href=\"https://audiomass.co\" target=\"_blank\">https://audiomass.co</a>）は、オープンソースのウェブ音声・波形エディターです。",
    "AudioMass(<a href=\"https://audiomass.co\" target=\"_blank\">https://audiomass.co</a>)는 오픈 소스 웹 오디오·파형 편집기입니다.",
    "Conheça o AudioMass (<a href=\"https://audiomass.co\" target=\"_blank\">https://audiomass.co</a>), um editor web de áudio e formas de onda de código aberto."
  ],
  "audioMass.help.article.overview": [
    "AudioMass lets you record, or use your existing audio tracks, and modify them by trimming, cutting, pasting or applying a plethora of effects, from compression and paragraphic equalizers to reverb, delay and distortion fx. AudioMass also supports more than 20 hotkeys combinations and a dynamic responsive interface to ensure ease of use and that your producivity remains high.\nit is written solely in plain old-school javascript, weights approximately 65kb and has no backend or framework dependencies.",
    "Записывайте звук или открывайте готовые дорожки: обрезайте, вырезайте и вставляйте фрагменты, применяйте компрессию, параграфический эквалайзер, реверберацию, задержку и искажение. Более 20 сочетаний клавиш и адаптивный интерфейс помогают работать быстрее. Редактор написан на обычном JavaScript, занимает около 65 КБ и не требует сервера или фреймворков.",
    "您可以录音或打开现有音轨，进行裁剪、剪切和粘贴，或者应用压缩、图示参数均衡、混响、延迟和失真等效果。20 多种快捷键和响应式界面让操作更高效。应用使用纯 JavaScript 编写，约 65 KB，不依赖后端或框架。",
    "音声を録音するか既存のトラックを開き、トリミング、切り取り、貼り付け、圧縮、パラグラフィック EQ、リバーブ、ディレイ、ディストーションなどを適用できます。20 種類以上のショートカットとレスポンシブな画面で作業を効率化できます。素の JavaScript で書かれており、約 65 KB で、バックエンドやフレームワークには依存しません。",
    "녹음하거나 기존 트랙을 열어 다듬기, 잘라내기, 붙여넣기를 하고 압축, 파라그래픽 EQ, 리버브, 딜레이, 디스토션을 적용할 수 있습니다. 20개 이상의 단축키와 반응형 화면이 작업을 돕습니다. 순수 JavaScript로 작성되었으며 약 65KB이고 백엔드나 프레임워크가 필요하지 않습니다.",
    "Grave áudio ou abra faixas existentes para aparar, recortar, colar e aplicar efeitos como compressão, equalização paragráfica, reverberação, delay e distorção. Mais de 20 atalhos e uma interface responsiva agilizam o trabalho. O editor foi escrito em JavaScript puro, ocupa cerca de 65 KB e não depende de servidor ou framework."
  ],
  "audioMass.help.article.compatibility": [
    "It also has very good browser and device support.",
    "Редактор работает во многих браузерах и на разных устройствах.",
    "它兼容多种浏览器和设备。",
    "多くのブラウザーと端末に対応しています。",
    "다양한 브라우저와 기기에서 사용할 수 있습니다.",
    "O editor também é compatível com vários navegadores e dispositivos."
  ],
  "audioMass.help.article.features": [":: Feature List ::", ":: Возможности ::", ":: 功能列表 ::", ":: 機能一覧 ::", ":: 기능 목록 ::", ":: Lista de recursos ::"],
  "audioMass.help.article.loading": [
    "Loading Audio, navigating the waveform, zoom and pan",
    "Загрузка звука, перемещение по волновой форме и масштабирование",
    "加载音频、浏览波形、缩放和平移",
    "音声の読み込み、波形の移動と拡大・縮小",
    "오디오 불러오기, 파형 탐색, 확대·이동",
    "Importar áudio, navegar na forma de onda, ampliar e deslocar"
  ],
  "audioMass.help.article.frequencies": ["Visualization of frequency levels", "Визуализация уровней частот", "显示各频率的电平", "周波数レベルの可視化", "주파수 레벨 시각화", "Visualizar os níveis de frequência"],
  "audioMass.help.article.peaks": ["Peak and distortion signaling", "Индикация пиков и искажений", "峰值与失真提示", "ピークと歪みの表示", "피크 및 왜곡 표시", "Indicar picos e distorções"],
  "audioMass.help.article.editing": ["Cutting/Pasting/Trimming parts of the audio", "Вырезание, вставка и обрезка аудио", "剪切、粘贴和裁剪音频", "音声の切り取り、貼り付け、トリミング", "오디오 잘라내기, 붙여넣기, 다듬기", "Recortar, colar e aparar trechos de áudio"],
  "audioMass.help.article.inversion": ["Inverting and Reversing Audio", "Инверсия полярности и разворот звука", "反相与倒放", "位相反転と逆再生", "위상 반전 및 역재생", "Inverter polaridade e reverter áudio"],
  "audioMass.help.article.mp3": ["Exporting to mp3", "Экспорт в MP3", "导出 MP3", "MP3 への書き出し", "MP3로 내보내기", "Exportar para MP3"],
  "audioMass.help.article.volume": ["Modifying volume levels", "Изменение громкости", "调整音量", "音量調整", "볼륨 조절", "Ajustar volume"],
  "audioMass.help.article.fades": ["Fade In/Out", "Нарастание и затухание", "淡入与淡出", "フェードイン・アウト", "페이드 인·아웃", "Fade in e fade out"],
  "audioMass.help.article.compressor": ["Compressor", "Компрессор", "压缩器", "コンプレッサー", "컴프레서", "Compressor"],
  "audioMass.help.article.normalization": ["Normalization", "Нормализация", "归一化", "ノーマライズ", "정규화", "Normalização"],
  "audioMass.help.article.reverb": ["Reverb", "Реверберация", "混响", "リバーブ", "리버브", "Reverberação"],
  "audioMass.help.article.delay": ["Delay", "Задержка", "延迟", "ディレイ", "딜레이", "Delay"],
  "audioMass.help.article.distortion": ["Distortion", "Искажение", "失真", "ディストーション", "디스토션", "Distorção"],
  "audioMass.help.article.pitch": ["Pitch Shift", "Изменение высоты тона", "变调", "ピッチシフト", "피치 시프트", "Alterar o tom"],
  "audioMass.help.article.history": ["Keeps track of states so you can undo mistakes", "История действий с возможностью отмены", "记录操作状态，支持撤销", "操作履歴から元に戻す", "작업 기록과 실행 취소", "Histórico de ações para desfazer alterações"],
  "audioMass.help.article.offline": ["Offline support!", "Работа без интернета", "支持离线使用！", "オフライン対応！", "오프라인 지원!", "Suporte offline!"],
  "audioMass.help.article.size": [
    "And all this, in only 83kb of JS!",
    "И всё это — всего 83 КБ JavaScript!",
    "所有这些功能只需 83 KB 的 JavaScript！",
    "これだけの機能が JavaScript わずか 83 KB に収まっています！",
    "이 모든 기능을 단 83KB의 JavaScript로 구현했습니다!",
    "E tudo isso em apenas 83 KB de JavaScript!"
  ],
  "audioMass.help.article.gettingStarted": ["Getting Started", "Начало работы", "快速入门", "使い始めるには", "시작하기", "Primeiros passos"],
  "audioMass.help.article.gettingStartedBody": [
    "To get started, drag and drop an audio file, or try the included sample.<br />\nOnce the file is loaded and you can view the waveform, zoom in, pan around, or select a region.",
    "Перетащите аудиофайл в окно или откройте встроенный пример.<br />Когда появится волновая форма, можно изменить масштаб, прокрутить её или выделить участок.",
    "拖入音频文件，或打开内置示例。<br />加载波形后，您可以缩放、平移或选择一段音频。",
    "音声ファイルをドロップするか、内蔵サンプルを開きます。<br />波形が表示されたら、拡大・縮小、スクロール、範囲選択ができます。",
    "오디오 파일을 끌어다 놓거나 내장 샘플을 열어 보세요.<br />파형이 표시되면 확대하거나 이동하거나 영역을 선택할 수 있습니다.",
    "Arraste um arquivo de áudio para a janela ou abra o exemplo incluído.<br />Quando a forma de onda aparecer, você poderá ampliar, deslocar ou selecionar um trecho."
  ],
  "audioMass.help.article.recording": ["Recording Audio", "Запись звука", "录制音频", "音声を録音する", "오디오 녹음", "Gravar áudio"],
  "audioMass.help.article.recordingBody": [
    "To record audio, simply press the Recording button, or the <i>[R]</i> key.",
    "Нажмите кнопку записи или клавишу <i>[R]</i>.",
    "点击录音按钮或按 <i>[R]</i> 键。",
    "録音ボタンを押すか、<i>[R]</i> キーを押します。",
    "녹음 버튼을 누르거나 <i>[R]</i> 키를 누르세요.",
    "Pressione o botão de gravação ou a tecla <i>[R]</i>."
  ],
  "audioMass.help.article.exporting": ["Exporting to mp3", "Экспорт в MP3", "导出 MP3", "MP3 に書き出す", "MP3로 내보내기", "Exportar para MP3"],
  "audioMass.help.article.exportingBody": [
    "In order to export back to mp3, click on 'File', then 'Export to mp3', and follow the modal's instructions.",
    "Откройте «Файл» → «Экспорт / скачивание», выберите MP3 и следуйте указаниям в диалоге.",
    "打开“文件”→“导出 / 下载”，选择 MP3，并按对话框中的提示操作。",
    "「ファイル」→「書き出し / ダウンロード」で MP3 を選び、ダイアログの案内に従います。",
    "‘파일’ → ‘내보내기 / 다운로드’에서 MP3를 선택한 뒤 대화 상자의 안내를 따르세요.",
    "Abra «Arquivo» → «Exportar / Baixar», selecione MP3 e siga as instruções da janela."
  ],
  "audioMass.help.article.story": [
    "The story behind AudioMass. And a short rant on web interfaces.",
    "Как появился AudioMass, и немного о веб-интерфейсах",
    "AudioMass 的来历与对网页界面的一点看法",
    "AudioMass ができるまで、そしてウェブの画面設計について",
    "AudioMass의 탄생과 웹 인터페이스에 대한 이야기",
    "A história do AudioMass e um desabafo sobre interfaces web"
  ],
  "audioMass.help.article.storyBody": [
    "I wrote AudioMass back in June 2018 and it stayed dormant on my hard disk until I decided to share it with the world today (July 13th, 19 -- but you might be seeing this in 2020. Hi!!).\nIt started as a personal small tool for quick visualization of waveforms. Later I added the ability to cut/copy/paste as well as fade in and out. And soon after good 'ol feature creep and perfectionism took over! Soon after, it turned to a challenge to see how close to a full-featured waveform editor it can get, whilst maintaining acceptable performance and small filesize.",
    "Я написал AudioMass в июне 2018 года. Он пролежал на диске до 13 июля 2019-го, когда я решил поделиться им (а вы, может быть, читаете это в 2020-м. Привет!). Сначала это был личный инструмент для быстрого просмотра волновых форм. Потом я добавил вырезание, копирование, вставку, нарастание и затухание. Возможностей хотелось всё больше, и в итоге я решил проверить, можно ли приблизиться к полноценному редактору, сохранив быстродействие и малый размер.",
    "我在 2018 年 6 月写了 AudioMass，直到 2019 年 7 月 13 日决定发布前，它一直躺在硬盘上（也许你在 2020 年才看到。你好！）。它起初只是我用来快速查看波形的小工具，后来加上了剪切、复制、粘贴、淡入和淡出。随着功能越做越多，我想试试能不能在体积小、性能尚可的前提下，做出接近完整功能的波形编辑器。",
    "AudioMass を書いたのは 2018 年 6 月です。2019 年 7 月 13 日に公開を決めるまで、ずっとハードディスクに眠っていました（2020 年に読んでいるかもしれませんね。こんにちは！）。最初は波形をすぐに確認する個人用の小さなツールでした。切り取り・コピー・貼り付けやフェードを加えるうちに、軽さと速さを保ったまま、どこまで本格的な波形エディターに近づけられるか試したくなりました。",
    "AudioMass는 2018년 6월에 만들었습니다. 2019년 7월 13일에 공개를 결심하기까지 하드 디스크에 잠들어 있었죠(2020년에 읽고 계신다면, 안녕하세요!). 원래는 파형을 빠르게 확인하는 개인용 도구였지만 잘라내기, 복사, 붙여넣기, 페이드 인·아웃을 추가했습니다. 기능이 늘어나면서 가볍고 빠르면서도 완전한 파형 편집기에 얼마나 가까이 다가갈 수 있는지 시험해 보고 싶어졌습니다.",
    "Escrevi o AudioMass em junho de 2018. Ele ficou no meu disco até 13 de julho de 2019, quando decidi compartilhá-lo (talvez você esteja lendo em 2020. Olá!). Começou como uma pequena ferramenta pessoal para visualizar formas de onda. Acrescentei recorte, cópia, colagem e fades. Conforme as funções se acumularam, surgiu o desafio de chegar perto de um editor completo sem sacrificar a velocidade nem aumentar muito o tamanho."
  ],
  "audioMass.help.article.daws": [
    "In general I am a big fan of the interfaces of DAWs <i>(Digital Audio Workstations)</i>, they are extremely, complex, intricate, versatile, and they manage to remain visually pleasant even through their infinite options and knobs. Many times I feel the web has taken a very wrong turn, as amazing interfaces such as...",
    "Я люблю интерфейсы DAW <i>(цифровых звуковых рабочих станций)</i>: они сложные, гибкие и при этом приятны на вид, несмотря на множество регуляторов. Когда смотришь на такие примеры, кажется, что веб-интерфейсы свернули не туда…",
    "我很喜欢 DAW<i>（数字音频工作站）</i>的界面：它们复杂灵活，即使选项和旋钮众多也赏心悦目。看到下面这些优秀的界面，我常觉得网页界面走错了方向……",
    "私は DAW <i>（デジタル・オーディオ・ワークステーション）</i>の画面が好きです。複雑で多機能なのに、たくさんの設定やノブがあっても美しくまとまっています。次のような例を見ると、ウェブの画面は違う方向に進んでしまったと感じます。",
    "저는 DAW<i>(디지털 오디오 워크스테이션)</i> 화면을 좋아합니다. 복잡하고 다재다능하며 수많은 설정과 노브가 있어도 보기 좋습니다. 아래와 같은 화면을 보면 웹이 잘못된 방향으로 나아갔다는 생각이 들곤 합니다.",
    "Gosto muito das interfaces de DAWs <i>(estações de trabalho de áudio digital)</i>: são complexas e versáteis, mas agradáveis mesmo com tantos controles. Ao olhar para exemplos como os abaixo, muitas vezes me parece que a web tomou o rumo errado…"
  ],
  "audioMass.help.article.designChoice": [
    "Existed for more than 10-15 years now, while we are struggling with animating some rectangles for 60fps... So for AudioMass I wanted to try and make a fast and performant interface. Drawing inspiration from the examples I mentioned earlier rather than the tradiional web development practices. This is my unconvincing but truthfull excuse as to why the code is ugly; it is focused on being fast and getting the job done, with little regard on structure.",
    "Такие интерфейсы существовали уже 10–15 лет назад, а в вебе мы всё ещё стараемся анимировать прямоугольники при 60 кадрах в секунду. Для AudioMass я хотел сделать быстрый интерфейс и вдохновлялся этими примерами, а не привычными подходами веб-разработки. Это моё не очень убедительное, но честное объяснение, почему код неказист: важнее были скорость и результат, чем структура.",
    "这类界面十多年前就有了，我们却还在费力让网页上的矩形达到每秒 60 帧。做 AudioMass 时，我想要一个快速流畅的界面，灵感来自这些例子，而不是传统网页开发方式。代码不好看的理由不太令人信服，但确实如此：我更看重速度和功能，而不是结构。",
    "こういった画面は 10～15 年も前からある一方、ウェブでは長方形を毎秒 60 フレームで動かすことにも苦労しています。AudioMass では従来のウェブ開発より、これらの例を手本に高速な画面を目指しました。コードがきれいでない理由としては説得力に欠けますが、構造より速度と動作を重視したのです。",
    "이런 화면은 10~15년 전부터 있었는데, 웹에서는 여전히 사각형을 60fps로 움직이기도 어렵습니다. AudioMass에서는 전통적인 웹 개발 방식보다 위 사례에서 영감을 얻어 빠른 화면을 만들고 싶었습니다. 코드가 보기 좋지 않은 이유이기도 합니다. 구조보다 속도와 동작을 우선했습니다.",
    "Essas interfaces já existiam havia 10 a 15 anos, enquanto ainda batalhávamos para animar retângulos a 60 quadros por segundo. Para o AudioMass, quis criar uma interface rápida inspirada nesses exemplos, não nas práticas tradicionais da web. É minha desculpa pouco convincente, mas sincera, para o código feio: priorizei velocidade e funcionamento, não estrutura."
  ],
  "audioMass.help.article.interface": ["Building the interface", "Как устроен интерфейс", "构建界面", "画面を組み立てる", "인터페이스 만들기", "Construindo a interface"],
  "audioMass.help.article.playButton": [
    "Let's say we have a <i>\"PLAY\"</i> button and when we press it the track begins to play. I suppose we would want the button's color and state to reflect that the track is now playing. So naively we would do something like;",
    "Допустим, кнопка <i>«ВОСПРОИЗВЕСТИ»</i> запускает дорожку. Цвет и состояние кнопки должны показать, что звук воспроизводится. Упрощённо это можно сделать так:",
    "假设按下<i>“播放”</i>按钮就开始播音，我们希望按钮颜色和状态反映正在播放。最直接的做法如下：",
    "<i>「再生」</i>ボタンを押すとトラックが再生されるとします。ボタンの色や状態にも再生中であることを反映したいので、まずは次のように書けそうです。",
    "<i>‘재생’</i> 버튼을 누르면 트랙이 재생된다고 가정해 보겠습니다. 버튼의 색과 상태가 재생 중임을 보여 주려면 단순하게 다음과 같이 작성할 수 있습니다.",
    "Imagine que um botão <i>«REPRODUZIR»</i> inicie a faixa. Queremos que a cor e o estado do botão indiquem que ela está tocando. Uma primeira tentativa seria:"
  ],
  "audioMass.help.article.spacebar": [
    "But what happens if we have a hotkey that triggers the same action? Let's say we press <i>[SPACEBAR]</i> and the track begins to play. Do we modify that button's class in the spacebar's handler?",
    "А если ту же команду запускает горячая клавиша? Допустим, нажимаем <i>[ПРОБЕЛ]</i>, и дорожка начинает играть. Менять класс кнопки в обработчике пробела?",
    "如果还有一个快捷键可以执行同样的操作呢？假设按下<i>［空格键］</i>后开始播放，要在空格键的处理函数里修改按钮的类吗？",
    "同じ動作をショートカットでも実行できる場合はどうでしょう。<i>［スペースキー］</i>で再生を始めるとき、そのハンドラーでボタンのクラスを変えるのでしょうか？",
    "같은 동작을 하는 단축키가 있다면 어떻게 할까요? <i>[스페이스바]</i>로 재생할 때 키 처리기에서 버튼의 클래스를 변경할까요?",
    "E se um atalho executar a mesma ação? Se a <i>[BARRA DE ESPAÇO]</i> iniciar a faixa, alteramos a classe do botão no manipulador da tecla?"
  ],
  "audioMass.help.article.coupling": [
    "And what happens, if there are 2 buttons, or one gets dynamically removed? Do we do selectAll and iterate? Hmmm...<br />\nAnd if the track is playing and we hit <i>[SPACEBAR]</i> or the play button again, we need to stop playing. What do we do then? You can see how this becomes messy very quickly as everything gets very tighlty coupled together in a big dependency ball.",
    "А если кнопок две или одну из них удаляют во время работы? Искать все кнопки и перебирать их?<br />Если снова нажать <i>[ПРОБЕЛ]</i> или кнопку воспроизведения, дорожка должна остановиться. Как это обработать? Легко заметить, как быстро всё переплетается в клубок зависимостей.",
    "如果有两个按钮，或一个按钮被动态移除呢？要找出所有按钮并逐一处理吗？<br />播放时再次按<i>［空格键］</i>或播放按钮，还得停止。这要怎么做？很快，各部分就会紧紧耦合，依赖关系也会变得混乱。",
    "ボタンが二つある、あるいは後で一つ消える場合はどうでしょう。すべて選んで順に処理しますか？<br />再生中に <i>［スペースキー］</i>や再生ボタンをもう一度押すと停止させる必要があります。このままでは依存関係が絡み合い、すぐに管理しづらくなります。",
    "버튼이 두 개이거나 하나가 동적으로 사라지면 어떨까요? 모두 찾아서 하나씩 처리할까요?<br />재생 중 <i>[스페이스바]</i>나 재생 버튼을 다시 누르면 멈춰야 합니다. 이렇게 하면 구성 요소가 서로 얽혀 금방 복잡해집니다.",
    "E se houver dois botões ou um deles for removido dinamicamente? Colhemos todos e percorremos a lista?<br />Se a faixa já estiver tocando, pressionar a <i>[BARRA DE ESPAÇO]</i> ou o botão novamente precisa parar a reprodução. Logo tudo vira um emaranhado de dependências."
  ],
  "audioMass.help.article.observer": [
    "Introducing the observer pattern. Actions are represented by events. So the above logic and be expressed as;",
    "Здесь помогает паттерн «Наблюдатель». Действия представлены событиями, и предыдущий пример можно записать так:",
    "这时可以引入观察者模式，用事件表示操作。上面的逻辑可以写成：",
    "ここでオブザーバーパターンを使います。アクションをイベントとして表すと、上の処理はこう書けます。",
    "이때 옵저버 패턴을 사용할 수 있습니다. 동작을 이벤트로 나타내면 위 로직은 다음과 같이 표현됩니다.",
    "Aqui entra o padrão Observador. As ações são representadas por eventos, e a lógica acima pode ser escrita assim:"
  ],
  "audioMass.help.article.events": [
    "Now this is completely decoupled and dependency free! The button will set its state according to the events it receives, and both the button and the spacebar key rely on the same mechanisms.\nYou may notice the vocabulary we are using. <i>\"Request\"</i>, <i>\"Will\"</i> and <i>\"Did\"</i>. These are arbitrarilly chosen to impose some extra structure.<br /> <i>\"Request\"</i> denotes intent to perform an action, it is not guaranteed that the action will execute as there might be conditions preventing it (eg unitialized or still loading objects). <i>\"Will\"</i> means that the conditions passed and we are attempting to perform the action. And <i>\"Did\"</i> means that the action just got performed.<br />\nIt might be a bit too verbose, but it worked very well for structuring AudioMass's interface.",
    "Теперь компоненты не зависят друг от друга: кнопка меняет состояние при получении событий, а кнопка и пробел используют один механизм. Имена <i>“Request”</i>, <i>“Will”</i> и <i>“Did”</i> добавляют структуру.<br /> <i>“Request”</i> — намерение: действие может не состояться, например если объект ещё загружается. <i>“Will”</i> — условия соблюдены, начинается выполнение. <i>“Did”</i> — действие выполнено.<br />Это многословно, но для интерфейса AudioMass подход сработал хорошо.",
    "现在这些部分彼此独立：按钮收到事件后更新状态，点击按钮和按空格键走同一套机制。<i>“Request”</i>、<i>“Will”</i> 和 <i>“Did”</i> 让结构更清晰。<br /><i>“Request”</i> 表示意图，不保证执行（例如对象尚未初始化或仍在加载）。<i>“Will”</i> 表示条件满足，准备执行。<i>“Did”</i> 表示刚刚完成。<br />这种方式略显啰嗦，但很适合组织 AudioMass 的界面。",
    "これで部品同士は独立しました。ボタンは受け取ったイベントで状態を変え、ボタンとスペースキーは同じ仕組みを使います。<i>“Request”</i>、<i>“Will”</i>、<i>“Did”</i> は構造を分かりやすくする名前です。<br /><i>“Request”</i> は実行の意図です。未初期化や読み込み中などで実行されないこともあります。<i>“Will”</i> は条件を満たして実行に進むこと、<i>“Did”</i> は実行した直後を示します。<br />少し冗長ですが、AudioMass の画面を整理するのに役立ちました。",
    "이제 서로의 구현에 의존하지 않습니다. 버튼은 이벤트를 받아 상태를 바꾸고, 버튼과 스페이스바 모두 같은 방식으로 동작합니다. <i>“Request”</i>, <i>“Will”</i>, <i>“Did”</i>는 구조를 드러내기 위해 쓴 이름입니다.<br /><i>“Request”</i>는 의도만 나타내므로 초기화나 로딩이 끝나지 않았다면 실행되지 않을 수 있습니다. <i>“Will”</i>은 조건을 충족해 실행하려 한다는 뜻이고, <i>“Did”</i>는 방금 실행되었다는 뜻입니다.<br />조금 장황하지만 AudioMass의 인터페이스를 구성하는 데 잘 맞았습니다.",
    "Agora as partes são independentes. O botão muda de estado conforme os eventos que recebe, e tanto ele quanto a barra de espaço usam o mesmo mecanismo. <i>“Request”</i>, <i>“Will”</i> e <i>“Did”</i> ajudam a estruturar o fluxo.<br /><i>“Request”</i> é uma intenção, sem garantia de execução se algo ainda estiver carregando ou não tiver sido inicializado. <i>“Will”</i> indica que as condições foram atendidas e a ação vai começar. <i>“Did”</i> indica que ela acabou de ocorrer.<br />É um pouco verboso, mas funcionou bem na organização da interface do AudioMass."
  ],
  "audioMass.help.article.dockable": ["Dockable UI", "Отсоединяемые панели", "可停靠面板", "ドッキングできる画面", "분리 가능한 패널", "Painéis acopláveis"],
  "audioMass.help.article.dockableBody": [
    "One thing I love about DAW interfaces, is that every window can be pulled out of the main host. I fondly remember having 3 screens full of VST plugins. So can we do the same in the browser?",
    "В DAW мне нравится возможность отсоединить любое окно от основного. Помню, как у меня было три экрана с VST-плагинами. Можно ли повторить это в браузере?",
    "我喜欢 DAW 的一点是所有窗口都可以从宿主界面分离。我还记得三个屏幕都摆满 VST 插件的情景。浏览器也能这样做吗？",
    "DAW ではどのウィンドウも本体から切り離せます。三つの画面を VST プラグインで埋めていたのを懐かしく思います。ブラウザーでもできるでしょうか？",
    "DAW에서는 모든 창을 메인 화면에서 분리할 수 있어 좋습니다. VST 플러그인으로 화면 세 개를 채웠던 기억이 나네요. 브라우저에서도 가능할까요?",
    "Uma coisa que adoro nas interfaces de DAW é poder destacar qualquer janela da principal. Lembro com carinho de ter três telas cheias de plugins VST. Dá para fazer o mesmo no navegador?"
  ],
  "audioMass.help.article.popup": [
    "Yes! And it is using some of the oldest tricks in the book. Essentially we create a pop-up window with <i>window.open</i> and just pass buffers to its <i>documentWindow</i> object. Surprisingly it is quite performant on all browsers except IE Edge. I believe they are serializing in ascii or base64 every packet or something. Also Chrome has an interesting bug where you can't pass more than 512 byte buffers.",
    "Да, и очень старым способом. Открываем окно через <i>window.open</i> и передаём буферы его объекту <i>documentWindow</i>. Это неожиданно быстро во всех браузерах, кроме IE Edge: возможно, там каждый пакет преобразуют в ASCII или Base64. У Chrome тоже была интересная ошибка: буферы длиннее 512 байт не передавались.",
    "可以，用的是老办法：通过 <i>window.open</i> 打开弹出窗口，再把缓冲区传给它的 <i>documentWindow</i> 对象。除了 IE Edge，各浏览器的性能出乎意料地好。我猜它会把每个数据包序列化为 ASCII 或 Base64。Chrome 也有个有趣的问题：无法传递超过 512 字节的缓冲区。",
    "できます。昔からある方法で、<i>window.open</i> でポップアップを開き、その <i>documentWindow</i> オブジェクトにバッファーを渡すだけです。IE Edge を除けば意外に高速です。おそらくパケットごとに ASCII や Base64 に変換しているのでしょう。Chrome にも 512 バイトを超えるバッファーを渡せない不具合がありました。",
    "가능합니다. 오래된 방식으로 <i>window.open</i>을 호출해 팝업을 열고 <i>documentWindow</i> 객체에 버퍼를 전달합니다. IE Edge를 제외하면 뜻밖에 빠릅니다. 아마 패킷마다 ASCII나 Base64로 직렬화하는 듯합니다. Chrome에서도 512바이트가 넘는 버퍼를 전달할 수 없는 문제가 있었습니다.",
    "Sim, com um truque antigo: abrimos uma janela por <i>window.open</i> e passamos os buffers para seu objeto <i>documentWindow</i>. O desempenho é surpreendentemente bom, exceto no IE Edge, que talvez converta cada pacote para ASCII ou Base64. No Chrome havia um problema curioso: não era possível passar buffers com mais de 512 bytes."
  ],
  "audioMass.help.article.iframe": [
    "So for the undocked window, we call <i>window.open</i>. But how do we make it work when it is docked? It would be quite cumbersome to write the same functionality twice, once as a standalone page, and once as an in-page script. Luckily we can avoid that completely, and re-use the same page by using iframes.",
    "Отдельное окно открывается через <i>window.open</i>. Но что делать, когда панель встроена? Реализовывать одно и то же дважды — на отдельной странице и внутри редактора — неудобно. С помощью iframe можно повторно использовать ту же страницу.",
    "独立窗口使用 <i>window.open</i>。但面板停靠时呢？为独立页面和页内脚本各写一套功能很麻烦。借助 iframe，可以复用同一个页面。",
    "切り離した画面は <i>window.open</i> で開きます。組み込むとき、独立ページとページ内スクリプトの両方に同じ処理を書くのは面倒です。iframe を使えば同じページを再利用できます。",
    "분리된 창에는 <i>window.open</i>을 씁니다. 패널을 고정했을 때 별도 페이지와 페이지 내 스크립트에 같은 기능을 두 번 구현하면 번거롭습니다. iframe을 쓰면 같은 페이지를 재사용할 수 있습니다.",
    "A janela destacada usa <i>window.open</i>. E quando o painel fica acoplado? Seria trabalhoso duplicar a funcionalidade em uma página separada e em um script interno. Com um iframe, reutilizamos a mesma página."
  ],
  "audioMass.help.article.parentWindow": [
    "The only difference is that the undocked version uses <i>window.opener</i> to refference its parent, whereas the iframe uses <i>window.parent</i>.",
    "Отдельное окно обращается к родительскому через <i>window.opener</i>, а iframe — через <i>window.parent</i>.",
    "区别只是独立窗口用 <i>window.opener</i> 引用父窗口，iframe 则用 <i>window.parent</i>。",
    "違いは参照先だけです。切り離したウィンドウは <i>window.opener</i>、iframe は <i>window.parent</i> を使います。",
    "분리된 창은 <i>window.opener</i>로, iframe은 <i>window.parent</i>로 상위 창을 참조합니다.",
    "A única diferença é que a janela destacada referencia a original com <i>window.opener</i>, enquanto o iframe usa <i>window.parent</i>."
  ],
  "audioMass.help.article.future": ["Future work and performance considerations", "Дальнейшие планы и производительность", "未来计划与性能考量", "今後の予定とパフォーマンス", "앞으로의 계획과 성능", "Trabalhos futuros e considerações de desempenho"],
  "audioMass.help.article.multitrack": [
    "The next big feature that is planned, is multitrack support. The ability to mix tracks and different sounds is currently lacking and its usefulness as it stands is limited.",
    "Следующая крупная функция в планах — многодорожечность. Пока нет возможности смешивать дорожки и разные звуки, что ограничивает применение редактора.",
    "计划中的下一个大功能是多轨支持。目前不能混合不同音轨和声音，限制了编辑器的用途。",
    "次の大きな予定はマルチトラック対応です。今は複数のトラックや音をミックスできないため、用途が限られています。",
    "다음 주요 기능으로 멀티트랙 지원을 계획하고 있습니다. 현재는 여러 트랙과 소리를 섞을 수 없어 용도가 제한적입니다.",
    "O próximo grande recurso planejado é o suporte a múltiplas faixas. Por enquanto não dá para misturar faixas e sons diferentes, o que limita o uso do editor."
  ],
  "audioMass.help.article.improvements": [
    "There is also a lot of room for improvement in almost all aspects.",
    "Почти всё ещё можно улучшить.",
    "几乎各个方面还有改进空间。",
    "ほとんどの部分に改善の余地があります。",
    "거의 모든 부분에 개선 여지가 있습니다.",
    "Ainda há espaço para melhorar quase tudo."
  ],
  "audioMass.help.article.library": [
    "First of all we can further reduce the filesize by around 20kb by removing the library we are using for rendering the waveform. We use only a fraction of its functionality so there is no reason to include it all.",
    "Во-первых, можно сэкономить ещё около 20 КБ, убрав библиотеку отрисовки волновой формы. Мы используем лишь часть её возможностей, поэтому нет причин включать её целиком.",
    "首先，移除用于绘制波形的库还能减小约 20 KB。我们只用其中少数功能，不必打包整个库。",
    "まず、波形描画ライブラリーを外せば約 20 KB 小さくできます。機能の一部しか使っていないので、全部含める必要はありません。",
    "우선 파형 렌더링 라이브러리를 제거하면 약 20KB를 줄일 수 있습니다. 일부 기능만 쓰므로 전체를 포함할 필요는 없습니다.",
    "Podemos reduzir cerca de 20 KB removendo a biblioteca que desenha a forma de onda. Usamos apenas uma parte de seus recursos, então não precisamos incluí-la inteira."
  ],
  "audioMass.help.article.rendering": [
    "We can also optimize a lot the rendering of the waveform. I heavily modified the library used to compute and draw only the visible range. However it is still clearing and re-drawing all of the canvas at each frame. We can take advantage of 2d Context's translate calls, and shift the canvas around instead of redrawing all of the pixels.",
    "Саму отрисовку тоже можно ускорить. Я переделал библиотеку так, чтобы она считала и рисовала только видимый участок, но холст всё равно очищается и рисуется целиком в каждом кадре. Вместо этого можно смещать содержимое через translate двумерного контекста.",
    "波形绘制也有不少优化空间。我改过库，让它只计算和绘制可见区域，但每一帧仍会清空并重绘整个画布。可以利用 2D 上下文的 translate 平移画布，不必重绘每个像素。",
    "波形の描画も大幅に最適化できます。ライブラリーを変更して可視範囲だけ計算・描画しますが、各フレームでキャンバス全体を消去して描き直しています。2D コンテキストの translate でずらせば、全ピクセルを再描画する必要はありません。",
    "파형 렌더링도 최적화할 수 있습니다. 보이는 범위만 계산하고 그리도록 라이브러리를 고쳤지만 여전히 프레임마다 캔버스를 전부 지우고 다시 그립니다. 2D 컨텍스트의 translate로 캔버스를 옮기면 모든 픽셀을 다시 그리지 않아도 됩니다.",
    "Também dá para otimizar o desenho da forma de onda. Adaptei a biblioteca para calcular e desenhar só o trecho visível, mas ela ainda limpa e redesenha toda a tela a cada quadro. Podemos deslocá-la com translate no contexto 2D em vez de redesenhar cada pixel."
  ],
  "audioMass.help.article.background": [
    "We can also move some operations to a background thread, such as the filters processing so that the UI does not freeze when applying a long chain of effects.",
    "Некоторые операции, например работу фильтров, можно вынести в фоновый поток, чтобы интерфейс не зависал при применении длинной цепочки эффектов.",
    "还可以把滤镜处理等操作移到后台线程，避免应用一长串效果时界面卡住。",
    "フィルター処理などをバックグラウンドのスレッドに移せば、多数のエフェクトを適用しても画面が固まらなくなります。",
    "필터 처리 등을 백그라운드 스레드로 옮기면 긴 효과 체인을 적용하는 동안 화면이 멈추지 않습니다.",
    "Também podemos mover operações como o processamento de filtros para uma thread em segundo plano, evitando que a interface trave ao aplicar muitos efeitos em sequência."
  ],
  "audioMass.help.article.webAudio": [
    "However, the biggest issue I encountered, is the Web Audio API itself. Every operation results in iterating over multiple long arrays per frame. Eventually the garbage collector fires and crackling is introduced. Only way to go around this is to use a small fftSize, but then the frequency range we have to work with is very narrow. Perhaps a pure WASM implementation would outperform trying to modify audio signals with JS. Only one way to find out I guess :) ",
    "Главная проблема, с которой я столкнулся, — сам Web Audio API. На каждом кадре приходится обходить несколько больших массивов. Когда срабатывает сборщик мусора, появляется треск. Малый fftSize помогает, но сильно сужает рабочий диапазон частот. Возможно, обработка звука целиком на WASM окажется быстрее, чем на JavaScript. Это надо проверить на практике.",
    "最大的问题是 Web Audio API 本身。每一帧的操作都要遍历多个大数组，触发垃圾回收时就会产生噼啪声。缩小 fftSize 可以缓解，但可用的频率范围会变窄。纯 WASM 处理音频也许比 JavaScript 快，试试才能知道。",
    "一番の問題は Web Audio API そのものです。各フレームで長い配列をいくつも処理し、ガベージコレクションが動くと音が途切れます。fftSize を小さくすると回避できますが、扱える周波数範囲が狭まります。WASM だけで処理すれば JavaScript より速いかもしれません。試してみるしかありません。",
    "가장 큰 문제는 Web Audio API 자체였습니다. 프레임마다 긴 배열을 여러 개 순회하고 가비지 컬렉터가 실행되면 소리가 튑니다. fftSize를 줄이면 피할 수 있지만 다룰 수 있는 주파수 범위가 좁아집니다. WASM만으로 처리하면 JavaScript보다 빠를 수도 있으니 시험해 볼 만합니다.",
    "O maior problema que encontrei foi a própria Web Audio API. Cada quadro exige percorrer vários arrays longos; quando o coletor de lixo entra em ação, surgem estalos. Um fftSize menor ajuda, mas estreita a faixa de frequências disponível. Talvez processar o áudio inteiramente em WASM seja mais rápido do que em JavaScript. Só testando para descobrir."
  ],
  "audioMass.help.article.decode": [
    "Additionally, <i>decodeAudioData</i> provides no progress callback, and no way of cancelling it. So if you attempt to load a huge audio file, you will waste resources until it gets processed. There is no way around this currently and it can get annoying if you push a big file by mistake.",
    "Кроме того, <i>decodeAudioData</i> не сообщает о ходе работы, и его нельзя отменить. Если по ошибке открыть очень большой файл, обработка будет расходовать ресурсы до завершения. Сейчас это не обойти.",
    "此外，<i>decodeAudioData</i> 不报告进度，也无法取消。如果误打开一个很大的音频文件，处理过程会一直占用资源。目前还无法绕过这个限制。",
    "また、<i>decodeAudioData</i> は進捗を通知せず、キャンセルもできません。大きな音声ファイルを誤って開くと処理が終わるまでリソースを使います。今のところ回避策はありません。",
    "또한 <i>decodeAudioData</i>는 진행 상황을 알려 주지 않고 취소할 수도 없습니다. 실수로 큰 오디오 파일을 열면 처리가 끝날 때까지 리소스를 소모합니다. 현재는 해결 방법이 없습니다.",
    "Além disso, <i>decodeAudioData</i> não indica progresso e não pode ser cancelado. Se você abrir por engano um arquivo grande, ele consumirá recursos até o fim do processamento. Por enquanto não há como evitar isso."
  ],
};

const requestedAudioMassLanguage = new URLSearchParams(location.search).get("lang");
const audioMassLanguage = audioMassLocales.includes(requestedAudioMassLanguage)
  ? requestedAudioMassLanguage
  : "en";
const audioMassLocaleIndex = audioMassLocales.indexOf(audioMassLanguage);

function tr(key, params) {
  if (!Object.hasOwn(audioMassMessages, key)) {
    throw new Error("Unknown AudioMass translation: " + key);
  }

  return audioMassMessages[key][audioMassLocaleIndex].replace(/\{(\w+)\}/g, function (_, name) {
    if (!params || !Object.hasOwn(params, name)) {
      throw new Error("Missing AudioMass translation parameter: " + key + "." + name);
    }
    return String(params[name]);
  });
}

document.documentElement.lang = audioMassLanguage;
const audioMassTitle = document.querySelector("title[data-i18n]");
if (audioMassTitle) {
  audioMassTitle.textContent = tr(audioMassTitle.dataset.i18n);
}

document.addEventListener("DOMContentLoaded", function () {
  for (const element of document.querySelectorAll("[data-i18n]:not(title)")) {
    element.textContent = tr(element.dataset.i18n);
  }
  for (const element of document.querySelectorAll("[data-i18n-html]")) {
    element.innerHTML = tr(element.dataset.i18nHtml);
  }
});

function observeAudioMassDialogs() {
  if (audioMassLanguage === "en") return;

  // The modal factory compares its Preview configuration title to route the spacebar.
  const controls = [
    [".pk_modal_cancel", {CANCEL: "audioMass.dialog.cancel"}],
    [".pk_modal_a_top", {ON: "audioMass.dialog.on", OFF: "audioMass.dialog.off", Preview: "audioMass.dialog.preview"}],
    ['.pk_sel > option[value="null"]', {Presets: "audioMass.presets.label"}],
    ['.pk_sel > option[data-custom="1"]:disabled', {"----custom-----": "audioMass.presets.custom"}],
    [".pk_sel_edt > span", {"Save or Modify preset": "audioMass.presets.manage"}],
  ];

  function translateControls(modal) {
    for (const [selector, keys] of controls) {
      for (const element of modal.querySelectorAll(selector)) {
        const label = element.textContent.trim();
        if (!Object.hasOwn(keys, label)) continue;
        const translated = tr(keys[label]);
        if (label !== translated) element.textContent = translated;
      }
    }
  }

  const controlObserver = new MutationObserver(function (records) {
    const changedModals = new Set();
    for (const {target} of records) {
      if (!target.closest(".pk_modal_title, .pk_modal_bottom")) continue;
      changedModals.add(target.closest(".pk_modal"));
    }
    changedModals.forEach(translateControls);
  });

  new MutationObserver(function (records) {
    for (const {addedNodes} of records) {
      for (const node of addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE || !node.classList.contains("pk_modal_back")) continue;
        const modal = node.querySelector(".pk_modal");
        if (!modal) continue;
        translateControls(modal);
        controlObserver.observe(modal, {childList: true, subtree: true});
      }
    }
  }).observe(document.body, {childList: true});
}
