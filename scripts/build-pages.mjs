// Renders the project page into docs/index.html (English) and docs/<lang>.html, and
// docs/sitemap.xml. Every page is plain HTML in its own language, with the app and its
// questions described for search engines and AI answers (schema.org JSON-LD), so readers
// without JavaScript, crawlers and assistants all see the same page.
import { existsSync, openSync, readFileSync, readSync, closeSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HU_SITE, ORDER, SAMPLES, SETS, STRINGS } from '../docs/site/strings.mjs';
import { STUDIO } from '../docs/site/studio.mjs';
import { GALLERY as GALLERY_BY_LANGUAGE, GALLERY_NAMES } from '../docs/site/gallery.mjs';
import { MATRIX_TEXT, NATIVE_RADEON_NOTE, NATIVE_YUE2, RADEON_TEXT, RVC, WSL_TEXT } from '../docs/site/music-benchmarks.mjs';
// the studio's version, from the one place it is written
const VERSION = JSON.parse(readFileSync(new URL('../desktop/src-tauri/tauri.conf.json', import.meta.url), 'utf8')).version;

const docs = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs');
const css = readFileSync(join(docs, 'site', 'page.css'), 'utf8');
const musicBenchmarks = JSON.parse(readFileSync(join(docs, 'music-gpu-benchmarks.json'), 'utf8'));
const { name: NAME, repo: REPO, site: SITE } = STUDIO;
const GALLERY = { ...GALLERY_BY_LANGUAGE, hu: HU_SITE.gallery };
// The donation page is the same on every studio site; this site only frames it.
const DONATE = Object.fromEntries(['donate.css', 'donate-lang.html', 'donate-body.html']
  .map((name) => [name, readFileSync(join(docs, 'site', name), 'utf8').trimEnd()]));

// The studio family as tabs over the page: the same language on each site, English where a site lacks it.
const FAMILY_LANGUAGES = ['en', 'ru', 'zh', 'ja', 'ko'];
const FAMILY = [
  ['yue2', 'YuE2 Studio', 'https://timoncool.github.io/YuE2-Studio/', ORDER],
  ['minimax', 'MiniMax Music3 Studio', 'https://timoncool.github.io/MiniMax-Music3-Studio/', FAMILY_LANGUAGES],
  ['ace', 'ACE-Step Studio', 'https://timoncool.github.io/ACE-Step-Studio/', FAMILY_LANGUAGES],
];

