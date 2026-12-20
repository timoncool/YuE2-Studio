import type { Language as WindowLanguage } from './translations';
import { ptExitMeanings } from './ptExtra';
import { serviceErrorStrings } from './ruFixServiceErrors';

type Language = WindowLanguage | 'sl';

// Why a song failed, in the window's language. The service sends a code and fields beside
// its English text (crates/music-server/src/song_errors.rs); here is a template for each
// code. The service's test `every_code_has_a_translation_in_every_language` checks that each
// code has a line in every window language. The codes are the same in every music studio; YuE2 adds
// its own engine's (adapter_missing … score_unsingable_adapters).

// Local-only recovery: never describe this as another generation.
export const paidCopy: Record<Language, { pending: string; memory: string; save: string; discard: string; failed: string }> = {
  en: { pending: 'Audio received, not saved to the library', memory: 'Only in memory. Save the WAV before closing.', save: 'Save to library', discard: 'Delete the unsaved audio? This cannot be undone.', failed: 'Could not save the local copy' },
  ru: { pending: 'Аудио получено, но не сохранено в библиотеке', memory: 'Только в памяти. Сохраните WAV до закрытия.', save: 'В библиотеку', discard: 'Удалить несохранённое аудио? Восстановить его будет нельзя.', failed: 'Не удалось сохранить локальную копию' },
  de: { pending: 'Audio erhalten, noch nicht in der Bibliothek', memory: 'Nur im Speicher. WAV vor dem Schließen sichern.', save: 'In Bibliothek speichern', discard: 'Ungesichertes Audio endgültig löschen?', failed: 'Lokale Kopie konnte nicht gespeichert werden' },
  sl: { pending: 'Zvok prejet, še ni v knjižnici', memory: 'Samo v pomnilniku. Pred zaprtjem shranite WAV.', save: 'Shrani v knjižnico', discard: 'Dokončno izbrišem neshranjeni zvok?', failed: 'Lokalne kopije ni bilo mogoče shraniti' },
  zh: { pending: '已收到音频，尚未存入音乐库', memory: '仅保存在内存中。请在关闭前保存 WAV。', save: '保存到音乐库', discard: '永久删除未保存的音频？此操作无法撤销。', failed: '无法保存本地副本' },
  ja: { pending: '音声を受信しましたが、ライブラリには未保存です', memory: 'メモリ内のみ。閉じる前に WAV を保存してください。', save: 'ライブラリに保存', discard: '未保存の音声を削除しますか？元には戻せません。', failed: 'ローカルコピーを保存できませんでした' },
  ko: { pending: '오디오 수신 완료, 라이브러리에 저장되지 않음', memory: '메모리에만 있습니다. 닫기 전에 WAV를 저장하세요.', save: '라이브러리에 저장', discard: '저장하지 않은 오디오를 삭제할까요? 복구할 수 없습니다.', failed: '로컬 사본을 저장하지 못했습니다' },
  pt: { pending: 'Áudio recebido, ainda não guardado na biblioteca', memory: 'Só na memória. Guarde o WAV antes de fechar.', save: 'Guardar na biblioteca', discard: 'Eliminar definitivamente o áudio não guardado?', failed: 'Não foi possível guardar a cópia local' },
  hu: { pending: 'A hang megérkezett, de nincs a könyvtárban', memory: 'Csak a memóriában van. Bezárás előtt mentse a WAV-fájlt.', save: 'Mentés a könyvtárba', discard: 'Végleg törli a nem mentett hangot?', failed: 'Nem sikerült menteni a helyi másolatot' },
};

type ErrorTexts = Record<string, string>;

const EN: ErrorTexts = {
  prompt_too_long: 'The caption and lyrics are {tokens} tokens, over the model\'s limit of {limit}: shorten the caption or the lyrics by {over} tokens.',
  training_on_card: 'A LoRA is training on the graphics card; make songs once it finishes or is stopped.',
  lost_vram: 'The graphics card ran out of memory and the song was lost. Choose a smaller model set (Settings → Models) or a shorter song, and close anything using the card.',
  lost_vram_retried: 'The graphics card ran out of memory on this song, and again when it was made with a {n} KV cache. Choose a smaller model set or a shorter song, and close whatever else uses the card.',
  lost_ram: 'The computer ran out of RAM and the song was lost. Close other programs or choose a smaller model set in Settings → Models.',
  lost_device: 'The graphics card failed during this song ({detail}) and the engine restarted, so the song was lost. The engine log is in Settings → Local engine.',
  lost_device_silent: 'The graphics card failed during this song (a CUDA or driver error) and the engine restarted, so the song was lost. The engine log is in Settings → Local engine.',
  lost_at_line: 'The engine stopped during this song and restarted, so the song was lost; its last line was {line}. The engine log is in Settings → Local engine.',
  lost: 'The engine stopped during this song and restarted, so the song was lost. The engine log is in Settings → Local engine.',
  lost_restarted: 'The engine was restarted from the studio while this song was being made, so the song was stopped. Make it again.',
  lost_exited: 'The engine crashed during this song ({meaning}exit code {exit}) and restarted, so the song was lost. The engine log is in Settings → Local engine.',
  lost_exited_at_line: 'The engine crashed during this song ({meaning}exit code {exit}) and restarted, so the song was lost; its last line was {line}. The engine log is in Settings → Local engine.',
  lost_port_set: 'The engine could not listen on port {port}, which YUE_ENGINE_PORT sets, so the song was lost: another program holds it. Close that program or set another port.',
  lost_port_taken: 'The engine could not listen on port {port}, so the song was lost: another program took the port after the studio chose it. Restart the studio: it chooses a free port at start.',
  lost_illegal_instruction: 'The engine stopped on an instruction this processor does not support (exit code {exit}), and the song was lost. Let us know and attach the log from Settings → Local engine.',
  load_vram: 'The graphics card ran out of memory while loading models. Choose a smaller quantization in Settings → Models or close anything using the card.',
  load_ram: 'The computer ran out of memory (RAM) while the engine was loading the models. Close other programs that take memory, or choose a smaller quantisation in Settings → Models.',
  engine_fatal: 'The engine stopped this song: {line}',
  engine_failed: 'The engine stopped this song; its log in Settings → Local engine has the reason.',
  engine_unreachable: 'The engine stopped answering about this song: {detail}',
  import_failed: 'The engine finished the song, but the studio could not take it into the library: {detail}',
  adapter_missing: 'The LoRA {name} is not installed; add it again on the LoRA page.',
  vocals_only_no_separator: 'Vocals only needs the stem separator: install it in Studio tools.',
  separator_unavailable: 'The stem separator cannot run on this computer: {detail}',
  engine_refused: 'The engine did not take this song: {detail}',
  context_short: 'The style, lyrics and score take {tokens} of the model\'s {context} tokens, so this song can last {can_last} s, and {asked} s were asked for. Make the song or its lyrics shorter.',
  score_unsingable: 'The score the model wrote for song {song} cannot be sung ({problem}). Draw another seed.',
  score_unsingable_adapters: 'The score the model wrote for song {song} cannot be sung ({problem}). LoRAs past their limits on the score half do this: lower their strengths or draw another seed.',
  score_unsingable_strength: 'The score could not be written: the LoRA strength on Composition is {strength}. Try 1.0.',
  not_audio: 'The graphics card computed something that is not sound on this song ({line}), so the engine stopped it instead of writing silence. Make the song again: a new run usually comes out right.',
};

