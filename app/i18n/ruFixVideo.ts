import type { Language } from './translations';

const en = {
  shareEmail: 'Email',
  shareEmailTooltip: 'Share via email',
  shareEmailSubject: 'Check out this AI-generated song',
  shareEmailBody: (title: string, creator: string, genreLine: string, url: string) =>
    `Hey!\n\nI created this song with AI and thought you might like it:\n\n“${title}” by ${creator}${genreLine}\n\nListen here: ${url}\n\nMade with Ultimate Music Studio.`,
  shareOriginal: 'Original',
  shareUnknownArtist: 'Unknown Artist',
  shareText_default: (title: string, style: string) =>
    `“${title}”${style ? ` (${style})` : ''} — Made with Ultimate Music Studio`,
  shareText_x: (title: string, styleTag: string) =>
    `Just created “${title}” with Ultimate Music Studio! ${styleTag}#AIMusic #YuE2`,
  shareText_reddit: (title: string, style: string) =>
    `[AI Music] ${title} — ${style} | Created with Ultimate Music Studio`,
  shareText_whatsapp: (title: string, creator: string, genreLine: string) =>
    `Listen to this AI-generated song!\n\n“${title}” by ${creator}${genreLine}\n\nMade with Ultimate Music Studio.`,
  shareText_telegram: (title: string, creator: string, genreLine: string) =>
    `“${title}” by ${creator}${genreLine}\n\nMade with Ultimate Music Studio`,
  shareText_linkedin: (title: string) =>
    `Check out this AI-generated music: “${title}” — Created with Ultimate Music Studio. #AIMusic #MusicTech #OpenSource`,
};

type RuFixVideoStrings = typeof en;

const ru: RuFixVideoStrings = {
  shareEmail: 'Почта',
  shareEmailTooltip: 'Отправить по электронной почте',
  shareEmailSubject: 'Послушай песню, созданную с помощью ИИ',
  shareEmailBody: (title, creator, genreLine, url) =>
    `Привет!\n\nЯ создал песню с помощью ИИ. Думаю, она тебе понравится:\n\n«${title}» — ${creator}${genreLine}\n\nСлушать: ${url}\n\nСоздано в Ultimate Music Studio.`,
  shareOriginal: 'Оригинал',
  shareUnknownArtist: 'Неизвестный исполнитель',
  shareText_default: (title, style) =>
    `«${title}»${style ? ` (${style})` : ''} — создано в Ultimate Music Studio`,
  shareText_x: (title, styleTag) =>
    `Только что создал «${title}» в Ultimate Music Studio! ${styleTag}#AIMusic #YuE2`,
  shareText_reddit: (title, style) =>
    `[Музыка с помощью ИИ] ${title} — ${style} | Создано в Ultimate Music Studio`,
  shareText_whatsapp: (title, creator, genreLine) =>
    `Послушай песню, созданную с помощью ИИ!\n\n«${title}» — ${creator}${genreLine}\n\nСоздано в Ultimate Music Studio.`,
  shareText_telegram: (title, creator, genreLine) =>
    `«${title}» — ${creator}${genreLine}\n\nСоздано в Ultimate Music Studio`,
  shareText_linkedin: title =>
    `Послушайте музыку, созданную с помощью ИИ: «${title}» — создано в Ultimate Music Studio. #AIMusic #MusicTech #OpenSource`,
};

const zh: RuFixVideoStrings = {
  shareEmail: '邮件',
  shareEmailTooltip: '通过电子邮件分享',
  shareEmailSubject: '来听听这首用人工智能创作的歌',
  shareEmailBody: (title, creator, genreLine, url) =>
    `你好！\n\n我用人工智能创作了这首歌，觉得你会喜欢：\n\n《${title}》— ${creator}${genreLine}\n\n点击收听：${url}\n\n使用 Ultimate Music Studio 制作。`,
  shareOriginal: '原创',
  shareUnknownArtist: '未知艺人',
  shareText_default: (title, style) =>
    `《${title}》${style ? `（${style}）` : ''} — 使用 Ultimate Music Studio 制作`,
  shareText_x: (title, styleTag) =>
    `刚用 Ultimate Music Studio 创作了《${title}》！ ${styleTag}#AIMusic #YuE2`,
  shareText_reddit: (title, style) =>
    `【人工智能音乐】${title} — ${style} | 使用 Ultimate Music Studio 制作`,
  shareText_whatsapp: (title, creator, genreLine) =>
    `来听听这首用人工智能创作的歌！\n\n《${title}》— ${creator}${genreLine}\n\n使用 Ultimate Music Studio 制作。`,
  shareText_telegram: (title, creator, genreLine) =>
    `《${title}》— ${creator}${genreLine}\n\n使用 Ultimate Music Studio 制作`,
  shareText_linkedin: title =>
    `来听听这首用人工智能创作的音乐：《${title}》，使用 Ultimate Music Studio 制作。 #AIMusic #MusicTech #OpenSource`,
};