// The questions every studio answers the same way; the answers come from the studio's own strings.
const WORDS = {
  hu: {
    starCta: 'Csillag adása a GitHubon', download: 'Letöltés', moreSamples: 'További példák',
    allMeasurements: 'Minden mérés: motorok, futtatókörnyezetek, memória, Linux és Radeon',
    faqTitle: 'Gyakori kérdések', qGpu: 'Milyen videokártyára van szükségem?', qFree: 'Ingyenes?',
    aFree: 'Igen. A stúdió ingyenes és nyílt forráskódú, a modellek ingyen letölthetők a stúdióból.',
    qOffline: 'Működik internet nélkül? Elküldi valahová a zenémet?', qLicense: 'Felhasználhatom az elkészült dalokat?',
    qLora: 'Betaníthatom a saját stílusomra?', qAgent: 'Használhatja MI-ügynök?',
    qInside: 'Mit tartalmaz a letöltés?', qBuilt: 'Hogyan épül fel a stúdió?', updated: 'Frissítve',
    stars: 'GitHub-csillagok', reviewsTitle: 'Közösségi bemutatók', reviewsSub: 'A közösség videós ismertetői és útmutatói.',
    reviewsCta: 'Ismertetőt vagy útmutatót készítettél? Tedd a projekt linkjét a leírásba. A legjobbakat itt bemutatjuk. A videódat itt küldheted el:',
    reviewsMore: 'Továbbiak',
  },
  en: { starCta: 'Star on GitHub', download: 'Download', moreSamples: 'More examples', allMeasurements: 'Every measurement: engines, backends, memory, Linux and Radeon', faqTitle: 'Questions', qGpu: 'What graphics card do I need?', qFree: 'Is it free?', aFree: 'Yes. The studio is free and open source, and the models download for free from inside it.', qOffline: 'Does it work offline? Is my music sent anywhere?', qLicense: 'Can I use the songs I make?', qLora: 'Can I train it on my own style?', qAgent: 'Can an AI agent use it?', qInside: 'What is inside the download?', qBuilt: 'How is it built?', updated: 'Updated', stars: 'GitHub stars', reviewsTitle: 'Community reviews', reviewsSub: 'Video reviews and tutorials made by the community.', reviewsCta: 'Made a review or tutorial? Put a link to the project in the description — we feature the best here. Send yours through', reviewsMore: 'More' },
  ru: { starCta: 'Поставить звезду', download: 'Скачать', moreSamples: 'Ещё примеры', allMeasurements: 'Все замеры: движки, бэкенды, память, Linux и Radeon', faqTitle: 'Вопросы', qGpu: 'Какая нужна видеокарта?', qFree: 'Это бесплатно?', aFree: 'Да. Студия бесплатная и с открытым кодом, модели скачиваются бесплатно прямо из неё.', qOffline: 'Работает ли без интернета? Уходит ли куда-то моя музыка?', qLicense: 'Можно ли использовать сделанные песни?', qLora: 'Можно ли обучить её своему стилю?', qAgent: 'Может ли ею управлять ИИ-агент?', qInside: 'Что внутри установщика?', qBuilt: 'Как она устроена?', updated: 'Обновлено', stars: 'Звёзды на GitHub', reviewsTitle: 'Обзоры от сообщества', reviewsSub: 'Видеообзоры и туториалы, снятые сообществом.', reviewsCta: 'Сняли обзор или туториал? Добавьте ссылку на проект в описание — лучшие попадут сюда. Пришлите свой через', reviewsMore: 'Ещё' },
  zh: { starCta: '在 GitHub 上加星', download: '下载', moreSamples: '更多示例', allMeasurements: '全部实测：引擎、后端、显存、Linux 与 Radeon', faqTitle: '常见问题', qGpu: '需要什么显卡？', qFree: '免费吗？', aFree: '是的。工作室免费且开源，模型也可以在其中免费下载。', qOffline: '没有网络能用吗？我的音乐会被上传吗？', qLicense: '生成的歌曲可以使用吗？', qLora: '能用我自己的风格训练吗？', qAgent: 'AI 智能体能操作它吗？', qInside: '安装包里有什么？', qBuilt: '它是如何构建的？', updated: '更新于', stars: 'GitHub 星标', reviewsTitle: '社区评测', reviewsSub: '来自社区的视频评测和教程。', reviewsCta: '做了评测或教程？在简介中加上项目链接——优秀的作品会出现在这里。欢迎投稿：', reviewsMore: '更多' },
  ja: { starCta: 'GitHub でスター', download: 'ダウンロード', moreSamples: 'その他のサンプル', allMeasurements: 'すべての計測：エンジン、バックエンド、メモリ、Linux と Radeon', faqTitle: 'よくある質問', qGpu: 'どんなグラフィックカードが必要ですか？', qFree: '無料ですか？', aFree: 'はい。スタジオは無料のオープンソースで、モデルもスタジオ内から無料でダウンロードできます。', qOffline: 'オフラインで使えますか？ 音楽はどこかに送られますか？', qLicense: '作った曲は使えますか？', qLora: '自分のスタイルで学習させられますか？', qAgent: 'AI エージェントから操作できますか？', qInside: 'ダウンロードの中身は？', qBuilt: 'どのように作られていますか？', updated: '更新日', stars: 'GitHub スター', reviewsTitle: 'コミュニティのレビュー', reviewsSub: 'コミュニティによる動画レビューとチュートリアル。', reviewsCta: 'レビューやチュートリアルを作りましたか？説明欄にプロジェクトのリンクを追加してください。良い作品はここで紹介します。投稿は次から：', reviewsMore: 'もっと見る' },
  ko: { starCta: 'GitHub에서 스타 주기', download: '다운로드', moreSamples: '더 많은 예시', allMeasurements: '모든 측정: 엔진, 백엔드, 메모리, Linux와 Radeon', faqTitle: '자주 묻는 질문', qGpu: '어떤 그래픽 카드가 필요한가요?', qFree: '무료인가요?', aFree: '네. 스튜디오는 무료 오픈 소스이며, 모델도 스튜디오 안에서 무료로 내려받습니다.', qOffline: '인터넷 없이 되나요? 내 음악이 어딘가로 전송되나요?', qLicense: '만든 곡을 사용할 수 있나요?', qLora: '내 스타일로 학습시킬 수 있나요?', qAgent: 'AI 에이전트가 사용할 수 있나요?', qInside: '다운로드에는 무엇이 들어 있나요?', qBuilt: '어떻게 만들어졌나요?', updated: '업데이트', stars: 'GitHub 스타', reviewsTitle: '커뮤니티 리뷰', reviewsSub: '커뮤니티가 만든 영상 리뷰와 튜토리얼.', reviewsCta: '리뷰나 튜토리얼을 만드셨나요? 설명란에 프로젝트 링크를 넣어 주세요. 좋은 작품은 여기에 소개됩니다. 제보는 다음에서:', reviewsMore: '더 보기' },
  pt: { starCta: 'Dar uma estrela no GitHub', download: 'Descarregar', moreSamples: 'Mais exemplos', allMeasurements: 'Todas as medições: motores, backends, memória, Linux e Radeon', faqTitle: 'Perguntas', qGpu: 'De que placa gráfica preciso?', qFree: 'É gratuito?', aFree: 'Sim. O estúdio é gratuito e de código aberto, e os modelos descarregam-se gratuitamente de dentro dele.', qOffline: 'Funciona offline? A minha música é enviada para algum lado?', qLicense: 'Posso usar as músicas que faço?', qLora: 'Posso treiná-lo no meu próprio estilo?', qAgent: 'Um agente de IA pode usá-lo?', qInside: 'O que vem na transferência?', qBuilt: 'Como é feito?', updated: 'Atualizado', stars: 'Estrelas no GitHub', reviewsTitle: 'Análises da comunidade', reviewsSub: 'Análises em vídeo e tutoriais feitos pela comunidade.', reviewsCta: 'Fez uma análise ou um tutorial? Ponha uma ligação para o projeto na descrição — as melhores aparecem aqui. Envie a sua através de', reviewsMore: 'Mais' },
};