const DE: ErrorTexts = {
  prompt_too_long: 'Stilbeschreibung und Songtext umfassen {tokens} Tokens, mehr als das Modell erlaubt ({limit}). Kürze die Stilbeschreibung oder den Songtext um {over} Tokens.',
  training_on_card: 'Auf der Grafikkarte trainiert gerade eine LoRA; erstelle Songs, sobald sie fertig ist oder gestoppt wurde.',
  lost_vram: 'Der Grafikkarte ging der Speicher aus. Der Song ist verloren. Wähle einen kleineren Modellsatz (Einstellungen → Modelle) oder einen kürzeren Song und schließ, was die Karte sonst noch nutzt.',
  lost_vram_retried: 'Der Grafikkarte ging bei diesem Song der Speicher aus, und erneut, als er mit einem KV-Cache von {n} erstellt wurde. Wähle einen kleineren Modellsatz oder einen kürzeren Song und schließ, was die Karte sonst noch nutzt.',
  lost_ram: 'Dem Computer ging der Arbeitsspeicher aus. Der Song ist verloren. Schließ andere Programme oder wähle unter Einstellungen → Modelle einen kleineren Modellsatz.',
  lost_device: 'Die Grafikkarte ist während dieses Songs ausgefallen ({detail}), und die Engine wurde neu gestartet; der Song ging verloren. Das Engine-Protokoll findest du unter Einstellungen → Lokale Engine.',
  lost_device_silent: 'Die Grafikkarte ist während dieses Songs ausgefallen (ein CUDA- oder Treiberfehler), und die Engine wurde neu gestartet; der Song ging verloren. Das Engine-Protokoll findest du unter Einstellungen → Lokale Engine.',
  lost_at_line: 'Die Engine hat während dieses Songs angehalten und neu gestartet; der Song ging verloren. Ihre letzte Zeile war {line}. Das Engine-Protokoll findest du unter Einstellungen → Lokale Engine.',
  lost: 'Die Engine hat während dieses Songs angehalten und neu gestartet; der Song ging verloren. Das Engine-Protokoll findest du unter Einstellungen → Lokale Engine.',
  lost_restarted: 'Die Engine wurde aus dem Studio neu gestartet, während dieser Song entstand, daher wurde der Song gestoppt. Erstelle ihn erneut.',
  lost_exited: 'Die Engine ist während dieses Songs abgestürzt ({meaning}Exit-Code {exit}) und neu gestartet; der Song ging verloren. Das Engine-Protokoll findest du unter Einstellungen → Lokale Engine.',
  lost_exited_at_line: 'Die Engine ist während dieses Songs abgestürzt ({meaning}Exit-Code {exit}) und neu gestartet; der Song ging verloren. Ihre letzte Zeile war {line}. Das Engine-Protokoll findest du unter Einstellungen → Lokale Engine.',
  lost_port_set: 'Die Engine konnte nicht auf Port {port} lauschen, den YUE_ENGINE_PORT festlegt, daher ging der Song verloren: Ein anderes Programm belegt ihn. Schließ dieses Programm oder leg einen anderen Port fest.',
  lost_port_taken: 'Die Engine konnte nicht auf Port {port} lauschen, daher ging der Song verloren: Ein anderes Programm hat den Port belegt, nachdem das Studio ihn gewählt hatte. Starte das Studio neu: Es wählt beim Start einen freien Port.',
  lost_illegal_instruction: 'Die Engine hat bei einer Anweisung angehalten, die dieser Prozessor nicht kennt (Exit-Code {exit}). Der Song ist verloren. Melde uns den Fehler und häng das Protokoll aus Einstellungen → Lokale Engine an.',
  load_vram: 'Der Grafikkarte ging beim Laden der Modelle der Speicher aus. Wähle unter Einstellungen → Modelle eine kleinere Quantisierung oder schließ, was die Karte sonst noch nutzt.',
  load_ram: 'Dem Computer ging der Arbeitsspeicher (RAM) aus, während die Engine die Modelle lud. Schließ andere speicherhungrige Programme oder wähle unter Einstellungen → Modelle eine kleinere Quantisierung.',
  engine_fatal: 'Die Engine hat diesen Song gestoppt: {line}',
  engine_failed: 'Die Engine hat diesen Song gestoppt; den Grund nennt ihr Protokoll unter Einstellungen → Lokale Engine.',
  engine_unreachable: 'Die Engine antwortet zu diesem Song nicht mehr: {detail}',
  import_failed: 'Die Engine hat den Song fertiggestellt, aber das Studio konnte ihn nicht in die Bibliothek übernehmen: {detail}',
  adapter_missing: 'Die LoRA {name} ist nicht installiert; füg sie auf der LoRA-Seite erneut hinzu.',
  vocals_only_no_separator: '„Nur Gesang“ braucht den Stem-Separator: Installiere ihn unter „Studio-Werkzeuge“.',
  separator_unavailable: 'Der Stem-Separator kann auf diesem Computer nicht laufen: {detail}',
  engine_refused: 'Die Engine hat diesen Song nicht angenommen: {detail}',
  context_short: 'Stil, Songtext und Partitur belegen {tokens} der {context} Tokens des Modells, daher kann dieser Song {can_last} s dauern, angefragt waren aber {asked} s. Mach den Song oder seinen Text kürzer.',
  score_unsingable: 'Die Partitur, die das Modell für Song {song} geschrieben hat, lässt sich nicht singen ({problem}). Zieh einen anderen Seed.',
  score_unsingable_adapters: 'Die Partitur, die das Modell für Song {song} geschrieben hat, lässt sich nicht singen ({problem}). Das passiert bei LoRAs, die auf der Partitur-Hälfte über ihren Grenzen laufen: Senk ihre Stärke oder zieh einen anderen Seed.',
  score_unsingable_strength: 'Die Partitur konnte nicht geschrieben werden: Die LoRA-Stärke bei „Komposition“ ist {strength}. Probier 1.0.',
  not_audio: 'Die Grafikkarte hat bei diesem Song etwas berechnet, das kein Klang ist ({line}), daher hat die Engine ihn gestoppt, statt Stille zu schreiben. Erstelle den Song erneut: Ein neuer Durchlauf klappt meist.',
};