const ja: RuFixVideoStrings = {
  shareEmail: 'メール',
  shareEmailTooltip: 'メールで共有',
  shareEmailSubject: 'AIで作った曲を聴いてみてください',
  shareEmailBody: (title, creator, genreLine, url) =>
    `こんにちは！\n\nAIで曲を作りました。よかったら聴いてみてください。\n\n「${title}」 — ${creator}${genreLine}\n\n試聴はこちら：${url}\n\nUltimate Music Studioで制作。`,
  shareOriginal: 'オリジナル',
  shareUnknownArtist: 'アーティスト不明',
  shareText_default: (title, style) =>
    `「${title}」${style ? `（${style}）` : ''} — Ultimate Music Studioで制作`,
  shareText_x: (title, styleTag) =>
    `Ultimate Music Studioで「${title}」を作りました！ ${styleTag}#AIMusic #YuE2`,
  shareText_reddit: (title, style) =>
    `【AI音楽】${title} — ${style} | Ultimate Music Studioで制作`,
  shareText_whatsapp: (title, creator, genreLine) =>
    `AIで作ったこの曲を聴いてみてください！\n\n「${title}」 — ${creator}${genreLine}\n\nUltimate Music Studioで制作。`,
  shareText_telegram: (title, creator, genreLine) =>
    `「${title}」 — ${creator}${genreLine}\n\nUltimate Music Studioで制作`,
  shareText_linkedin: title =>
    `AIで作った「${title}」を聴いてみてください。Ultimate Music Studioで制作しました。 #AIMusic #MusicTech #OpenSource`,
};

const ko: RuFixVideoStrings = {
  shareEmail: '이메일',
  shareEmailTooltip: '이메일로 공유',
  shareEmailSubject: 'AI로 만든 이 곡을 들어 보세요',
  shareEmailBody: (title, creator, genreLine, url) =>
    `안녕하세요!\n\nAI로 만든 곡인데 마음에 드실 것 같아요.\n\n“${title}” — ${creator}${genreLine}\n\n여기서 들어 보세요: ${url}\n\nUltimate Music Studio로 제작했습니다.`,
  shareOriginal: '창작곡',
  shareUnknownArtist: '알 수 없는 아티스트',
  shareText_default: (title, style) =>
    `“${title}”${style ? ` (${style})` : ''} — Ultimate Music Studio로 제작`,
  shareText_x: (title, styleTag) =>
    `Ultimate Music Studio에서 방금 “${title}” 곡을 만들었어요! ${styleTag}#AIMusic #YuE2`,
  shareText_reddit: (title, style) =>
    `[AI 음악] ${title} — ${style} | Ultimate Music Studio로 제작`,
  shareText_whatsapp: (title, creator, genreLine) =>
    `AI로 만든 이 곡을 들어 보세요!\n\n“${title}” — ${creator}${genreLine}\n\nUltimate Music Studio로 제작했습니다.`,
  shareText_telegram: (title, creator, genreLine) =>
    `“${title}” — ${creator}${genreLine}\n\nUltimate Music Studio로 제작`,
  shareText_linkedin: title =>
    `AI로 만든 음악 “${title}”을 들어 보세요. Ultimate Music Studio로 제작했습니다. #AIMusic #MusicTech #OpenSource`,
};

const pt: RuFixVideoStrings = {
  shareEmail: 'E-mail',
  shareEmailTooltip: 'Partilhar por e-mail',
  shareEmailSubject: 'Ouve esta música feita com IA',
  shareEmailBody: (title, creator, genreLine, url) =>
    `Olá!\n\nCriei esta música com IA e acho que vais gostar:\n\n«${title}» de ${creator}${genreLine}\n\nOuve aqui: ${url}\n\nCriada com o Ultimate Music Studio.`,
  shareOriginal: 'Original',
  shareUnknownArtist: 'Artista desconhecido',
  shareText_default: (title, style) =>
    `«${title}»${style ? ` (${style})` : ''} — Criada com o Ultimate Music Studio`,
  shareText_x: (title, styleTag) =>
    `Acabei de criar «${title}» com o Ultimate Music Studio! ${styleTag}#AIMusic #YuE2`,
  shareText_reddit: (title, style) =>
    `[Música com IA] ${title} — ${style} | Criada com o Ultimate Music Studio`,
  shareText_whatsapp: (title, creator, genreLine) =>
    `Ouve esta música feita com IA!\n\n«${title}» de ${creator}${genreLine}\n\nCriada com o Ultimate Music Studio.`,
  shareText_telegram: (title, creator, genreLine) =>
    `«${title}» de ${creator}${genreLine}\n\nCriada com o Ultimate Music Studio`,
  shareText_linkedin: title =>
    `Ouve esta música feita com IA: «${title}» — Criada com o Ultimate Music Studio. #AIMusic #MusicTech #OpenSource`,
};