const escape = (text) => String(text)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const file = (lang) => (lang === 'en' ? 'index.html' : `${lang}.html`);
const pageUrl = (lang) => `${SITE}${lang === 'en' ? '' : file(lang)}`;
const shot = (lang, name) => `screenshots/${lang}-${name}.webp`;
/** A screenshot's width and height, from its PNG header. */
function pictureSize(lang, name) {
  const handle = openSync(join(docs, 'screenshots', `${lang}-${name}.png`), 'r');
  const head = Buffer.alloc(24);
  readSync(handle, head, 0, 24, 0);
  closeSync(handle);
  return [head.readUInt32BE(16), head.readUInt32BE(20)];
}
/** Prefer the local capture and mark an English fallback in the page language. */
function galleryGroup(lang, id, title, pictures) {
  const cards = pictures.flatMap(([name, caption]) => {
    const paths = (locale) => [shot(locale, name), `screenshots/${locale}-${name}.png`];
    const candidates = lang === 'en' ? paths(lang) : [...paths(lang), ...paths('en')];
    const src = candidates.find((path) => existsSync(join(docs, path)));
    if (!src) return [];
    const language = lang !== 'en' && src.startsWith('screenshots/en-') ? GALLERY[lang].english : '';
    const locale = language ? 'en' : lang;
    const dimensions = existsSync(join(docs, paths(locale)[1])) ? pictureSize(locale, name) : null;
    const size = dimensions ? ` width="${dimensions[0]}" height="${dimensions[1]}"` : '';
    const alt = language ? `${caption} (${language})` : caption;
    return `      <figure><img src="${src}" alt="${escape(alt)}" loading="lazy"${size} /><figcaption>${escape(caption)}${language ? `<small class="gallery-language">${escape(language)}</small>` : ''}</figcaption></figure>`;
  });
  if (!cards.length) return '';
  return `    <div class="gallery-group" role="group" aria-labelledby="${id}">
      <h3 id="${id}">${escape(title)}</h3>
      <div class="gallery">
${cards.join('\n')}
      </div>
    </div>`;
}

const starsBadge = (alt) => `<img class="stars" src="https://img.shields.io/github/stars/${REPO.replace('https://github.com/', '')}?style=flat&amp;label=%E2%98%85&amp;color=3f3f46" alt="${alt}" height="20" />`;

/** The first sentence of a text: the one line a tile or the hero has room for. */
function firstSentence(text) {
  const cjk = text.match(/^(.+?[。！？])/);
  const latin = text.match(/^(.+?[.!?])(\s|$)/);
  const cut = [cjk?.[1], latin?.[1]].filter(Boolean).sort((a, b) => a.length - b.length)[0];
  return cut ?? text;
}

function musicGpuMatrix(lang) {
  const { title, note, columns, detail } = lang === 'hu' ? HU_SITE.matrix : MATRIX_TEXT[lang];
  const gib = 2 ** 30;
  const number = (value, places) => {
    const printed = value.toFixed(places);
    return lang === 'ru' || lang === 'pt' || lang === 'hu' ? printed.replace('.', ',') : printed;
  };
  const residency = [
    ...Object.values(musicBenchmarks.published_residency),
    ...Object.values(musicBenchmarks.candidate_residency ?? {}),
  ];
  const residentCell = (entry) => entry
    ? `${number(entry.dedicated_gpu_bytes / gib, 2)} / ${number(entry.rss_bytes / gib, 2)}`
    : '—';
  const renderRow = (cells) => `      <tr>${cells.map((cell) => `<td>${escape(cell)}</td>`).join('')}</tr>`;
  const rows = musicBenchmarks.rows.map((row) => {
    const resident = residency.find((entry) => entry.timing_summary_id === row.summary_id);
    const label = resident?.label ?? [row.family, `${row.engine} ${row.revision}`, row.weight_profile, row.workload].join(' · ');
    const peak = number(row.cold_vram_peak_bytes / gib, 2);
    const delta = row.cold_vram_increase_bytes / gib;
    const cells = [
      label, row.backend, number(row.runs[0].audio_seconds, 3),
      number(row.cold_seconds, 3), number(row.warm_median_seconds, 3),
      `${number(row.warm_audio_seconds_per_second, 2)}×`,
      `${peak} / ${delta >= 0 ? '+' : ''}${number(delta, 2)}`,
      number(row.warm_pre_request_vram_bytes / gib, 2),
      number(row.cold_rss_peak_bytes / gib, 2),
      residentCell(resident),
    ];
    return renderRow(cells);
  });
  for (const entry of residency.filter((item) => !item.timing_summary_id)) {
    rows.push(renderRow([entry.label, entry.backend, number(entry.audio_seconds, 3),
      '—', '—', '—', '—', '—', '—', residentCell(entry)]));
  }
  const wslColumns = [0, 1, 2, 3, 4, 6, 8].map((index) => columns[index]);
  const [wslTitle, wslNote] = lang === 'hu' ? HU_SITE.wsl : WSL_TEXT[lang];
  const wslRows = musicBenchmarks.wsl2_linux.rows.map((row) => renderRow([
    row.label, row.backend, number(row.runs[0].audio_seconds, 3),
    number(row.runs[0].wall_seconds, 3), number(row.warm_median_seconds, 3),
    `${number(row.runs[0].vram_peak_bytes / gib, 2)} / +${number(row.cold_vram_increase_bytes / gib, 2)}`,
    number(row.runs[0].rss_peak_bytes / gib, 2),
  ]));
  const [radeonTitle, radeonNote, radeonColumns] = lang === 'hu' ? HU_SITE.radeon : RADEON_TEXT[lang];
  const radeon = musicBenchmarks.radeon_pair;
  const radeonRows = radeon.results.map((row) => renderRow([
    row.backend, number(row.cold_seconds, 3), number(row.warm_median_seconds, 3),
    number(row.wddm_peak_sampled_bytes.dedicated / gib, 2),
    number(row.wddm_peak_sampled_bytes.shared / gib, 2),
  ]));
  const nativeRows = musicBenchmarks.native_radeon_pair.results.map((row) => renderRow([
    `${row.backend} ${row.revision.slice(0, 8)}`, number(row.process_start_to_first_wav_s, 3),
    number(row.warm_median_s, 3), number(row.wddm.dedicated_bytes / gib, 2), number(row.wddm.shared_bytes / gib, 2),
  ]));
  return `<!-- music-gpu-matrix:start -->
    <h3 id="music-gpu-matrix-title">${escape(title)}</h3>
    <p class="note">${escape(note)}</p>
    <div class="scroll benchmark-scroll" role="region" aria-labelledby="music-gpu-matrix-title" tabindex="0"><table>
      <thead><tr>${columns.map((column) => `<th scope="col">${escape(column)}</th>`).join('')}</tr></thead>
      <tbody>
${rows.join('\n')}
      </tbody>
    </table></div>
    <p><a href="music-gpu-benchmarks.json">${escape(detail)}</a></p>
<!-- music-gpu-matrix:end -->
<!-- music-gpu-wsl:start -->
    <h3 id="music-gpu-wsl-title">${escape(wslTitle)}</h3>
    <p class="note">${escape(wslNote)}</p>
    <div class="scroll benchmark-scroll" role="region" aria-labelledby="music-gpu-wsl-title" tabindex="0"><table>
      <thead><tr>${wslColumns.map((column) => `<th scope="col">${escape(column)}</th>`).join('')}</tr></thead>
      <tbody>
${wslRows.join('\n')}
      </tbody>
    </table></div>
<!-- music-gpu-wsl:end -->
<!-- radeon-gpu-pair:start -->
    <h3 id="radeon-gpu-pair-title">${escape(radeonTitle)}</h3>
    <p class="note">${escape(radeonNote)} <code>audio.cpp ${escape(radeon.source_sha.slice(0, 8))}</code></p>
    <div class="scroll benchmark-scroll" role="group" aria-labelledby="radeon-gpu-pair-title" tabindex="0"><table>
      <thead><tr>${radeonColumns.map((column) => `<th scope="col">${escape(column)}</th>`).join('')}</tr></thead>
      <tbody>
${radeonRows.join('\n')}
      </tbody>
    </table></div>
<!-- radeon-gpu-pair:end -->
<!-- native-radeon-pair:start -->
    <h3 id="native-radeon-pair-title">YuE2-3B Q8_0 · Radeon gfx1036</h3>
    <p class="note">${escape(lang === 'hu' ? HU_SITE.nativeRadeonNote : NATIVE_RADEON_NOTE[lang])}</p>
    <div class="scroll benchmark-scroll" role="group" aria-labelledby="native-radeon-pair-title" tabindex="0"><table>
      <thead><tr>${radeonColumns.map((column) => `<th scope="col">${escape(column)}</th>`).join('')}</tr></thead>
      <tbody>
${nativeRows.join('\n')}
      </tbody>
    </table></div>
<!-- native-radeon-pair:end -->`;
}