const RU: ErrorTexts = {
  prompt_too_long: 'Описание и текст — {tokens} токенов, больше предела модели ({limit}): сократите описание или текст на {over} токенов.',
  training_on_card: 'На видеокарте идёт обучение LoRA: песни можно делать, когда оно закончится или будет остановлено.',
  lost_vram: 'Видеокарте не хватило памяти, песня потеряна. Выберите набор моделей поменьше (Настройки → Модели) или песню короче и закройте то, что занимает карту.',
  lost_vram_retried: 'Видеокарте не хватило памяти на этой песне и при повторе с KV-кэшем {n}. Выберите набор моделей меньше или песню короче и закройте то, что ещё занимает карту.',
  lost_ram: 'Компьютеру не хватило оперативной памяти, песня потеряна. Закройте другие программы или выберите набор моделей поменьше в Настройках → Модели.',
  lost_device: 'Во время этой песни видеокарта дала сбой ({detail}), движок перезапустился, и песня потеряна. Лог движка — в Настройках → Локальный движок.',
  lost_device_silent: 'Во время этой песни видеокарта дала сбой (ошибка CUDA или драйвера), движок перезапустился, и песня потеряна. Лог движка — в Настройках → Локальный движок.',
  lost_at_line: 'Движок остановился во время этой песни и перезапустился, песня потеряна; его последняя строка: {line}. Лог движка — в Настройках → Локальный движок.',
  lost: 'Движок остановился во время этой песни и перезапустился, песня потеряна. Лог движка — в Настройках → Локальный движок.',
  lost_restarted: 'Движок перезапустили из студии, пока делалась эта песня, поэтому песня остановлена. Сделайте её заново.',
  lost_exited: 'Движок упал во время этой песни ({meaning}код выхода {exit}) и перезапустился, песня потеряна. Лог движка — в Настройках → Локальный движок.',
  lost_exited_at_line: 'Движок упал во время этой песни ({meaning}код выхода {exit}) и перезапустился, песня потеряна; его последняя строка: {line}. Лог движка — в Настройках → Локальный движок.',
  lost_port_set: 'Движок не смог слушать порт {port}, заданный в YUE_ENGINE_PORT, песня потеряна: порт занят другой программой. Закройте её или задайте другой порт.',
  lost_port_taken: 'Движок не смог слушать порт {port}, песня потеряна: порт заняла другая программа после того, как студия его выбрала. Перезапустите студию — при старте она выберет свободный порт.',
  lost_illegal_instruction: 'Движок остановился на инструкции, которой нет у этого процессора (код выхода {exit}), песня потеряна. Сообщите нам и приложите лог из Настроек → Локальный движок.',
  load_vram: 'Видеокарте не хватило памяти при загрузке моделей. Выберите квантование поменьше в Настройках → Модели или закройте то, что занимает карту.',
  load_ram: 'У компьютера кончилась оперативная память (RAM), пока движок загружал модели. Закройте программы, которые занимают память, или выберите квантование поменьше в Настройках → Модели.',
  engine_fatal: 'Движок остановил эту песню: {line}',
  engine_failed: 'Движок остановил эту песню; причина — в его логе в Настройках → Локальный движок.',
  engine_unreachable: 'Движок перестал отвечать про эту песню: {detail}',
  import_failed: 'Движок доделал песню, но студия не смогла забрать её в медиатеку: {detail}',
  adapter_missing: 'LoRA {name} не установлена: добавьте её заново на странице LoRA.',
  vocals_only_no_separator: 'Для «Только вокал» нужна модель разделения: установите её в Инструментах.',
  separator_unavailable: 'Модель разделения не может работать на этом компьютере: {detail}',
  engine_refused: 'Движок не принял эту песню: {detail}',
  context_short: 'Стиль, текст и партитура занимают {tokens} из {context} токенов модели, поэтому песня может длиться {can_last} с, а запрошено {asked} с. Сократите песню или её текст.',
  score_unsingable: 'Партитуру, которую модель написала для песни {song}, нельзя спеть ({problem}). Попробуйте другое зерно.',
  score_unsingable_adapters: 'Партитуру, которую модель написала для песни {song}, нельзя спеть ({problem}). Так бывает, когда LoRA выкручены сверх своих пределов на партитуре: уменьшите их силу или попробуйте другое зерно.',
  score_unsingable_strength: 'Партитура не написалась: сила LoRA на «Композиции» — {strength}. Попробуйте 1,0.',
  not_audio: 'Видеокарта насчитала на этой песне не звук ({line}), и движок остановил её, а не записал тишину. Сделайте песню ещё раз: новый прогон обычно выходит правильно.',
};

const ZH: ErrorTexts = {
  prompt_too_long: '描述和歌词共 {tokens} 个 token，超过模型上限 {limit}：请把描述或歌词缩短 {over} 个 token。',
  training_on_card: '显卡正在训练 LoRA，训练结束或停止后再生成歌曲。',
  lost_vram: '显存不足，这首歌已丢失。请在“设置 → 模型”中选择更小的模型组合，或改做更短的歌曲，并关闭其他占用显卡的程序。',
  lost_vram_retried: '生成这首歌时显卡显存耗尽，用 {n} 的 KV 缓存重做时又一次耗尽。请选择更小的模型组合或更短的歌曲，并关闭其他占用显卡的程序。',
  lost_ram: '电脑内存不足，这首歌已丢失。请关闭其他程序，或在“设置 → 模型”中选择更小的模型组合。',
  lost_device: '生成这首歌时显卡出错（{detail}），引擎已重启，这首歌丢失了。引擎日志在“设置 → 本地引擎”。',
  lost_device_silent: '生成这首歌时显卡出错（CUDA 或驱动错误），引擎已重启，这首歌丢失了。引擎日志在“设置 → 本地引擎”。',
  lost_at_line: '生成这首歌时引擎停止并已重启，这首歌丢失了；它的最后一行是 {line}。引擎日志在“设置 → 本地引擎”。',
  lost: '生成这首歌时引擎停止并已重启，这首歌丢失了。引擎日志在“设置 → 本地引擎”。',
  lost_restarted: '生成这首歌时，引擎被从工作室中重新启动，因此这首歌已停止。请重新生成。',
  lost_exited: '生成这首歌时引擎崩溃（{meaning}退出码 {exit}）并已重启，这首歌丢失了。引擎日志在“设置 → 本地引擎”。',
  lost_exited_at_line: '生成这首歌时引擎崩溃（{meaning}退出码 {exit}）并已重启，这首歌丢失了；它的最后一行是 {line}。引擎日志在“设置 → 本地引擎”。',
  lost_port_set: '引擎无法监听 YUE_ENGINE_PORT 指定的端口 {port}，这首歌丢失了：该端口被其他程序占用。请关闭该程序或设置其他端口。',
  lost_port_taken: '引擎无法监听端口 {port}，这首歌丢失了：工作室选定该端口后被其他程序占用。请重启工作室，它会在启动时选择空闲端口。',
  lost_illegal_instruction: '引擎遇到此处理器不支持的指令而停止（退出码 {exit}），这首歌已丢失。请反馈此问题，并附上“设置 → 本地引擎”中的日志。',
  load_vram: '加载模型时显存不足。请在“设置 → 模型”中选择更小的量化，或关闭其他占用显卡的程序。',
  load_ram: '引擎加载模型时电脑内存（RAM）耗尽。请关闭占用内存的程序，或在“设置 → 模型”中选择更小的量化。',
  engine_fatal: '引擎停止了这首歌：{line}',
  engine_failed: '引擎停止了这首歌；原因见“设置 → 本地引擎”中的日志。',
  engine_unreachable: '引擎不再回应这首歌的状态：{detail}',
  import_failed: '引擎已完成这首歌，但工作室未能将其放入媒体库：{detail}',
  adapter_missing: 'LoRA {name} 未安装：请在 LoRA 页面重新添加。',
  vocals_only_no_separator: '“仅人声”需要分轨模型：请在“工作室工具”中安装。',
  separator_unavailable: '分轨模型无法在这台电脑上运行：{detail}',
  engine_refused: '引擎没有接受这首歌：{detail}',
  context_short: '风格、歌词和乐谱占用了模型 {context} 个 token 中的 {tokens} 个，因此这首歌最长 {can_last} 秒，而请求的是 {asked} 秒。请缩短歌曲或歌词。',
  score_unsingable: '模型为第 {song} 首歌写的乐谱无法演唱（{problem}）。请换一个种子。',
  score_unsingable_adapters: '模型为第 {song} 首歌写的乐谱无法演唱（{problem}）。LoRA 在乐谱部分超出其限度时会这样：请降低它们的强度或换一个种子。',
  score_unsingable_strength: '乐谱未能写成：LoRA 在「作曲」上的强度为 {strength}。请试试 1.0。',
  not_audio: '显卡在这首歌上算出了不是声音的数值（{line}），引擎因此停止了它，而没有写出静音。请再生成一次：重新运行通常就正常了。',
};

