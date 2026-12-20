import type { Language } from './translations';

export const stemMaster: Record<Language, {
  save: string;
  description: string;
  empty: string;
  silent: string;
  saving: string;
  saved: string;
  failed: string;
}> = {
  en: {
    save: 'Save mix as a new track',
    description: 'The new track includes the whole song, not just the loop, with the current levels and panning. The original and individual stem files stay unchanged.',
    empty: 'Separate the song into stems first.',
    silent: 'Make at least one stem audible to save the mix.',
    saving: 'Saving mix…',
    saved: 'Mix saved as a new track.',
    failed: 'Could not save the mix.',
  },
  ru: {
    save: 'Сохранить микс как новый трек',
    description: 'В новый трек войдёт вся песня, а не только зацикленный участок, с текущим балансом и панорамой. Оригинал и отдельные файлы стемов не изменятся.',
    empty: 'Сначала разделите песню на дорожки.',
    silent: 'Для сохранения должна звучать хотя бы одна дорожка.',
    saving: 'Сохраняем микс…',
    saved: 'Микс сохранён как новый трек.',
    failed: 'Не удалось сохранить микс.',
  },
  zh: {
    save: '将混音保存为新曲目',
    description: '新曲目将按当前音量平衡和声像保存整首歌，而非仅保存循环片段。原曲和各分轨文件保持不变。',
    empty: '请先将歌曲分轨。',
    silent: '请确保至少有一个分轨可听后再保存。',
    saving: '正在保存混音…',
    saved: '混音已保存为新曲目。',
    failed: '无法保存混音。',
  },
  ja: {
    save: 'ミックスを新しいトラックとして保存',
    description: 'ループ区間だけでなく、曲全体を現在の音量バランスとパンで新しいトラックに保存します。元の曲と各ステムのファイルは変更されません。',
    empty: '先に曲をステムに分離してください。',
    silent: '保存するには少なくとも1つのステムが聞こえるようにしてください。',
    saving: 'ミックスを保存中…',
    saved: 'ミックスを新しいトラックとして保存しました。',
    failed: 'ミックスを保存できませんでした。',
  },
  ko: {
    save: '믹스를 새 트랙으로 저장',
    description: '반복 구간만이 아니라 곡 전체를 현재 음량 밸런스와 패닝으로 새 트랙에 저장합니다. 원곡과 개별 스템 파일은 변경되지 않습니다.',
    empty: '먼저 곡을 스템으로 분리하세요.',
    silent: '저장하려면 스템이 하나 이상 들리도록 설정하세요.',
    saving: '믹스 저장 중…',
    saved: '믹스를 새 트랙으로 저장했습니다.',
    failed: '믹스를 저장하지 못했습니다.',
  },
  pt: {
    save: 'Guardar a mistura como nova faixa',
    description: 'A nova faixa inclui a música inteira, não apenas o ciclo, com os níveis e a panorâmica atuais. O original e os ficheiros das pistas individuais não mudam.',
    empty: 'Separe primeiro a música em pistas.',
    silent: 'Para guardar, pelo menos uma pista tem de ser audível.',
    saving: 'A guardar a mistura…',
    saved: 'Mistura guardada como nova faixa.',
    failed: 'Não foi possível guardar a mistura.',
  },
  hu: {
    save: 'Keverés mentése új számként',
    description: 'Az új szám a teljes dalt tartalmazza az aktuális hangerőkkel és panorámával, nem csak az ismételt részt. Az eredeti dal és az egyes sávok fájljai változatlanok maradnak.',
    empty: 'Először bontsd sávokra a dalt.',
    silent: 'A mentéshez legalább egy sávnak hallhatónak kell lennie.',
    saving: 'Keverés mentése…',
    saved: 'A keverés új számként mentve.',
    failed: 'Nem sikerült menteni a keverést.',
  },
  de: {
    save: 'Mix als neuen Track speichern',
    description: 'Der neue Track enthält den ganzen Song mit den aktuellen Pegeln und Panoramaeinstellungen, nicht nur die Schleife. Das Original und die einzelnen Stem-Dateien bleiben unverändert.',
    empty: 'Zuerst den Song in Stems aufteilen.',
    silent: 'Zum Speichern muss mindestens ein Stem hörbar sein.',
    saving: 'Mix wird gespeichert…',
    saved: 'Mix als neuer Track gespeichert.',
    failed: 'Mix konnte nicht gespeichert werden.',
  },
  sl: {
    save: 'Shrani miks kot novo skladbo',
    description: 'Nova skladba vsebuje celotno pesem s trenutnim razmerjem glasnosti in panoramo, ne le zanke. Izvirnik in datoteke posameznih stez ostanejo nespremenjeni.',
    empty: 'Najprej razdeli skladbo na steze.',
    silent: 'Za shranjevanje mora biti slišna vsaj ena steza.',
    saving: 'Shranjevanje miksa…',
    saved: 'Miks je shranjen kot nova skladba.',
    failed: 'Miksa ni bilo mogoče shraniti.',
  },
};