function page(lang) {
  const s = STRINGS[lang];
  const w = WORDS[lang];
  const assetLanguage = lang === 'hu' ? 'en' : lang;
  for (const key of Object.keys(STRINGS.en)) {
    if (!(key in s)) throw new Error(`[ERROR] ${lang} is missing "${key}"`);
  }
  const shotAlt = (name) => {
    const found = s.shots.find(([id]) => id === name);
    if (!found) throw new Error(`[ERROR] no screenshot ${name} in ${lang}`);
    return assetLanguage === lang ? found[1] : `${found[1]} (${GALLERY[lang].english})`;
  };

  const alternates = [
    ...ORDER.map((code) => `<link rel="alternate" hreflang="${code}" href="${pageUrl(code)}" />`),
    `<link rel="alternate" hreflang="x-default" href="${pageUrl('en')}" />`,
  ].join('\n');
  const family = FAMILY
    .map(([id, label, url, languages]) => `    <a href="${url}${lang === 'en' || !languages.includes(lang) ? '' : file(lang)}"${id === STUDIO.id ? ' aria-current="page"' : ''}>${label}</a>`)
    .join('\n');
  const nav = ORDER
    .map((code) => `      <a href="${file(code)}" hreflang="${code}"${code === lang ? ' aria-current="page"' : ''}>${escape(STRINGS[code].label)}</a>`)
    .join('\n');

  const download = `<a class="btn primary" href="${REPO}/releases/latest">${escape(s.ctaDownload)}<small data-release>v${VERSION}</small></a>`;

  const tiles = STUDIO.bento.map(({ feature, shot: name }) => {
    const [title, body] = s.features[feature];
    const [width, height] = pictureSize(assetLanguage, name);
    return `      <article class="tile">
        <h3>${escape(title)}</h3>
        <figure class="shot"><img src="${shot(assetLanguage, name)}" alt="${escape(shotAlt(name))}" loading="lazy" width="${width}" height="${height}" /></figure>
        <p>${escape(firstSentence(body))}</p>
      </article>`;
  }).join('\n');

  // the gallery holds the screenshots the hero and the tiles do not already show
  const shown = new Set(['01-create', ...STUDIO.bento.map(({ shot: name }) => name)]);
  const gallery = GALLERY[lang];
  const newShots = galleryGroup(lang, 'screenshots-new', gallery.newTitle,
    GALLERY_NAMES.map((name, index) => [name, gallery.captions[index]]));
  const earlierShots = galleryGroup(lang, 'screenshots-earlier', gallery.earlierTitle,
    s.shots.filter(([name]) => !shown.has(name)));
  const sampleCard = (sample) => `      <figure class="sample"><figcaption><b>${escape(sample.title)}</b><span>${escape(sample.note[lang])}</span></figcaption><audio controls preload="none" src="samples/${sample.file}"></audio></figure>`;
  const samples = SAMPLES.length ? `  <section id="listen">
    <h2>${escape(s.samplesTitle)}</h2>
    <p class="sub">${escape(s.samplesSub)}</p>
    <div class="samples">
${SAMPLES.slice(0, 6).map(sampleCard).join('\n')}
    </div>
${SAMPLES.length > 6 ? `    <details class="more"><summary>${escape(w.moreSamples)} (${SAMPLES.length - 6})</summary><div class="samples">
${SAMPLES.slice(6).map(sampleCard).join('\n')}
    </div></details>
` : ''}  </section>
` : '';

  // a step's text was written to follow its title after a dash; in a card it starts a sentence
  const capital = (text) => text.charAt(0).toLocaleUpperCase(lang) + text.slice(1);
  const steps = s.steps
    .map(([title, body], index) => `      <li><b><span class="num">${index + 1}</span>${escape(title.replace(/\s*[—-]\s*$/, ''))}</b><span>${escape(capital(body))}</span></li>`)
    .join('\n');

  const headings = {
    en: ['Engine benchmarks', '4.0.0 development builds', 'Model and engine', 'Audio', 'Time', 'Speed', 'Peak VRAM'],
    ru: ['Замеры движков', 'Тестовые сборки 4.0.0', 'Модель и движок', 'Аудио', 'Время', 'Скорость', 'Пик VRAM'],
    zh: ['引擎性能测试', '4.0.0 开发版本', '模型与引擎', '音频时长', '耗时', '速度', '峰值显存'],
    ja: ['エンジン別ベンチマーク', '4.0.0 開発ビルド', 'モデルとエンジン', '音声の長さ', '所要時間', '速度', '最大 VRAM'],
    ko: ['엔진 벤치마크', '4.0.0 개발 빌드', '모델 및 엔진', '오디오 길이', '소요 시간', '속도', '최대 VRAM'],
    pt: ['Desempenho dos motores', 'Versões de desenvolvimento 4.0.0', 'Modelo e motor', 'Áudio', 'Tempo', 'Velocidade', 'Pico de VRAM'],
    hu: ['Motormérések', '4.0.0 fejlesztői kiadások', 'Modell és motor', 'Hang', 'Idő', 'Sebesség', 'VRAM-csúcs'],
  }[lang];
  const baseline = [
    ['YuE2 · yue2.cpp · Q8_0 · Flash Attention', '60 s', '20.0 s', '3.0×', '5045 MiB'],
    ['YuE2 · yue2.cpp · Q8_0 · Flash Attention', '240 s', '54.4 s', '4.4×', '6500 MiB'],
    ['MiniMax Music3 · minimaxmusic.cpp · Q8_0 · 30 steps · CFG 1.5', '30 s', '33.0 s', '0.9×', '—'],
  ];
  const aceColumns = {
    en: ['Backend', 'Start to first WAV', 'Warm median (3 runs)', 'Warm speed', 'Peak VRAM (whole GPU)', 'Peak process-tree RAM'],
    ru: ['Бэкенд', 'От запуска до WAV', 'Медиана 3 прогретых запросов', 'Скорость после прогрева', 'Пик VRAM всей карты', 'Пик ОЗУ дерева процессов'],
    zh: ['后端', '启动至首个 WAV', '预热后中位数（3 次）', '预热后速度', '整卡峰值显存', '进程树峰值内存'],
    ja: ['バックエンド', '起動から最初の WAV まで', 'ウォーム時の中央値（3 回）', 'ウォーム時の速度', 'GPU 全体の最大 VRAM', 'プロセスツリーの最大 RAM'],
    ko: ['백엔드', '시작부터 첫 WAV까지', '예열 후 중앙값 (3회)', '예열 후 속도', 'GPU 전체 최대 VRAM', '프로세스 트리 최대 RAM'],
    pt: ['Backend', 'Do início ao primeiro WAV', 'Mediana após aquecimento (3 execuções)', 'Velocidade após aquecimento', 'Pico de VRAM da placa', 'Pico de RAM da árvore de processos'],
    hu: ['Futtatókörnyezet', 'Indítástól az első WAV-ig', 'Bemelegített medián (3 futás)', 'Bemelegített sebesség', 'VRAM-csúcs (teljes GPU)', 'A folyamatfa RAM-csúcsa'],
  }[lang];
  const aceAudioNote = {
    en: 'For seed 42, both WAVs contain 30.0 s of stereo audio at 48 kHz. Measured in 100 ms windows across both channels, the last 5.3 s on CUDA and 5.0 s on Vulkan stay below −60 dBFS RMS. The speed column uses the full WAV duration.',
    ru: 'При seed 42 оба WAV содержат 30,0 с стереозвука при 48 кГц. В окнах по 100 мс уровень RMS по обоим каналам держится ниже −60 dBFS последние 5,3 с на CUDA и 5,0 с на Vulkan. Скорость рассчитана по полной длине WAV.',
    zh: '种子为 42 时，两份 WAV 均为 30.0 秒、48 kHz 的立体声。按 100 毫秒窗口计算双声道 RMS，CUDA 的最后 5.3 秒和 Vulkan 的最后 5.0 秒均低于 −60 dBFS。速度按 WAV 的完整时长计算。',
    ja: 'シード 42 で生成した WAV はどちらも 48 kHz のステレオで、長さは 30.0 秒です。両チャンネルを合わせて 100 ミリ秒ごとに求めた RMS は、CUDA では最後の 5.3 秒、Vulkan では最後の 5.0 秒で −60 dBFS を下回りました。速度は WAV 全体の長さから算出しています。',
    ko: '시드 42에서 두 WAV 모두 48 kHz 스테레오로 30.0초입니다. 두 채널을 함께 100 ms 단위로 측정한 RMS는 CUDA에서 마지막 5.3초, Vulkan에서 마지막 5.0초 동안 −60 dBFS 미만이었습니다. 속도는 WAV 전체 길이로 계산했습니다.',
    pt: 'Com a semente 42, ambos os WAVs têm 30,0 s de áudio estéreo a 48 kHz. Em janelas de 100 ms, o nível RMS dos dois canais fica abaixo de −60 dBFS nos últimos 5,3 s com CUDA e 5,0 s com Vulkan. A velocidade usa a duração total do WAV.',
    hu: '42-es magértékkel mindkét WAV 30,0 másodpercnyi 48 kHz-es sztereó hangot tartalmaz. A két csatorna RMS-szintje 100 ms-os ablakokban mérve CUDA-val az utolsó 5,3, Vulkannal az utolsó 5,0 másodpercben −60 dBFS alatt van. A sebesség a teljes WAV-hosszon alapul.',
  }[lang];
  const aceRows = [
    ['CUDA 13', '6.813 s', '0.474 s', '63.3×', '12.00 GiB', '1.97 GiB'],
    ['Vulkan', '19.063 s', '0.507 s', '59.2×', '12.42 GiB', '2.66 GiB'],
  ];
  const sp = lang === 'hu' ? HU_SITE.speed : STUDIO.speed?.[lang];
  const speed = sp ? `  <section id="speed">
    <h2>${escape(sp.title)}</h2>
    <p class="sub">${escape(sp.sub)}</p>
    <div class="scroll"><table>
          <thead><tr>${sp.head.map((cell) => `<th>${escape(cell)}</th>`).join('')}</tr></thead>
          <tbody>
${sp.rows.map((row) => `          <tr>${row.map((cell) => `<td>${escape(cell)}</td>`).join('')}</tr>`).join('\n')}
          </tbody>
        </table></div>
    <p class="note">${escape(sp.note)}</p>
    <details class="more"><summary>${escape(w.allMeasurements)}</summary>
    <h3 id="engine-benchmarks">${escape(headings[0])}</h3>
    <p>${escape(headings[1])} · Windows 11 · Ryzen 9 9950X3D · RTX 4090 24 GB · CUDA 13</p>
    <div class="scroll"><table>
      <thead><tr>${headings.slice(2).map(label => `<th>${escape(label)}</th>`).join('')}</tr></thead>
      <tbody>${baseline.map(row => `<tr>${row.map(cell => `<td>${escape(cell)}</td>`).join('')}</tr>`).join('\n')}</tbody>
    </table></div>
${lang === 'en' ? NATIVE_YUE2 : ''}    <h3>ACE-Step Studio 4.0.2 · acestep.cpp 9eb75e8</h3>
    <p>Windows · RTX 4090 · 617.42 · Turbo Q8_0 · 30 s · Euler × 8</p>
    <div class="scroll"><table>
      <thead><tr>${aceColumns.map(label => `<th>${escape(label)}</th>`).join('')}</tr></thead>
      <tbody>${aceRows.map(row => `<tr>${row.map(cell => `<td>${escape(cell)}</td>`).join('')}</tr>`).join('\n')}</tbody>
    </table></div>
    <p class="note">${escape(aceAudioNote)}</p>
${lang === 'en' ? RVC : ''}${musicGpuMatrix(lang)}
    </details>
  </section>

` : '';

  // Questions and answers: shown as they are, and handed to search engines and AI answers as FAQPage.
  const setsTable = `<div class="scroll"><table>
          <thead><tr><th>${escape(s.modelsGpu)}</th><th>${escape(s.modelsSet)}</th><th>${escape(s.modelsSize)}</th></tr></thead>
          <tbody>
${SETS.map((set) => `            <tr><td>${set.vram}</td><td>${escape(s[set.key])}</td><td>${set.size}</td></tr>`).join('\n')}
          </tbody>
        </table></div>`;
  const insideTable = `<div class="scroll"><table>
          <thead><tr><th>${escape(s.insidePart)}</th><th>${escape(s.insideRuns)}</th><th>${escape(s.insideSize)}</th></tr></thead>
          <tbody>
${s.inside.map((row) => `            <tr>${row.map((cell) => `<td>${escape(cell)}</td>`).join('')}</tr>`).join('\n')}
          </tbody>
        </table></div>`;
  const faq = [
    { q: w.qGpu, text: [s.ctaNote, s.modelsSub, s.modelsNote], html: `<p>${escape(s.ctaNote)}</p><p>${escape(s.modelsSub)}</p>${setsTable}<p class="note">${escape(s.modelsNote)}</p>` },
    { q: w.qFree, text: [w.aFree], html: `<p>${escape(w.aFree)}</p>` },
    { q: w.qOffline, text: [s.privacySub, ...s.privacy.map(([t, b]) => `${t}: ${b}`)], html: `<p>${escape(s.privacySub)}</p><ul>${s.privacy.map(([t, b]) => `<li><b>${escape(t)}</b> — ${escape(b)}</li>`).join('')}</ul>` },
    { q: w.qLicense, text: [s.footerLicense], html: `<p>${escape(s.footerLicense)}</p>` },
    { q: w.qLora, text: [s.features[STUDIO.faq.lora][1]], html: `<p>${escape(s.features[STUDIO.faq.lora][1])}</p>` },
    { q: w.qAgent, text: [s.features[STUDIO.faq.mcp][1]], html: `<p>${escape(s.features[STUDIO.faq.mcp][1])}</p>` },
    { q: w.qInside, text: [s.insideSub], html: `<p>${escape(s.insideSub)}</p>${insideTable}` },
    { q: w.qBuilt, text: [s.archSub], html: `<p>${escape(s.archSub)}</p><pre>${escape(STUDIO.arch)}</pre>` },
  ];

  const author = { '@type': 'Person', '@id': 'https://github.com/timoncool#person', name: 'Nerual Dreming', url: 'https://github.com/timoncool',
    sameAs: ['https://github.com/timoncool', 'https://t.me/nerual_dreming', 'https://x.com/nerualdreming', 'https://artgeneration.me'] };
  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'SoftwareApplication', '@id': `${SITE}#app`, name: NAME, url: pageUrl(lang), inLanguage: lang,
        description: s.description, applicationCategory: 'MultimediaApplication', applicationSubCategory: 'AI music generation',
        operatingSystem: ['Windows 10', 'Windows 11', 'Linux', 'macOS'], softwareVersion: VERSION,
        downloadUrl: `${REPO}/releases/latest`, isAccessibleForFree: true, license: 'https://opensource.org/licenses/MIT',
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        image: `${SITE}og-${assetLanguage}.jpg`, screenshot: `${SITE}${shot(assetLanguage, '01-create')}`,
        codeRepository: REPO, sameAs: [REPO], author: { '@id': author['@id'] }, dateModified: STUDIO.updated,
      },
      author,
      { '@type': 'FAQPage', inLanguage: lang, mainEntity: faq.map(({ q, text }) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: text.join(' ') } })) },
    ],
  };

  const reviews = STUDIO.reviews ? (() => {
    const featured = STUDIO.reviews.slice(0, STUDIO.reviewsFeatured || 0);
    const more = STUDIO.reviews.slice(STUDIO.reviewsFeatured || 0);
    const player = (r) => `      <figure class="player">
        <button type="button" class="lite" data-id="${r.id}" aria-label="${escape(r.by)}">
          <img src="https://i.ytimg.com/vi/${r.id}/hqdefault.jpg" alt="" loading="lazy" width="480" height="360" />
          <span class="tag">${escape(r.lang)}</span>
          <span class="play" aria-hidden="true"></span>
        </button>
        <figcaption>${escape(r.by)}</figcaption>
      </figure>`;
    return `  <section id="reviews">
    <h2>${escape(w.reviewsTitle)}</h2>
    <p class="sub">${escape(w.reviewsSub)}</p>
${featured.length ? `    <div class="players">
${featured.map(player).join('\n')}
    </div>
` : ''}${more.length ? `    <details class="more reviews-more"><summary>${escape(w.reviewsMore)} (${more.length})</summary>
      <div class="players">
${more.map(player).join('\n')}
      </div>
    </details>
` : ''}    <p class="reviews-cta"><span>${escape(w.reviewsCta)}</span> <a href="${REPO}/issues">Issues →</a></p>
  </section>
`;
  })() : '';

  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escape(s.title)}</title>