const JA: ErrorTexts = {
  prompt_too_long: '説明と歌詞は {tokens} トークンで、モデルの上限 {limit} を超えています：説明か歌詞を {over} トークン短くしてください。',
  training_on_card: 'グラフィックカードで LoRA の学習中です。終わるか止めてから曲を作ってください。',
  lost_vram: 'グラフィックカードのメモリが足りず、曲は失われました。「設定 → モデル」で小さいモデルセットを選ぶか、曲を短くし、カードを使っている他のものを閉じてください。',
  lost_vram_retried: 'この曲でグラフィックカードのメモリが足りなくなり、KV キャッシュ {n} で作り直したときも足りませんでした。小さいモデルセットか短い曲を選び、カードを使っている他のものを閉じてください。',
  lost_ram: 'パソコンのメモリ（RAM）が足りず、曲は失われました。他のプログラムを閉じるか、「設定 → モデル」で小さいモデルセットを選んでください。',
  lost_device: 'この曲の途中でグラフィックカードが失敗し（{detail}）、エンジンが再起動したため曲は失われました。エンジンのログは「設定 → ローカルエンジン」にあります。',
  lost_device_silent: 'この曲の途中でグラフィックカードが失敗し（CUDA またはドライバーのエラー）、エンジンが再起動したため曲は失われました。エンジンのログは「設定 → ローカルエンジン」にあります。',
  lost_at_line: 'この曲の途中でエンジンが止まって再起動し、曲は失われました。最後の行：{line}。エンジンのログは「設定 → ローカルエンジン」にあります。',
  lost: 'この曲の途中でエンジンが止まって再起動し、曲は失われました。エンジンのログは「設定 → ローカルエンジン」にあります。',
  lost_restarted: 'この曲の作成中にスタジオからエンジンが再起動されたため、曲は停止されました。もう一度作成してください。',
  lost_exited: 'この曲の途中でエンジンがクラッシュし（{meaning}終了コード {exit}）、再起動したため曲は失われました。エンジンのログは「設定 → ローカルエンジン」にあります。',
  lost_exited_at_line: 'この曲の途中でエンジンがクラッシュし（{meaning}終了コード {exit}）、再起動したため曲は失われました。最後の行：{line}。エンジンのログは「設定 → ローカルエンジン」にあります。',
  lost_port_set: 'エンジンが YUE_ENGINE_PORT で指定したポート {port} で待ち受けできず、曲は失われました。別のプログラムがそのポートを使っています。そのプログラムを閉じるか、別のポートを指定してください。',
  lost_port_taken: 'エンジンがポート {port} で待ち受けできず、曲は失われました。スタジオが選んだ後に別のプログラムがそのポートを使い始めました。スタジオを再起動してください。起動時に空いているポートを選びます。',
  lost_illegal_instruction: 'このプロセッサーが対応していない命令でエンジンが停止し（終了コード {exit}）、曲は失われました。「設定 → ローカルエンジン」のエンジンログを添えて報告してください。',
  load_vram: 'モデルの読み込み中にグラフィックカードのメモリが足りなくなりました。「設定 → モデル」でより小さい量子化を選ぶか、カードを使っている他のものを閉じてください。',
  load_ram: 'エンジンがモデルを読み込む間にパソコンのメモリ（RAM）が足りなくなりました。メモリを使う他のプログラムを閉じるか、「設定 → モデル」で小さい量子化を選んでください。',
  engine_fatal: 'エンジンがこの曲を止めました：{line}',
  engine_failed: 'エンジンがこの曲を止めました。理由は「設定 → ローカルエンジン」のログにあります。',
  engine_unreachable: 'エンジンがこの曲について応答しなくなりました：{detail}',
  import_failed: 'エンジンは曲を仕上げましたが、スタジオがライブラリに取り込めませんでした：{detail}',
  adapter_missing: 'LoRA {name} はインストールされていません。LoRA ページでもう一度追加してください。',
  vocals_only_no_separator: '「ボーカルのみ」には分離モデルが必要です。「スタジオツール」でインストールしてください。',
  separator_unavailable: '分離モデルはこのパソコンでは動きません：{detail}',
  engine_refused: 'エンジンがこの曲を受け付けませんでした：{detail}',
  context_short: 'スタイル、歌詞、楽譜でモデルの {context} トークンのうち {tokens} を使うため、この曲は {can_last} 秒までですが、{asked} 秒が指定されました。曲か歌詞を短くしてください。',
  score_unsingable: 'モデルが曲 {song} のために書いた楽譜は歌えません（{problem}）。別のシードを試してください。',
  score_unsingable_adapters: 'モデルが曲 {song} のために書いた楽譜は歌えません（{problem}）。楽譜側で LoRA を限度を超えて強くするとこうなります。強さを下げるか、別のシードを試してください。',
  score_unsingable_strength: 'スコアを書けませんでした：「作曲」の LoRA の強さが {strength} です。1.0 を試してください。',
  not_audio: 'この曲でグラフィックカードが音ではない値を計算したため（{line}）、エンジンは無音を書き出さずに止めました。もう一度作ってください。新しい実行はたいてい正しく出ます。',
};