const hu: RuFixVideoStrings = {
  shareEmail: 'E-mail',
  shareEmailTooltip: 'Megosztás e-mailben',
  shareEmailSubject: 'Hallgasd meg ezt a mesterséges intelligenciával készült dalt',
  shareEmailBody: (title, creator, genreLine, url) =>
    `Szia!\n\nEzt a dalt mesterséges intelligenciával készítettem. Szerintem tetszene neked:\n\n„${title}” — ${creator}${genreLine}\n\nMeghallgatás: ${url}\n\nA YuE2 Studióban készült.`,
  shareOriginal: 'Eredeti',
  shareUnknownArtist: 'Ismeretlen előadó',
  shareText_default: (title, style) =>
    `„${title}”${style ? ` (${style})` : ''} — A YuE2 Studióban készült`,
  shareText_x: (title, styleTag) =>
    `Most készítettem a YuE2 Studióban: „${title}”! ${styleTag}#AIMusic #YuE2`,
  shareText_reddit: (title, style) =>
    `[MI-zene] ${title} — ${style} | A YuE2 Studióban készült`,
  shareText_whatsapp: (title, creator, genreLine) =>
    `Hallgasd meg ezt a mesterséges intelligenciával készült dalt!\n\n„${title}” — ${creator}${genreLine}\n\nA YuE2 Studióban készült.`,
  shareText_telegram: (title, creator, genreLine) =>
    `„${title}” — ${creator}${genreLine}\n\nA YuE2 Studióban készült`,
  shareText_linkedin: title =>
    `Hallgasd meg ezt a mesterséges intelligenciával készült dalt: „${title}” — A YuE2 Studióban készült. #AIMusic #MusicTech #OpenSource`,
};

const de: typeof en = {
  shareEmail: 'E-Mail',
  shareEmailTooltip: 'Per E-Mail teilen',
  shareEmailSubject: 'Hör dir diesen KI-Song an',
  shareEmailBody: (title, creator, genreLine, url) =>
    `Hey!\n\nIch habe diesen Song mit KI erstellt und dachte, er gefällt dir:\n\n„${title}“ von ${creator}${genreLine}\n\nHier anhören: ${url}\n\nGemacht mit Ultimate Music Studio.`,
  shareOriginal: 'Original',
  shareUnknownArtist: 'Unbekannter Künstler',
  shareText_default: (title, style) =>
    `„${title}“${style ? ` (${style})` : ''} – Gemacht mit Ultimate Music Studio`,
  shareText_x: (title, styleTag) =>
    `Gerade mit Ultimate Music Studio erstellt: „${title}“! ${styleTag}#AIMusic #YuE2`,
  shareText_reddit: (title, style) =>
    `[KI-Musik] ${title} – ${style} | Erstellt mit Ultimate Music Studio`,
  shareText_whatsapp: (title, creator, genreLine) =>
    `Hör dir diesen KI-Song an!\n\n„${title}“ von ${creator}${genreLine}\n\nGemacht mit Ultimate Music Studio.`,
  shareText_telegram: (title, creator, genreLine) =>
    `„${title}“ von ${creator}${genreLine}\n\nGemacht mit Ultimate Music Studio`,
  shareText_linkedin: title =>
    `Hör dir diese KI-Musik an: „${title}“ – Erstellt mit Ultimate Music Studio. #AIMusic #MusicTech #OpenSource`,
};

const sl: typeof en = {
  shareEmail: 'E-pošta',
  shareEmailTooltip: 'Deli po e-pošti',
  shareEmailSubject: 'Poslušajte to pesem, narejeno z UI',
  shareEmailBody: (title, creator, genreLine, url) =>
    `Pozdravljeni!\n\nTo pesem sem ustvaril z UI in mislim, da vam bo všeč:\n\n„${title}“, avtor ${creator}${genreLine}\n\nPoslušajte tukaj: ${url}\n\nNarejeno z Ultimate Music Studio.`,
  shareOriginal: 'Izvirnik',
  shareUnknownArtist: 'Neznan izvajalec',
  shareText_default: (title, style) =>
    `„${title}“${style ? ` (${style})` : ''} – narejeno z Ultimate Music Studio`,
  shareText_x: (title, styleTag) =>
    `Pravkar ustvarjeno z Ultimate Music Studio: „${title}“! ${styleTag}#AIMusic #YuE2`,
  shareText_reddit: (title, style) =>
    `[Glasba UI] ${title} – ${style} | Ustvarjeno z Ultimate Music Studio`,
  shareText_whatsapp: (title, creator, genreLine) =>
    `Poslušajte to pesem, narejeno z UI!\n\n„${title}“, avtor ${creator}${genreLine}\n\nNarejeno z Ultimate Music Studio.`,
  shareText_telegram: (title, creator, genreLine) =>
    `„${title}“, avtor ${creator}${genreLine}\n\nNarejeno z Ultimate Music Studio`,
  shareText_linkedin: title =>
    `Poslušajte to glasbo UI: „${title}“ – ustvarjeno z Ultimate Music Studio. #AIMusic #MusicTech #OpenSource`,
};

export const ruFixVideoStrings: Record<Language | 'sl', RuFixVideoStrings> = { en, ru, zh, ja, ko, pt, hu, de, sl };