<meta name="description" content="${escape(s.description)}" />
<link rel="canonical" href="${pageUrl(lang)}" />
${alternates}
<link rel="icon" type="image/png" href="logo.png" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="${NAME}" />
<meta property="og:title" content="${escape(s.title)}" />
<meta property="og:description" content="${escape(s.description)}" />
<meta property="og:url" content="${pageUrl(lang)}" />
<meta property="og:locale" content="${lang}" />
<meta property="og:image" content="${SITE}og-${assetLanguage}.jpg" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta property="og:image:alt" content="${escape(s.heroTitle)}" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:image" content="${SITE}og-${assetLanguage}.jpg" />
<link rel="preload" as="image" href="${shot(assetLanguage, '01-create')}" fetchpriority="high" />
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>
<style>
${css.trimEnd()}
</style>
</head>
<body>
<header>
  <div class="utility"><div class="wrap utility-bar">
    <nav class="family" aria-label="Studios">
${family}
    </nav>
    <nav class="langs" aria-label="Language">
${nav}
    </nav>
  </div></div>
  <div class="wrap bar">
    <img class="mark" src="logo.png" alt="" width="30" height="30" />
    <div class="name">${NAME}</div>
    <a class="head-github" href="${REPO}">GitHub${starsBadge(escape(w.stars))}</a>
    <a class="head-download" href="${REPO}/releases/latest">${escape(w.download)}</a>
  </div>