const KO: ErrorTexts = {
  prompt_too_long: '설명과 가사가 {tokens} 토큰으로 모델 한도 {limit}을(를) 넘습니다: 설명이나 가사를 {over} 토큰 줄이세요.',
  training_on_card: '그래픽카드에서 LoRA 학습 중입니다. 학습이 끝나거나 멈춘 뒤 곡을 만드세요.',
  lost_vram: '그래픽카드 메모리가 부족해 곡을 잃었습니다. 더 작은 모델 세트(설정 → 모델)나 더 짧은 곡을 선택하고 그래픽카드를 쓰는 다른 프로그램을 닫으세요.',
  lost_vram_retried: '이 곡에서 그래픽카드 메모리가 부족했고, KV 캐시 {n}으로 다시 만들 때도 부족했습니다. 더 작은 모델 세트나 더 짧은 곡을 고르고, 카드를 쓰는 다른 것을 닫으세요.',
  lost_ram: '컴퓨터 메모리(RAM)가 부족해 곡을 잃었습니다. 다른 프로그램을 닫거나 설정 → 모델에서 더 작은 모델 세트를 선택하세요.',
  lost_device: '이 곡을 만드는 중 그래픽카드에 오류가 나서({detail}) 엔진이 다시 시작되었고 곡을 잃었습니다. 엔진 로그는 "설정 → 로컬 엔진"에 있습니다.',
  lost_device_silent: '이 곡을 만드는 중 그래픽카드에 오류가 나서(CUDA 또는 드라이버 오류) 엔진이 다시 시작되었고 곡을 잃었습니다. 엔진 로그는 "설정 → 로컬 엔진"에 있습니다.',
  lost_at_line: '이 곡을 만드는 중 엔진이 멈췄다가 다시 시작되어 곡을 잃었습니다. 마지막 줄: {line}. 엔진 로그는 "설정 → 로컬 엔진"에 있습니다.',
  lost: '이 곡을 만드는 중 엔진이 멈췄다가 다시 시작되어 곡을 잃었습니다. 엔진 로그는 "설정 → 로컬 엔진"에 있습니다.',
  lost_restarted: '이 곡을 만드는 동안 스튜디오에서 엔진을 다시 시작해 곡이 중지되었습니다. 다시 만들어 주세요.',
  lost_exited: '이 곡을 만드는 중 엔진이 비정상 종료되었고({meaning}종료 코드 {exit}) 다시 시작되어 곡을 잃었습니다. 엔진 로그는 "설정 → 로컬 엔진"에 있습니다.',
  lost_exited_at_line: '이 곡을 만드는 중 엔진이 비정상 종료되었고({meaning}종료 코드 {exit}) 다시 시작되어 곡을 잃었습니다. 마지막 줄: {line}. 엔진 로그는 "설정 → 로컬 엔진"에 있습니다.',
  lost_port_set: '엔진이 YUE_ENGINE_PORT에 지정된 포트 {port}에서 대기할 수 없어 곡을 잃었습니다. 다른 프로그램이 그 포트를 쓰고 있습니다. 그 프로그램을 닫거나 다른 포트를 지정하세요.',
  lost_port_taken: '엔진이 포트 {port}에서 대기할 수 없어 곡을 잃었습니다. 스튜디오가 포트를 고른 뒤 다른 프로그램이 그 포트를 차지했습니다. 스튜디오를 다시 시작하세요. 시작할 때 빈 포트를 고릅니다.',
  lost_illegal_instruction: '이 프로세서가 지원하지 않는 명령에서 엔진이 멈춰(종료 코드 {exit}) 곡을 잃었습니다. 설정 → 로컬 엔진의 로그를 첨부해 알려 주세요.',
  load_vram: '모델을 불러오는 동안 그래픽카드 메모리가 부족했습니다. 설정 → 모델에서 더 작은 양자화를 선택하거나 그래픽카드를 쓰는 다른 프로그램을 닫으세요.',
  load_ram: '엔진이 모델을 불러오는 동안 컴퓨터 메모리(RAM)가 부족했습니다. 메모리를 쓰는 다른 프로그램을 닫거나 "설정 → 모델"에서 더 작은 양자화를 고르세요.',
  engine_fatal: '엔진이 이 곡을 멈췄습니다: {line}',
  engine_failed: '엔진이 이 곡을 멈췄습니다. 이유는 "설정 → 로컬 엔진"의 로그에 있습니다.',
  engine_unreachable: '엔진이 이 곡에 대해 더 이상 응답하지 않습니다: {detail}',
  import_failed: '엔진은 곡을 완성했지만 스튜디오가 라이브러리로 가져오지 못했습니다: {detail}',
  adapter_missing: 'LoRA {name}이(가) 설치되어 있지 않습니다. LoRA 페이지에서 다시 추가하세요.',
  vocals_only_no_separator: '"보컬만"에는 분리 모델이 필요합니다. "스튜디오 도구"에서 설치하세요.',
  separator_unavailable: '분리 모델을 이 컴퓨터에서 실행할 수 없습니다: {detail}',
  engine_refused: '엔진이 이 곡을 받지 않았습니다: {detail}',
  context_short: '스타일, 가사, 악보가 모델의 {context} 토큰 중 {tokens}을(를) 차지해 이 곡은 최대 {can_last}초인데 {asked}초가 요청되었습니다. 곡이나 가사를 줄이세요.',
  score_unsingable: '모델이 곡 {song}을(를) 위해 쓴 악보는 부를 수 없습니다({problem}). 다른 시드를 써 보세요.',
  score_unsingable_adapters: '모델이 곡 {song}을(를) 위해 쓴 악보는 부를 수 없습니다({problem}). 악보 쪽에서 LoRA를 한도 넘게 세게 걸면 이렇게 됩니다. 강도를 낮추거나 다른 시드를 써 보세요.',
  score_unsingable_strength: '악보를 쓰지 못했습니다: ‘작곡’의 LoRA 강도가 {strength}입니다. 1.0으로 해 보세요.',
  not_audio: '그래픽카드가 이 곡에서 소리가 아닌 값을 계산해({line}) 엔진이 무음을 쓰지 않고 곡을 멈췄습니다. 곡을 다시 만드세요. 새로 실행하면 대개 제대로 나옵니다.',
};