</header>

<main class="wrap">
  <section class="hero">
    <h1>${escape(s.heroTitle)}</h1>
    <p class="lead">${escape(firstSentence(s.heroLead))}</p>
    <div class="cta">
      ${download}
      <a class="btn" href="${REPO}">${escape(w.starCta)}${starsBadge(escape(w.stars))}</a>
    </div>
    <p class="note">${escape(s.ctaNote)}</p>
    <figure class="hero-shot"><img src="${shot(assetLanguage, '01-create')}" alt="${escape(shotAlt('01-create'))}" width="${pictureSize(assetLanguage, '01-create')[0]}" height="${pictureSize(assetLanguage, '01-create')[1]}" fetchpriority="high" /></figure>
  </section>

${samples}  <section id="features">
    <h2>${escape(s.featuresTitle)}</h2>
    <div class="bento">
${tiles}
    </div>
  </section>

${reviews}  <section id="screenshots">
    <h2>${escape(s.shotsTitle)}</h2>
    <p class="sub">${escape(s.shotsSub)}</p>
${[newShots, earlierShots].filter(Boolean).join('\n')}
  </section>

${speed}  <section id="start">
    <h2>${escape(s.startTitle)}</h2>
    <ol class="steps">
${steps}
    </ol>
    <div class="cta">${download}</div>
  </section>

  <section id="faq">
    <h2>${escape(w.faqTitle)}</h2>
${faq.map(({ q, html }) => `    <details><summary>${escape(q)}</summary><div class="answer">${html}</div></details>`).join('\n')}
  </section>

  <section id="author">
    <h2>${escape(s.authorTitle)}</h2>
    <p class="sub">${escape(s.authorSub)}</p>
    <div class="pills">
      <a class="pill" href="https://github.com/timoncool">GitHub · @timoncool</a>
      <a class="pill" href="https://t.me/nerual_dreming">Telegram · @nerual_dreming</a>
      <a class="pill" href="https://x.com/nerualdreming">X · @nerualdreming</a>
      <a class="pill" href="https://t.me/neuroport">Telegram · @neuroport</a>
      <a class="pill" href="https://artgeneration.me">ArtGeneration.me</a>
      <a class="pill" href="stats.html?lang=${lang}">${escape(s.ctaStats)}</a>
      <a class="pill" href="donate.html?lang=${lang}">${escape(s.ctaDonate)}</a>
    </div>
  </section>

  <footer>
    <p>${escape(s.footerLicense)}</p>
    <p><a href="${REPO}/blob/main/CHANGELOG.md">${escape(s.footerChanges)}</a> · <a href="${REPO}/issues">${escape(s.footerIssues)}</a> · ${escape(w.updated)} <time datetime="${STUDIO.updated}">${STUDIO.updated}</time></p>
  </footer>