const PT: ErrorTexts = {
  prompt_too_long: 'A descrição e a letra têm {tokens} tokens, acima do limite do modelo ({limit}): encurte a descrição ou a letra em {over} tokens.',
  training_on_card: 'Há uma LoRA a treinar na placa gráfica; fazer músicas quando terminar ou for parada.',
  lost_vram: 'A placa de vídeo ficou sem memória, e a música foi perdida. Escolha um conjunto de modelos menor (Definições → Modelos) ou uma música mais curta e feche o que estiver usando a placa.',
  lost_vram_retried: 'A placa gráfica ficou sem memória nesta música, e de novo quando foi feita com uma cache KV de {n}. Escolher um conjunto de modelos mais pequeno ou uma música mais curta, e fechar o que mais estiver a usar a placa.',
  lost_ram: 'O computador ficou sem memória RAM, e a música foi perdida. Feche outros programas ou escolha um conjunto de modelos menor em Definições → Modelos.',
  lost_device: 'A placa gráfica falhou durante esta música ({detail}) e o motor reiniciou, por isso a música perdeu-se. O registo do motor está em Definições → Motor local.',
  lost_device_silent: 'A placa gráfica falhou durante esta música (um erro de CUDA ou do controlador) e o motor reiniciou, por isso a música perdeu-se. O registo do motor está em Definições → Motor local.',
  lost_at_line: 'O motor parou durante esta música e reiniciou, por isso a música perdeu-se; a última linha foi {line}. O registo do motor está em Definições → Motor local.',
  lost: 'O motor parou durante esta música e reiniciou, por isso a música perdeu-se. O registo do motor está em Definições → Motor local.',
  lost_restarted: 'O motor foi reiniciado a partir do estúdio enquanto esta música era feita, por isso a música foi parada. Fazer de novo.',
  lost_exited: 'O motor falhou durante esta música ({meaning}código de saída {exit}) e reiniciou, por isso a música perdeu-se. O registo do motor está em Definições → Motor local.',
  lost_exited_at_line: 'O motor falhou durante esta música ({meaning}código de saída {exit}) e reiniciou, por isso a música perdeu-se; a última linha foi {line}. O registo do motor está em Definições → Motor local.',
  lost_port_set: 'O motor não conseguiu escutar na porta {port}, definida por YUE_ENGINE_PORT, por isso a música perdeu-se: outro programa está a usá-la. Fechar esse programa ou definir outra porta.',
  lost_port_taken: 'O motor não conseguiu escutar na porta {port}, por isso a música perdeu-se: outro programa ocupou a porta depois de o estúdio a escolher. Reiniciar o estúdio: escolhe uma porta livre ao arrancar.',
  lost_illegal_instruction: 'O motor parou ao encontrar uma instrução que este processador não suporta (código de saída {exit}), e a música foi perdida. Informe o problema e anexe o log de Definições → Motor local.',
  load_vram: 'A placa de vídeo ficou sem memória ao carregar os modelos. Escolha uma quantização menor em Definições → Modelos ou feche o que estiver usando a placa.',
  load_ram: 'O computador ficou sem memória (RAM) enquanto o motor carregava os modelos. Fechar outros programas que ocupem memória, ou escolher uma quantização mais pequena em Definições → Modelos.',
  engine_fatal: 'O motor parou esta música: {line}',
  engine_failed: 'O motor parou esta música; o motivo está no registo em Definições → Motor local.',
  engine_unreachable: 'O motor deixou de responder sobre esta música: {detail}',
  import_failed: 'O motor terminou a música, mas o estúdio não a conseguiu passar para a biblioteca: {detail}',
  adapter_missing: 'A LoRA {name} não está instalada; adicioná-la de novo na página LoRA.',
  vocals_only_no_separator: '«Só a voz» precisa do separador de pistas: instalá-lo nas Ferramentas do estúdio.',
  separator_unavailable: 'O separador de pistas não consegue correr neste computador: {detail}',
  engine_refused: 'O motor não aceitou esta música: {detail}',
  context_short: 'O estilo, a letra e a partitura ocupam {tokens} dos {context} tokens do modelo, por isso esta música pode durar {can_last} s, e foram pedidos {asked} s. Encurtar a música ou a letra.',
  score_unsingable: 'A partitura que o modelo escreveu para a música {song} não pode ser cantada ({problem}). Tirar outra semente.',
  score_unsingable_adapters: 'A partitura que o modelo escreveu para a música {song} não pode ser cantada ({problem}). Isto acontece com LoRAs acima dos seus limites na metade da partitura: baixar a força delas ou tirar outra semente.',
  score_unsingable_strength: 'A partitura não pôde ser escrita: a força da LoRA na Composição é {strength}. Experimentar 1.0.',
  not_audio: 'A placa gráfica calculou nesta música algo que não é som ({line}), por isso o motor parou-a em vez de gravar silêncio. Fazer a música de novo: uma nova tentativa costuma sair bem.',
};

const HU: ErrorTexts = {
  prompt_too_long: 'A leírás és a dalszöveg {tokens} token, a modell korlátja pedig {limit}. Rövidítsd a leírást vagy a dalszöveget {over} token értékben.',
  training_on_card: 'LoRA tanítása fut a videokártyán. Dalt akkor készíthetsz, ha befejeződik vagy leállítod.',
  lost_vram: 'Elfogyott a videomemória. A dal elveszett. Válassz kisebb modellcsomagot (Beállítások → Modellek) vagy rövidebb dalt, és zárd be a videokártyát használó programokat.',
  lost_vram_retried: 'Elfogyott a videomemória a dal alatt, majd a(z) {n} méretű KV-gyorsítótárral végzett újrapróbáláskor is. Válassz kisebb modellcsomagot vagy rövidebb dalt, és zárd be a videokártyát használó többi programot.',
  lost_ram: 'Elfogyott a gép memóriája (RAM). A dal elveszett. Zárd be a többi programot, vagy válassz kisebb modellcsomagot a Beállítások → Modellek alatt.',
  lost_device: 'A videokártya hibázott a dal készítése közben ({detail}), és a motor újraindult, ezért a dal elveszett. A napló a Beállítások → Helyi motor alatt található.',
  lost_device_silent: 'A videokártya hibázott (CUDA- vagy illesztőprogram-hiba), és a motor újraindult, ezért a dal elveszett. A napló a Beállítások → Helyi motor alatt található.',
  lost_at_line: 'A motor leállt és újraindult, a dal elveszett. Az utolsó naplósor: {line}. A teljes napló a Beállítások → Helyi motor alatt található.',
  lost: 'A motor a dal készítése közben leállt és újraindult, így a dal elveszett. A napló a Beállítások → Helyi motor alatt található.',
  lost_restarted: 'A motort a stúdióból újraindították a dal készítése közben, így a dal megszakadt. Készítsd el újra.',
  lost_exited: 'A motor összeomlott ({meaning}kilépési kód: {exit}) és újraindult, ezért a dal elveszett. A napló a Beállítások → Helyi motor alatt található.',
  lost_exited_at_line: 'A motor összeomlott ({meaning}kilépési kód: {exit}) és újraindult, ezért a dal elveszett. Utolsó naplósor: {line}. A teljes napló a Beállítások → Helyi motor alatt található.',
  lost_port_set: 'A motor nem tudta használni a YUE_ENGINE_PORT által megadott {port} portot: egy másik program foglalja, így a dal elveszett. Zárd be a programot, vagy adj meg másik portot.',
  lost_port_taken: 'A motor nem tudta használni a(z) {port} portot: a kiválasztása után egy másik program lefoglalta, így a dal elveszett. Indítsd újra a stúdiót. Az indításkor szabad portot választ.',
  lost_illegal_instruction: 'A motor a processzor által nem támogatott utasításnál leállt (kilépési kód: {exit}). A dal elveszett. Jelentsd nekünk a hibát a Beállítások → Helyi motor naplójával együtt.',
  load_vram: 'A modellek betöltésekor elfogyott a videomemória. Válassz kisebb kvantálást a Beállítások → Modellek alatt, vagy zárd be a videokártyát használó programokat.',
  load_ram: 'A modellek betöltésekor elfogyott a gép memóriája (RAM). Zárd be a memóriaigényes programokat, vagy válassz kisebb kvantálást a Beállítások → Modellek alatt.',
  engine_fatal: 'A motor leállította ezt a dalt: {line}',
  engine_failed: 'A motor leállította ezt a dalt. Az ok a Beállítások → Helyi motor naplójában látható.',
  engine_unreachable: 'A motor nem válaszol többet erről a dalról: {detail}',
  import_failed: 'A dal elkészült, de a stúdió nem tudta hozzáadni a könyvtárhoz: {detail}',
  adapter_missing: 'A(z) {name} LoRA nincs telepítve. Add hozzá újra a LoRA oldalon.',
  vocals_only_no_separator: 'A csak ének módhoz sávszétválasztó kell. Telepítsd az Eszközök alatt.',
  separator_unavailable: 'A sávszétválasztó nem fut ezen a gépen: {detail}',
  engine_refused: 'A motor nem fogadta el ezt a dalt: {detail}',
  context_short: 'A stílus, a dalszöveg és a kotta {tokens} tokent használ a modell {context} tokenjéből. A dal legfeljebb {can_last} mp lehet, de {asked} mp-et kértél. Rövidítsd a dalt vagy a dalszöveget.',
  score_unsingable: 'A(z) {song}. dal kottája nem énekelhető ({problem}). Válassz másik magértéket.',
  score_unsingable_adapters: 'A(z) {song}. dal kottája nem énekelhető ({problem}). Ezt a túl erős kompozíciós LoRA-k okozhatják. Csökkentsd az erősségüket, vagy válassz másik magértéket.',
  score_unsingable_strength: 'Nem sikerült kottát írni: a kompozíciós LoRA erőssége {strength}. Próbáld 1,0-val.',
  not_audio: 'A videokártya nem érvényes hangot számolt ({line}), ezért a motor leállt ahelyett, hogy csendet mentett volna. Készítsd el újra a dalt; egy új futás rendszerint sikerül.',
};

const SL: ErrorTexts = {
  prompt_too_long: 'Opis in besedilo obsegata {tokens} žetonov, več od omejitve modela ({limit}): opis ali besedilo skrajšajte za {over} žetonov.',
  training_on_card: 'Na grafični kartici se trenira LoRA; pesmi ustvarjajte, ko se konča ali je ustavljena.',
  lost_vram: 'Grafični kartici je zmanjkalo pomnilnika in pesem je izgubljena. Izberite manjši nabor modelov (Nastavitve → Modeli) ali krajšo pesem in zaprite vse, kar uporablja kartico.',
  lost_vram_retried: 'Grafični kartici je pri tej pesmi zmanjkalo pomnilnika, in znova, ko je bila izdelana s predpomnilnikom KV {n}. Izberite manjši nabor modelov ali krajšo pesem in zaprite vse drugo, kar uporablja kartico.',
  lost_ram: 'Računalniku je zmanjkalo RAM in pesem je izgubljena. Zaprite druge programe ali v Nastavitve → Modeli izberite manjši nabor modelov.',
  lost_device: 'Grafična kartica je med to pesmijo odpovedala ({detail}) in pogon se je ponovno zagnal, zato je pesem izgubljena. Dnevnik pogona je v Nastavitve → Lokalni pogon.',
  lost_device_silent: 'Grafična kartica je med to pesmijo odpovedala (napaka CUDA ali gonilnika) in pogon se je ponovno zagnal, zato je pesem izgubljena. Dnevnik pogona je v Nastavitve → Lokalni pogon.',
  lost_at_line: 'Pogon se je med to pesmijo ustavil in ponovno zagnal, zato je pesem izgubljena; njegova zadnja vrstica je bila {line}. Dnevnik pogona je v Nastavitve → Lokalni pogon.',
  lost: 'Pogon se je med to pesmijo ustavil in ponovno zagnal, zato je pesem izgubljena. Dnevnik pogona je v Nastavitve → Lokalni pogon.',
  lost_restarted: 'Pogon je bil iz studia ponovno zagnan, medtem ko se je ta pesem izdelovala, zato je bila pesem ustavljena. Ustvarite jo znova.',
  lost_exited: 'Pogon se je med to pesmijo sesul ({meaning}izhodna koda {exit}) in ponovno zagnal, zato je pesem izgubljena. Dnevnik pogona je v Nastavitve → Lokalni pogon.',
  lost_exited_at_line: 'Pogon se je med to pesmijo sesul ({meaning}izhodna koda {exit}) in ponovno zagnal, zato je pesem izgubljena; njegova zadnja vrstica je bila {line}. Dnevnik pogona je v Nastavitve → Lokalni pogon.',
  lost_port_set: 'Pogon ni mogel poslušati na vratih {port}, ki jih nastavi YUE_ENGINE_PORT, zato je pesem izgubljena: vrata zaseda drug program. Zaprite ta program ali nastavite druga vrata.',
  lost_port_taken: 'Pogon ni mogel poslušati na vratih {port}, zato je pesem izgubljena: drug program je vrata zasedel, potem ko jih je izbral studio. Znova zaženite studio: ob zagonu izbere prosta vrata.',
  lost_illegal_instruction: 'Pogon se je ustavil pri ukazu, ki ga ta procesor ne podpira (izhodna koda {exit}), in pesem je izgubljena. Sporočite nam in priložite dnevnik iz Nastavitve → Lokalni pogon.',
  load_vram: 'Grafični kartici je med nalaganjem modelov zmanjkalo pomnilnika. V Nastavitve → Modeli izberite manjšo kvantizacijo ali zaprite vse, kar uporablja kartico.',
  load_ram: 'Računalniku je zmanjkalo pomnilnika (RAM), medtem ko je pogon nalagal modele. Zaprite druge programe, ki zasedajo pomnilnik, ali v Nastavitve → Modeli izberite manjšo kvantizacijo.',
  engine_fatal: 'Pogon je to pesem ustavil: {line}',
  engine_failed: 'Pogon je to pesem ustavil; razlog je v njegovem dnevniku v Nastavitve → Lokalni pogon.',
  engine_unreachable: 'Pogon se o tej pesmi ne odziva več: {detail}',
  import_failed: 'Pogon je pesem dokončal, studio pa je ni mogel prevzeti v knjižnico: {detail}',
  adapter_missing: 'LoRA {name} ni nameščena; znova jo dodajte na strani LoRA.',
  vocals_only_no_separator: '„Samo vokal“ potrebuje ločevalnik stez: namestite ga v Orodjih studia.',
  separator_unavailable: 'Ločevalnik stez na tem računalniku ne more teči: {detail}',
  engine_refused: 'Pogon te pesmi ni sprejel: {detail}',
  context_short: 'Slog, besedilo in notni zapis zasedajo {tokens} od {context} žetonov modela, zato lahko ta pesem traja {can_last} s, zahtevanih pa je bilo {asked} s. Skrajšajte pesem ali njeno besedilo.',
  score_unsingable: 'Notnega zapisa, ki ga je model napisal za pesem {song}, ni mogoče zapeti ({problem}). Izžrebajte drugo seme.',
  score_unsingable_adapters: 'Notnega zapisa, ki ga je model napisal za pesem {song}, ni mogoče zapeti ({problem}). To povzročajo LoRA, ki na polovici za notni zapis presegajo svoje meje: znižajte njihovo moč ali izžrebajte drugo seme.',
  score_unsingable_strength: 'Notnega zapisa ni bilo mogoče napisati: moč LoRA pri Kompoziciji je {strength}. Poskusite 1.0.',
  not_audio: 'Grafična kartica je pri tej pesmi izračunala nekaj, kar ni zvok ({line}), zato jo je pogon ustavil, namesto da bi zapisal tišino. Ustvarite pesem znova: nov zagon se običajno izide.',
};