</main>

<div class="viewer" id="viewer" aria-hidden="true">
  <button type="button" aria-label="Close">×</button>
  <img id="viewer-image" alt="" />
</div>
<script>
const viewer = document.getElementById('viewer');
const viewerImage = document.getElementById('viewer-image');
const closeViewer = () => { viewer.classList.remove('open'); viewer.setAttribute('aria-hidden', 'true'); };
document.addEventListener('click', (event) => {
  const image = event.target.closest('.hero-shot img, .tile img, .gallery img');
  if (image) {
    viewerImage.src = image.src;
    viewerImage.alt = image.alt;
    viewer.classList.add('open');
    viewer.setAttribute('aria-hidden', 'false');
    return;
  }
  if (event.target.closest('#viewer')) closeViewer();
});
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeViewer(); });
// a review thumbnail swaps to the real player only when clicked: a fast page and clean cards until then
document.addEventListener('click', (event) => {
  const lite = event.target.closest('#reviews .lite');
  if (!lite) return;
  const frame = document.createElement('div');
  frame.className = 'frame';
  frame.innerHTML = '<iframe width="560" height="315" src="https://www.youtube.com/embed/' + lite.dataset.id + '?autoplay=1" title="YouTube video player" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>';
  lite.replaceWith(frame);
});
// the download buttons name the latest release as GitHub has it, so a new release needs no new page
fetch('https://api.github.com/repos/${REPO.replace('https://github.com/', '')}/releases/latest')
  .then((response) => (response.ok ? response.json() : Promise.reject(new Error('GitHub answered ' + response.status))))
  .then((release) => {
    const installer = release.assets.find((asset) => asset.name.endsWith('-setup.exe'));
    if (!installer) throw new Error('the latest release has no installer');
    const size = new Intl.NumberFormat(document.documentElement.lang, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 0 }).format(installer.size / 1000000);
    const label = release.tag_name + ' · ' + size;
    document.querySelectorAll('[data-release]').forEach((element) => { element.textContent = label; });
  })
  .catch((error) => console.warn('Latest release not read; the page shows the one it was built with:', error));
</script>
</body>
</html>
`;
}

// The donation content picks its own language (?lang=, the reader's choice, the browser), so one page serves all.
function donatePage() {
  const family = FAMILY
    .map(([id, label, url]) => `    <a href="${url}"${id === STUDIO.id ? ' aria-current="page"' : ''}>${label}</a>`)
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Support the work · ${NAME}</title>
<link rel="canonical" href="${SITE}donate.html" />
<link rel="icon" type="image/png" href="logo.png" />
<style>
${css.trimEnd()}
.donate,.donate-lang{--bg2:var(--bg);--surface:var(--panel);--surface2:var(--panel-2);--line2:rgba(255,255,255,.14);--ink:var(--text);--body:#c4c4cc;--mut:var(--muted);--faint:#6b6b75;--accent:var(--pink);--accent-ink:#f472b6;--on-accent:#fff;--accent-soft:rgba(236,72,153,.12);--accent-line:rgba(236,72,153,.34);--r:16px;--r2:12px;--r3:8px;--fs-s:13px;--fs-m:15px;--btn:44px;--btn-s:36px;--maxw:900px;--ease:cubic-bezier(.33,1,.68,1);--font:-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,"Noto Sans",sans-serif}
${DONATE['donate.css']}
.donate .hero .apps{text-align:left}
</style>
</head>
<body data-hub-app="${STUDIO.id}">
<header>
  <div class="utility"><div class="wrap utility-bar">
    <nav class="family" aria-label="Studios">
${family}
    </nav>
    <div class="donate-lang">
${DONATE['donate-lang.html']}
    </div>
  </div></div>
  <div class="wrap bar">
    <img class="mark" src="logo.png" alt="" width="30" height="30" />
    <div class="name">${NAME}</div>
    <a class="head-github" href="${REPO}">GitHub${starsBadge('GitHub stars')}</a>
  </div>
</header>

<main class="wrap donate">
${DONATE['donate-body.html']}
</main>
</body>
</html>
`;
}

for (const lang of ORDER) {
  writeFileSync(join(docs, file(lang)), page(lang), 'utf8');
  console.log(`[OK] docs/${file(lang)}`);
}
writeFileSync(join(docs, 'donate.html'), donatePage(), 'utf8');
console.log('[OK] docs/donate.html');

// The sitemap names every language of the page and ties them together, as the pages do.
const links = [...ORDER.map((code) => `    <xhtml:link rel="alternate" hreflang="${code}" href="${pageUrl(code)}"/>`),
  `    <xhtml:link rel="alternate" hreflang="x-default" href="${pageUrl('en')}"/>`].join('\n');
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${ORDER.map((code) => `  <url>
    <loc>${pageUrl(code)}</loc>
    <lastmod>${STUDIO.updated}</lastmod>
${links}
  </url>`).join('\n')}
</urlset>
`;
writeFileSync(join(docs, 'sitemap.xml'), sitemap, 'utf8');
console.log('[OK] docs/sitemap.xml');