const BY_LANGUAGE: Record<Language, ErrorTexts> = { en: EN, ru: RU, zh: ZH, ja: JA, ko: KO, pt: PT, hu: HU, de: DE, sl: SL };

const SUMMARY_KEYS = {
  card_busy_training: 'card_busy_training',
  lost_device: 'generationLostDevice',
  engine_unreachable: 'generationEngineUnreachable',
  import_failed: 'generationImportFailed',
  separator_unavailable: 'generationSeparatorUnavailable',
  engine_refused: 'generationEngineRefused',
} as const;

// What an exit status of the engine means, by the service's key (song_errors.rs `EXIT_MEANINGS`), written before
// "exit code" in the templates; `none` is a status without a meaning.
const EXIT_MEANINGS: Record<Language, Record<string, string>> = {
  en: {
    access_violation: 'a crash: an access violation, ',
    illegal_instruction: 'an instruction this processor does not have, ',
    aborted: 'a crash: the engine aborted, ',
    stack_overflow: 'a crash: a stack overflow, ',
    corrupted_memory: 'a crash: corrupted memory, ',
    library: 'a library of the engine did not load, ',
    out_of_memory: 'the computer ran out of memory, ',
    none: '',
  },
  ru: {
    access_violation: 'сбой: нарушение доступа к памяти, ',
    illegal_instruction: 'инструкция, которой нет у этого процессора, ',
    aborted: 'сбой: движок прервал работу, ',
    stack_overflow: 'сбой: переполнение стека, ',
    corrupted_memory: 'сбой: повреждённая память, ',
    library: 'не загрузилась библиотека движка, ',
    out_of_memory: 'компьютеру не хватило памяти, ',
    none: '',
  },
  zh: {
    access_violation: '崩溃：内存访问冲突，',
    illegal_instruction: '此处理器不支持的指令，',
    aborted: '崩溃：引擎中止，',
    stack_overflow: '崩溃：栈溢出，',
    corrupted_memory: '崩溃：内存损坏，',
    library: '引擎的某个库未能加载，',
    out_of_memory: '计算机内存不足，',
    none: '',
  },
  ja: {
    access_violation: 'クラッシュ：アクセス違反、',
    illegal_instruction: 'このプロセッサーにない命令、',
    aborted: 'クラッシュ：エンジンが中断、',
    stack_overflow: 'クラッシュ：スタックオーバーフロー、',
    corrupted_memory: 'クラッシュ：メモリ破損、',
    library: 'エンジンのライブラリが読み込まれなかった、',
    out_of_memory: 'コンピューターのメモリ不足、',
    none: '',
  },
  ko: {
    access_violation: '충돌: 메모리 접근 위반, ',
    illegal_instruction: '이 프로세서에 없는 명령, ',
    aborted: '충돌: 엔진 중단, ',
    stack_overflow: '충돌: 스택 오버플로, ',
    corrupted_memory: '충돌: 메모리 손상, ',
    library: '엔진 라이브러리를 불러오지 못함, ',
    out_of_memory: '컴퓨터 메모리 부족, ',
    none: '',
  },
  pt: ptExitMeanings,
  hu: {
    access_violation: 'memória-hozzáférési hiba, ',
    illegal_instruction: 'a processzor által nem támogatott utasítás, ',
    aborted: 'a motor rendellenesen leállt, ',
    stack_overflow: 'veremtúlcsordulás, ',
    corrupted_memory: 'sérült memória, ',
    library: 'a motor egyik könyvtára nem töltődött be, ',
    out_of_memory: 'a gép memóriája elfogyott, ',
    none: '',
  },
  de: {
    access_violation: 'ein Absturz: Zugriffsverletzung, ',
    illegal_instruction: 'eine Anweisung, die dieser Prozessor nicht kennt, ',
    aborted: 'ein Absturz: Die Engine hat abgebrochen, ',
    stack_overflow: 'ein Absturz: Stapelüberlauf, ',
    corrupted_memory: 'ein Absturz: beschädigter Speicher, ',
    library: 'eine Bibliothek der Engine wurde nicht geladen, ',
    out_of_memory: 'dem Computer ging der Speicher aus, ',
    none: '',
  },
  sl: {
    access_violation: 'sesutje: kršitev dostopa, ',
    illegal_instruction: 'ukaz, ki ga ta procesor ne pozna, ',
    aborted: 'sesutje: pogon se je prekinil, ',
    stack_overflow: 'sesutje: prekoračitev sklada, ',
    corrupted_memory: 'sesutje: poškodovan pomnilnik, ',
    library: 'knjižnica pogona se ni naložila, ',
    out_of_memory: 'računalniku je zmanjkalo pomnilnika, ',
    none: '',
  },
};

/** A failed song as the service sent it: its English text and, when the reason has a kind, a code with fields. */
export interface SongFailure {
  message?: string | null;
  code?: string | null;
  params?: Record<string, unknown> | null;
}

/** A localized reason. A supplied summary keeps free-form service text out of the main message. */
export function songErrorText(failure: SongFailure | null | undefined, language: Language, summary?: string): string {
  const code = failure?.code;
  if (code === 'paid_audio_pending') return paidCopy[language].pending;
  if (code === 'paid_audio_in_memory') return paidCopy[language].memory;
  if (code && Object.hasOwn(SUMMARY_KEYS, code)) return serviceErrorStrings[language][SUMMARY_KEYS[code as keyof typeof SUMMARY_KEYS]];
  const templates = BY_LANGUAGE[language];
  const template = code && Object.hasOwn(templates, code) ? templates[code] : undefined;
  if (!template) return summary ?? failure?.message ?? '';
  if (summary !== undefined && /\{(?:line|problem)\}/.test(template)) {
    if (code === 'lost_exited_at_line') return songErrorText({ ...failure, code: 'lost_exited' }, language, summary);
    if (code === 'lost_at_line') return templates.lost;
    if (code === 'engine_fatal') return templates.engine_failed;
    if (code === 'not_audio') return serviceErrorStrings[language].generationNotAudio;
    if (code === 'score_unsingable' || code === 'score_unsingable_adapters') return serviceErrorStrings[language].generationUnsingable;
    return summary;
  }
  const params = failure?.params ?? {};
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    const value = params[key];
    if (key === 'meaning' && value !== undefined && value !== null) return EXIT_MEANINGS[language][String(value)] ?? '';
    // a strength is written with one decimal, as the form shows it: 3,0 and not 3
    if (key === 'strength' && typeof value === 'number') return value.toLocaleString(language, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    if (typeof value === 'number' && !Number.isInteger(value)) return value.toLocaleString(language);
    return value === undefined || value === null ? match : String(value);
  });
}
