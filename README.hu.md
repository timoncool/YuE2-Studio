<img src="docs/logo.png" alt="" width="112" height="112" />

# Ultimate Music Studio (UMS)

*All models. All engines. One studio.* · **ex YuE2 Studio**

[English](README.md) · [Русский](README.ru.md) · [中文](README.zh.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Português](README.pt.md) · **Magyar**

YuE2, ACE Music V1 Flash, ACE-Step és MiniMax egyetlen zenei stúdióban. Importálj dalokat és lejátszási listákat, hasonlítsd össze a felvételeket, és próbálj ki más énekhangokat az RVC segítségével.

[Ultimate Music Studio letöltése](https://github.com/timoncool/YuE2-Studio/releases/latest) · [Projekt weboldala](https://timoncool.github.io/YuE2-Studio/hu.html) · [A projekt támogatása](DONATE.md)

A **Létrehozás** lapon választhatsz modellt és motort. A **YuE2** stílusból és dalszövegből szerkeszthető kottával együtt készít dalt. A hangjegyek és akkordok átírása után új felvételt készíthetsz. Használhatod a natív **ACE-Step** és **MiniMax Music 3** motort, más támogatott motort vagy az **OpenRouter** zenei modelljeit is. A helyi motorok a szükséges összetevők és súlyok letöltése után a saját gépeden futnak.

## Az első dal elkészítése

Windows x64-re telepítő és hordozható ZIP, Linux x86-64-re kísérleti DEB és AppImage, Apple silicon rendszerű Macre pedig kísérleti DMG csomag érhető el. Az első indításkor a stúdió előre kiválaszt egy, a videokártyádon futtatható modellcsomagot. A letöltés csak a hiányzó fájlokat tölti le, és megszakítás után folytatható.

### ACE Music V1 Flash

A létrehozásnál válaszd az ACE Music V1 Flash modellt. Kezdd a acemusic.cpp motorral, a Low VRAM maradjon automatikus. A tíz profilból elég egyet telepíteni. A HOT-Step-CPP és az audio.cpp is választható.

Az időtartam alapértelmezésben automatikus. Megadhatsz hozzávetőleges hosszt vagy szigorú felső határt is.

A HOT-Step-CPP és egy kompatibilis NVIDIA CUDA kártya segítségével saját felvételeiden is [taníthatsz Flash LoRA-t](guides/en/creating-music.md#hot-step-flash-lora).

Először próbálj ki 30 másodpercet. A stílushoz írd be: „szintipop, 108 BPM, meleg basszus, csilingelő billentyűk”. A dalszöveg a [Verse] és a [Chorus] alá kerül. Hangszeres zenéhez hagyd üresen.

Az ABC bekapcsolásával először kotta készül, nélküle rögtön a zene. Ha a profil fogad ABC-kottát, illeszd be a kotta mezőjébe. Régi dalhoz használd fel újra a promptot, válts Flashre, majd készíts új változatot. Az újrarenderelés az eredeti motort használja.

A HOT-Step-CPP-ben válaszd a **King Balance** modellt, ha az ének és a hangszerek részletei fontosak, vagy a **King Diverse** modellt, ha változatosabb hangszerelést szeretnél. A Flash nyelvi modell mindkét változata elérhető Q4_K_M, Q8_0 és BF16 formátumban. Mindkettő támogatja a LoRA-t. Az ABC-kotta generálása alapból ki van kapcsolva. Bekapcsolhatod, vagy megadhatod a saját kottádat.

A 6.0 újdonsága még a YuE2-höz készült Ruach FTW 4.6B v1 és v2, a teljes képernyős szövegszerkesztő, valamint a dinamika, a frekvenciaegyensúly és a sztereó szélesség helyi elemzése. [Flash útmutató (angol)](guides/en/creating-music.md#ace-music-v1-flash)

Nyisd meg a **Létrehozás** fület, és válaszd ki a ACE Music V1 Flash motort, valamint egy telepített profilt. Add meg a stílust és a dalszöveget, vagy tölts be egy példát. Nyomd meg a **Létrehozás** gombot, és az elkészült dalt meghallgathatod a **Könyvtárban**.

## Könyvtár migrálása

Nyisd meg a **Könyvtár › Importálás › ACE-Step vagy MiniMax könyvtár** menüpontot. Válaszd ki az észlelt ACE-Step Studio vagy MiniMax Music3 Studio könyvtárat, vagy kattints a **Régi Studio mappa kiválasztása** gombra. Ellenőrizd az előnézetet és a szükséges szabad tárhelyet, majd kattints a **Könyvtár másolása a YuE2-be** gombra. Az eredeti könyvtár érintetlen marad.

A hordozható stúdió minden saját adatát a `YuE2-Studio.exe` melletti mappában tartja. A telepített változat automatikusan frissül. Ha a telepítés a WebView2-nél megáll, vagy saját adatmappát, régi könyvtárat vagy kézi letöltést használnál, lásd az [első lépéseket](guides/en/getting-started.md#quick-start).

[Első lépések](https://timoncool.github.io/YuE2-Studio/hu.html#start) · [Funkciók](https://timoncool.github.io/YuE2-Studio/hu.html#features) · [Teljesítménytesztek](https://timoncool.github.io/YuE2-Studio/hu.html#speed) · [Képernyőképek](https://timoncool.github.io/YuE2-Studio/hu.html#screenshots) · [Minták](https://timoncool.github.io/YuE2-Studio/hu.html#listen)

[Telepítés és migrálás (angol)](guides/en/getting-started.md) · [Zenekészítés (angol)](guides/en/creating-music.md) · [Modellek és futtatókörnyezetek (angol)](guides/en/models-and-runtimes.md) · [MCP és fejlesztés (angol)](guides/en/automation-and-development.md) · [Bemutató és hangminták (angol)](guides/en/showcase.md) · [Közösség (angol)](guides/en/community.md)

[![YuE2, MiniMax Music3, ACE-Step, HOT-Step és audio.cpp motorok (angol nyelvű felület)](docs/screenshots/en-18-music-engines.webp)](https://timoncool.github.io/YuE2-Studio/hu.html#screenshots)

## Mire használható?

### Dalkészítés

- **YuE2:** stílusból és dalszövegből akár tízperces dalt készít, az énekléshez használt szerkeszthető kottával együtt. Új előadást készíthetsz ugyanabból a kompozícióból, vagy a dallamot, az akkordokat és a hangnemet is átírhatod.
- **ACE-Step 1.5:** a dal leírásából a saját nyelvi modellje ír stílust, dalszöveget és metaadatokat. A DiT (Turbo, SFT, Base) választható; a forrássávból feldolgozás, remix, részleges újragenerálás és kíséret készíthető, illetve sáv nyerhető ki vagy egészíthető ki.
- **MiniMax Music 3:** háromrészes leírást használ (általános metaadatok, ének, hangszerelés), és gépelés közben mutatja, mennyi hely maradt a modell bemenetén.
- **További modellek:** HeartMuLa, MuLaCover, Stable Audio 3, MiniMax-H3, MiDashengLM, Magenta RealTime 2, Vevo2, SoulX-Singer és az OpenRouter zenei modelljei egy kereshető listában.
- **Feldolgozás és folytatás:** a SheetSage2 lejegyzi egy felvétel dallamát, a YuE2 pedig a megadott stílusban énekli el. Egy dúdolt vagy megírt kezdésből teljes dal készülhet, a meglévő dal pedig akár két perccel meghosszabbítható.
- **Pontos újraelőállítás:** a stúdió minden sávhoz megőrzi a kérést és a hangkódokat. A sáv bitre pontosan újra előállítható, vagy más lépésszámmal, magértékkel és formátumban is elkészíthető, újrakomponálás nélkül.
- **Írósegéd:** helyi Gemma, OpenRouter vagy csatlakoztatott ügynök ír stílust és dalszöveget egy ötletből. 110 kész példa tölthető be egy kattintással.

### Szerkesztés és utómunka

- **Kotta, akkordok és MIDI:** sávok, hangszerek, dobok és MIDI-billentyűzet a MIDI-szerkesztőben; akkordkíséret a választott tempóban, hangnemben és ütemmutatóval; daloskönyv akkordokkal, capóval és transzponálással. Bármely felvételből többhangszeres MIDI készíthető.
- **Új énekhang:** az RVC a gyűjteményből választott hanggal vagy a saját modellállapotoddal énekel a dal kíséretére. NVIDIA kártyán saját hangot is betaníthatsz.
- **Sávok és hangzás:** hatsávos szétválasztás videokártyán, keverő némítással, szólóval és panorámával, MP3-tömörítés utáni helyreállítás, zajcsökkentés, VST3-bővítmények és maszterelés referenciasáv alapján.
- **Kiadásra kész fájlok:** WAV, FLAC vagy MP3 célhangerővel és jelentéssel; a dal MIDI-je, Ableton Live-projekt az egyes sávokkal, valamint zenei videó szavanként időzített karaokéval.

### Könyvtár és lejátszó

- **Közös könyvtár:** az ACE-Step Studio és a MiniMax Music3 Studio dalai és listái átvehetők. Meghallgathatod az eredetit, vagy két felvételt összehasonlíthatsz ugyanarról a lejátszási pontról.
- **Saját lejátszó:** tízsávos hangszínszabályzó, MilkDrop és spektrumvizualizáció, Winamp 2 mód tizenegy felülettel, valamint kétlejátszós DJ mód belépési ponttal, szinkronnal és átkeverővel.
- **Közönséges fájlok:** lejátszási listák, kedvencek, rendezés és borító minden sávhoz. A cím, a dalszöveg és a borító a fájl címkéibe kerül. A modellek egy gombbal átvihetők másik meghajtóra.

### Tanítás

- **LoRA:** kész adaptálók a szerzők feltüntetésével, keresés a Hugging Face-en és saját LoRA tanítása egy dalokat tartalmazó mappából. A stúdió adatbázisból vagy hallás alapján szerzi be a dalszöveget, meghallgatás alapján írja le a stílust, a mentett modellállapot pedig egy kattintással hozzáadható a könyvtárhoz.

A részletes leírás a [Zenekészítés és -szerkesztés](guides/en/creating-music.md) útmutatóban található.

## Vezérlés ügynökkel (MCP)

Az MCP-n keresztül egy ügynök (például a Claude Code) látja és kezelheti az ablakot, illetve ablak nélkül is tudja futtatni a stúdiót.

1. Telepítsd és indítsd el a [legfrissebb kiadást](https://github.com/timoncool/YuE2-Studio/releases/latest). A `--headless` indítás elrejti az ablakot, csak az értesítési terület ikonja marad. A stúdió tíz perc tétlenség után leáll.
2. Csatlakoztasd az ügynököt az MCP-kiszolgálóhoz:

   ```bash
   claude mcp add --transport http yue2-studio http://127.0.0.1:8791/mcp
   ```

3. Olvasd be a kiszolgáló útmutatóját (`studio://skill` erőforrás, `studio` prompt), és kezdd a `studio_status` eszközzel. Ugyanez a leírás a [docs/mcp-skill.md](docs/mcp-skill.md) fájlban is megvan.

A keresőeszközök számára az [llms.txt](llms.txt) tartalmazza az útmutatót. Claude Code-ban a leírást a `~/.claude/skills/yue2-studio/SKILL.md` helyre mentheted. Forrásból fordítás és felépítés: [Automatizálás és fejlesztés](guides/en/automation-and-development.md).

## Képernyőképek

![A MIDI-szerkesztő akkordokkal, szakaszokkal és hangjegyekkel](docs/screenshots/en-16-midi-editor.png)

| | |
|---|---|
| ![Kétlejátszós DJ mód](docs/screenshots/en-23-dj-mode.png) | ![RVC-hanggyűjtemény](docs/screenshots/en-22-rvc-voices.png) |
| Belépési pont, szinkron, hangmagasság és átkeverő | Válogatott énekhangok és saját modellállapotok |
| ![Kotta](docs/screenshots/en-02-score.png) | ![Két felvétel összehasonlítása](docs/screenshots/en-21-take-comparison.png) |
| A kotta hangjegyekkel és ABC formátumban | Két felvétel ugyanarról a lejátszási pontról |
| ![Hangszínszabályzó és MilkDrop](docs/screenshots/en-13-listen.png) | ![Winamp mód](docs/screenshots/en-14-winamp.png) |
| A stúdió fölött megjelenő MilkDrop és hangszínszabályzó | A teljes ablak Winamp 2 felülettel |
| ![Daloskönyv](docs/screenshots/en-20-songbook.png) | ![Sáv átalakítása MIDI-vé](docs/screenshots/en-09-midi.png) |
| Dalszöveg és akkordok capóval és transzponálással | A MIDI meghallgatása az eredeti sávval együtt |
| ![Saját LoRA tanítása](docs/screenshots/en-08-training.png) | ![Ügynök MCP-n keresztül](docs/screenshots/en-11-agent.png) |
| Saját LoRA tanítása a videokártyán | Az MCP-klienshez szükséges beállítások |

## Hangminták

Az ajánlott BF16 csomaggal, RTX 4090 kártyán, a kiadott változatban készültek, utólagos szerkesztés nélkül. Meghallgathatók a [projektoldalon](https://timoncool.github.io/YuE2-Studio/hu.html#listen), vagy letölthetők MP3-ban a [docs/samples](docs/samples) mappából.

| Dal | Készítés és stílus |
|---|---|
| [Houseplant Party](docs/samples/houseplant-party.mp3) | Angol funkdiszkó, basszusgitár pengetett slap technikával, wah gitár, rézfúvósok, 118 BPM |
| [My Truck Talks Back](docs/samples/my-truck-talks-back.mp3) | Country férfi baritonnal, pedálos steel gitárral és hegedűvel, 96 BPM |
| [La Siesta](docs/samples/la-siesta.mp3) | Spanyol nyelvű latin pop, nejlonhúros gitár, kongák, montuno zongora, 102 BPM |
| [外卖小哥](docs/samples/delivery-rider.mp3) | Mandarin nyelvű city pop, elektromos zongora és funkos basszus, 108 BPM |
| [月曜日のサムライ](docs/samples/monday-samurai.mp3) | Japán rock anime-főcím stílusában, női ének, torzított gitár, 168 BPM |
| [Дача, лето, комары](docs/samples/dacha-leto-komary.mp3) | Teljes dal stílusból és dalszövegből, folkpop, meleg férfihang, harmonika, 104 BPM |
| [Дача, лето, комары — джаз](docs/samples/dacha-jazz-cover.mp3) | A SheetSage2 lejegyezte az előző dal dallamát, a YuE2 dzsesszben énekelte el. Swing, női ének, tompított trombita |
| [Понедельник](docs/samples/ponedelnik.mp3) | Bluesrock rekedtes énekkel, túlhajtott gitárral és Hammond-orgonával, 96 BPM |
| [Бабушка на дискотеке](docs/samples/babushka-na-diskoteke.mp3) | Mentett hangkódokból, 64 lépéssel újból előállított diszkópop, funkos basszus és vonósok, 120 BPM |
| [Борщ на орбите](docs/samples/borshch-na-orbite.mp3) | Ska punk rézfúvósokkal és az ütem közé játszó gitárral, 150 BPM |
| [Кот-программист](docs/samples/kot-programmist.mp3) | Szintipop synthwave hangzással, második felvétel; analóg szintetizátorok és dobgép, 112 BPM |
| [Ночной вор Барсик](docs/samples/barsik.mp3) | A beépített segéd írta a stílust és a szöveget egyetlen sorból; poppunk torzított gitárral, 185 BPM |

## Közösségi videók és útmutatók

A stúdióról szóló közösségi videók; a projekt hivatkozása a videók leírásában található.

| Csatorna | Videó |
|---|---|
| AI Controversy (angol) | [Suno helyett: ez az ingyenes MI teljes dalokat készít a számítógépeden](https://www.youtube.com/watch?v=6OnV_80f6ko) |
| ArtSonica (indonéz) | [Ingyenes zenei MI internetkapcsolat nélkül](https://www.youtube.com/watch?v=JrNTvpoh318) |
| AI VINCI (angol) | [Megérkezett a Suno vetélytársa: YuE2 Studio](https://www.youtube.com/watch?v=XxkGZU89FII) |
| Mamedov Info (orosz) | [YuE2 Studio: a Suno legjobb helyi alternatívája](https://www.youtube.com/watch?v=kpaV_1jyO3E) |
| ЮЛАВИ Studio (orosz) | [Elfelejthetjük a Sunót? A YuE2 Studio helyi tesztje](https://www.youtube.com/watch?v=JPUU9zB7yio) |
| Wizzdome-Music (angol) | [YuE2 Studio a saját számítógépeden](https://www.youtube.com/watch?v=-TjHGgxKwBU) |

További nyolc útmutatót találsz a [bemutatóban](guides/en/showcase.md#community-reviews). Ha saját ismertetőt készítettél, tedd a leírásába a projekt hivatkozását, és küldd el a [hibajegyek között](https://github.com/timoncool/YuE2-Studio/issues).

## Rendszerkövetelmények

- **Windows 10/11 x64.** A Linux- és macOS-csomagok kísérleti kiadások.
- **Legalább 6 GB videomemória.** A leggyorsabb megoldás az NVIDIA GTX 900 vagy újabb kártyákon futó CUDA: Turingtól 580-as vagy újabb illesztőprogrammal CUDA 13, régebbi kártyához vagy illesztőprogramhoz CUDA 12. Az AMD és Intel kártyák kísérleti Vulkan-támogatást kapnak. Videokártya nélkül a processzor számol, jóval lassabban.
- **4–10 GB tárhely** egy YuE2-modellcsomaghoz. A többi modell csak akkor töltődik le, ha kiválasztod.
- **LoRA tanításához** (választható): NVIDIA RTX 30-as sorozatú vagy újabb kártya legalább 11 GB videomemóriával.

[Részletes követelmények](guides/en/getting-started.md#what-it-needs) · [Mi hol fut?](guides/en/models-and-runtimes.md#what-runs-where)

## Milyen gyors?

Egy háromperces dal átlagos elkészítési ideje a telepítések 30 nap alatt beküldött mérései alapján. Az idő a modellek betöltését is tartalmazza; az eredmény a modellcsomagtól függhet.

| Videokártya | Háromperces dal | A valós időhöz képest |
|---|---|---|
| NVIDIA, 24 GB vagy több | kb. 1 perc | 2,7× |
| NVIDIA, 16 GB | kb. 2 perc | 1,6× |
| NVIDIA, 12 GB | kb. 2 perc | 1,4× |
| NVIDIA, 8 GB vagy kevesebb | kb. 5 perc | 0,6× |
| AMD, 16 GB vagy több (Vulkan) | 3–4 perc | 0,9× |
| Intel Arc, 12 GB (Vulkan) | kb. 7 perc | 0,4× |
| Apple silicon, 24 GB vagy több | kb. 8 perc | 0,4× |
| Apple silicon, 16 GB | kb. 15 perc | 0,2× |
| AMD, 8 GB vagy kevesebb (Vulkan) | kb. egy óra | 0,05× |
| Videokártya nélkül (processzor) | kb. 2,5 óra | 0,02× |

RTX 4090 kártyán, a modellek betöltése után a **YuE2** Q8_0 csomaggal 30 másodpercnyi zenét körülbelül öt másodperc, egy 3:38-as dalt 46 másodperc alatt készít el. Az **ACE-Step 1.5 Turbo** 30 másodpercnyi zenét fél másodpercen belül állít elő; a **MiniMax Music 3** Minimal csomagja nagyjából háromszor gyorsabb a valós időnél. Az **RVC** 30 másodpercnyi éneket 0,3 másodpercnél rövidebb idő alatt alakít át.

## Modellek

A YuE2-csomag 3B modellje írja a kottát és a hangkódokat, a VAE kódolja ki a 48 kHz-es sztereó hangot, a SheetSage2 pedig feldolgozásokhoz kell. A stúdió a kártyához előre kiválaszt egy csomagot, de csak te indíthatod a letöltést.

| Videomemória | Csomag | Letöltés |
|---|---|---|
| Legalább 12 GB | Eredeti súlyok (BF16) | 9,9 GB |
| Legalább 8 GB | Legjobb (Q8_0) | 5,1 GB |
| Legalább 7 GB | Kiegyensúlyozott (Q6_K) | 4,3 GB |
| Legalább 5,5 GB | Könnyű (Q5_K_M) | 4,0 GB |

A súlyok rögzített [Serveurperso/YuE2-GGUF](https://huggingface.co/Serveurperso/YuE2-GGUF) változatból érkeznek, SHA-256-ellenőrzéssel. Az ACE-Step, MiniMax és más modellek saját csomagokat kínálnak a Létrehozás lapon. Közvetlen hivatkozások, kézi telepítési helyek, saját és közösségi modellek, valamint a motorok DLL-jei: [Modellek és futtatókörnyezetek](guides/en/models-and-runtimes.md).

## Névtelen statisztikák és hírek

A stúdió indításkor, majd óránként kér híreket a szerző kiszolgálójától. Ez a kérés nem tartalmaz azonosítót. A hírek a Hírek oldal tetején vagy az ablak felső sávjában jelennek meg; kapcsolat nélkül a telepített kiadáshoz tartozó hírek látszanak.

A **Névtelen használati statisztikák küldése** jelölőnégyzet alapból be van jelölve a kezdőképernyőn. A kapcsoló később a **Beállítások → Névtelen statisztikák** alatt található, a jelentés előnézete és az új telepítési azonosító létrehozása mellett. A napi jelentés indítás után egy perccel, hatóránként, a munka vége után két perccel és bezáráskor küldhető. Az aznapi új jelentés felülírja az előzőt.

- A véletlen telepítési azonosító nem kötődik fiókhoz vagy hardverhez, és a kapcsoló kikapcsolása törli.
- A jelentés tartalmazza a stúdió és az operációs rendszer nevét és verzióját, valamint a felület nyelvét.
- A videokártyáról a gyártó, a memóriakategória (legfeljebb 8, 12, 16 vagy 24+ GB) és a futtatási mód (CUDA, Vulkan vagy processzor) szerepel.
- A jelentés összesíti az elkészült, hibás és megszakított dalokat, modellcsomagonként. A kész csomagok nevükkel és összetevőikkel, az egyénileg összeállítottak az összetevőikkel jelennek meg.
- A hiba oka egyetlen sorban kerül a jelentésbe, miután a helyi stúdió eltávolította az elérési utakat, neveket, hivatkozásokat és idézőjelek közti részeket. A kiszolgáló 30 napig őrzi ezeket az okokat.

A jelentésben nincs dalszöveg, prompt, hanganyag, fájlnév, elérési út vagy személyes adat. A kiszolgáló a Cloudflare által jelzett országot tárolja, nem az IP-címet. A `DO_NOT_TRACK=1` vagy `STUDIO_TELEMETRY=0` környezeti változó teljesen kikapcsolja a statisztikákat: azonosító sem jön létre, és nincs számlálás.

## [@timoncool](https://github.com/timoncool) további projektjei

| Projekt | Leírás |
|---|---|
| [MiniMax Music3 Studio](https://github.com/timoncool/MiniMax-Music3-Studio) | MiniMax Music3-alapú stúdió, amelyből ez a stúdió kinőtt |
| [ACE-Step Studio](https://github.com/timoncool/ACE-Step-Studio) | MI-zenei stúdió dalokhoz, énekhez, feldolgozásokhoz és videókhoz |
| [Speech Studio](https://github.com/timoncool/speech-studio) | Helyi beszédszintézis, hangklónozás és beszédfelismerés |
| [telegram-api-mcp](https://github.com/timoncool/telegram-api-mcp) | A teljes Telegram Bot API MCP-kiszolgálóként |

## Szerzők

- **Nerual Dreming** — [Telegram](https://t.me/nerual_dreming) · [X](https://x.com/nerualdreming) · [neuro-cartel.com](https://neuro-cartel.com) · [ArtGeneration.me](https://artgeneration.me)
- **Нейро-Софт** — [Telegram](https://t.me/neuroport) · hordozható neurális hálózatok
- Magyar fordítás: [infomanus-no1](https://github.com/infomanus-no1/YuE2-Studio) és a YuE2 Studio közreműködői.

## Köszönetnyilvánítás

- [M-A-P](https://huggingface.co/m-a-p): YuE2-3B, YuE2 VAE és SheetSage2.
- [Mothersuperior](https://huggingface.co/Mothersuperior): a valós hang tanítási kódjait előállító tokenizálófej és a dekóderadapter, amelyet a stúdió minden előállításhoz és tanításhoz használ.
- [Serveurperso](https://github.com/ServeurpersoCom): yue2.cpp, példák és GGUF-átalakítások.
- [scragnog](https://github.com/scragnog): [HOT-Step-CPP](https://github.com/scragnog/HOT-Step-CPP) a YuE2 natív, együttes AR/NAR LoRA-tanításához; a [tanításhoz használt súlyok](https://huggingface.co/scragnog/YuE2-GGUF), a VST3 gazdaprogram, valamint a zajcsökkentés, a Spectral Lifter és a maszterelés alapjául szolgáló megoldások.
- [sergree](https://github.com/sergree): [matchering](https://github.com/sergree/matchering), a referenciasávon alapuló maszterelés; [jeankassio](https://github.com/jeankassio): a [ComfyUI_MusicTools](https://github.com/jeankassio/ComfyUI_MusicTools) énekhangot természetesebbé tevő eszköze.
- A gyűjtemény LoRA-szerzői: [Mothersuperior](https://huggingface.co/Mothersuperior), [monsterovich](https://huggingface.co/monsterovich), [atomtanstudio](https://huggingface.co/atomtanstudio), [HaileyStorm](https://huggingface.co/HaileyStorm) és [ntc-ai](https://huggingface.co/ntc-ai). Nevük és hivatkozásuk az adott LoRA adatlapján is látható.
- [LAME](https://lame.sourceforge.io): MP3-kódoló; [Xiph.Org](https://xiph.org/flac/): libFLAC; [Serial-ATA](https://github.com/Serial-ATA/lofty-rs): lofty, a fájlcímkék írásához.
- [crmne](https://github.com/crmne): [Spotifast](https://github.com/crmne/spotifast) (MIT); a hangszínszabályzó az `eq.rs` alapján számítja az erősítéseket.
- [Jordan Eldredge](https://github.com/captbaritone) és a Webamp csapata: [Webamp](https://github.com/captbaritone/webamp) (MIT) a Winamp módhoz és a [Winamp Skin Museum](https://skins.webamp.org). A Winamp és alapfelülete a Nullsoft alkotása.
- [Jordan Berg](https://github.com/jberg): [Butterchurn](https://github.com/jberg/butterchurn) és [butterchurn-presets](https://github.com/jberg/butterchurn-presets) (MIT), a MilkDrop böngészős változata. A MilkDrop Ryan Geiss munkája; az előbeállítások szerzői a címükben szerepelnek.
- [Henrique Vianna](https://github.com/hvianna): [audioMotion-analyzer](https://github.com/hvianna/audioMotion-analyzer) (AGPL-3.0), a vizualizáló spektrumnézetei.
- [Borewit](https://github.com/Borewit): [music-metadata](https://github.com/Borewit/music-metadata) (MIT); [Stuart Knightley](https://github.com/Stuk): [JSZip](https://github.com/Stuk/jszip) (MIT). A Winamp mód ezekkel olvassa a sávokat és a felületeket.
- A mellékelt felületek alkotói: Winamp 2.91 (Nullsoft); Winamp5 Classified (Sven Kistner, Zarko Jovic, GuidoD és Wildrose-Wally); Winamp3 Classified (Steve Gedikian, John Slegers, PeterPan és Wildrose-Wally); Bento Classified és Internet Archive (LuigiHann); Mac OS X 1.5 Aqua (DeeLight); TopazAmp (Kelly McLarnon); Vizor (ViDA); Zaxon Remake (Daniel Jansson); Green Dimension V2 (szerzője ASCII-rajzzal írta alá a leírást); XMMS Turquoise (XMMS projekt). Minden felület leírása a saját .wsz fájljában marad.
- A [Wikimedia Commons](https://commons.wikimedia.org) és a fotósok, filmesek, akik CC0 alá helyezték vagy közkinccsé tették munkájukat, sokan az [Unsplash](https://unsplash.com) oldalán. A kiválasztott kép megőrzi a forrás hivatkozását.
- [Florian Körner](https://github.com/FlorianKoerner) és a [DiceBear](https://www.dicebear.com) (MIT) CC0 stílusainak szerzői: borító nélküli sávok mintái; a [resvg](https://github.com/linebender/resvg) szerzői: a PNG-be író megjelenítő.
- [MRafStudio](https://github.com/MRafStudio): [#34](https://github.com/timoncool/YuE2-Studio/pull/34), tevékenységnapló, rendezés, kedvencek a könyvtárban és a dal alá rendezett sávok.
- [wangsoft](https://github.com/wangsoft): Hugging Face-tükör beállítása; [SkySlider](https://github.com/SkySlider): Linuxos adapterfelismerés és a szülőfolyamat leállásának jelzése.
- [stalexxx](https://github.com/stalexxx): [#51](https://github.com/timoncool/YuE2-Studio/pull/51), macOS-szolgáltatás Metallal, megerősítés dalkészítés közbeni kilépés előtt és a leállítás azonnali mentése.
- [pytraveler](https://github.com/pytraveler): [YuE2-ComfyUI](https://github.com/pytraveler/YuE2-ComfyUI) (Apache-2.0), a YuE2-kotta beolvasása és írása, valamint a kotta és a MIDI közötti átalakítás.
- [ryohey](https://github.com/ryohey): [signal](https://github.com/ryohey/signal) (MIT) MIDI-szerkesztő; Milton Paredes: a lejátszott A320U SoundFont-készlet (GPL-2.0).
- [chengzuopeng](https://github.com/chengzuopeng): [#586](https://github.com/timoncool/YuE2-Studio/pull/586), ♭ és ♯ az akkordnevekben a PDF-kottán.

## Hibajelentés

A **Beállítások → Névjegy** alatt nyisd meg a **Hiba jelentése** lehetőséget. A GitHubon történő küldés megnyitja az űrlapot az előkészített szöveggel. A névtelen küldés is előnézhető; ekkor a Studio Hub GitHub-fiók nélkül hoz létre nyilvános hibajegyet.

## A szerző támogatása

Nyílt forráskódú programokat készítek és MI-kutatással foglalkozom. Munkám nagy része ingyenes és bárki számára elérhető. Az adományok segítenek, hogy továbbra is ezen dolgozhassak.

<!-- donate:start -->
<p>
<a href="https://app.lava.top/products/b2b5622d-76aa-4f3f-a551-863974877dc5/46fa7e6f-7a34-4c7c-b171-fab47d03eae0?currency=USD"><img src=".github/donate/en-lava-button-7bb523e7.svg" alt="From any country, including China. One-time donation. Visa · Mastercard · Apple Pay · PayPal · JCB · Diners Club · Discover · PIX · SEPA · iDEAL / Wero · Bancontact · MB WAY · Mir · SBP" width="450"></a>&nbsp;&nbsp;<a href="https://boosty.to/neuro_art"><img src=".github/donate/en-boosty-button-024a53dd.svg" alt="From Russia, Belarus or CIS. Monthly subscription. Visa / Mastercard from any country (USD, EUR) · Russian cards (Mir) · SBP · SberPay" width="370"></a>
</p>
<p>
<a href="DONATE.md"><b>Összes támogatási lehetőség</b></a> · <a href="https://timoncool.github.io/YuE2-Studio/donate.html">a weboldalon</a>
</p>
<!-- donate:end -->

## A GitHub-csillagok alakulása

<a href="https://github.com/timoncool/YuE2-Studio/stargazers">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="docs/stars-dark.svg" />
   <source media="(prefers-color-scheme: light)" srcset="docs/stars-light.svg" />
   <img alt="A GitHub-csillagok számának alakulása" src="docs/stars-light.svg" />
 </picture>
</a>

## Licenc

[A modellek licencei (angolul)](README.md#model-licenses)

A stúdió és a yue2.cpp MIT-licencű. **A modellek nem.** A YuE2-3B és a YuE2 VAE súlyai a **CC BY-NC 4.0 licenc egyéni alkotóknak szóló engedélyével** használhatók ([MODEL_LICENSE](https://github.com/multimodal-art-projection/YuE/blob/main/MODEL_LICENSE), 2026. szeptember 16.). Magánszemélyek, önálló tartalomkészítők és zenészek ingyen használhatják a modellt; a zenét közzétehetik, eladhatják, licencelhetik vagy más módon hasznosíthatják, ha a felhasználás nem jogellenes, káros vagy megtévesztő. A súlyok üzleti felhasználásához a vállalatoknak a szerzők engedélye kell. A feldolgozáshoz használt SheetSage2 és a Mothersuperior dekóderadaptere **CC BY-NC 4.0**, az említett egyéni engedély nélkül.

A spektrum megjelenítését az **AGPL-3.0** licencű [audioMotion-analyzer](https://github.com/hvianna/audioMotion-analyzer) végzi. A kottaírás, -olvasás és MIDI-import alapja az **Apache-2.0** licencű [YuE2-ComfyUI](https://github.com/pytraveler/YuE2-ComfyUI) ([licenc](licenses/YuE2-ComfyUI-Apache-2.0.txt)). A MIDI-szerkesztő az MIT-licencű [signal](https://github.com/ryohey/signal) [saját változatából](https://github.com/timoncool/signal/tree/studio) készül. A hozzá adott A320U SoundFont-készlet [GPL-2.0](licenses/A320U-soundfont-GPL-2.0.txt) licencű. A PDF-kottában az akkordnevek ♭ ♮ ♯ jelei a [DejaVu Sans](https://dejavu-fonts.github.io/) részhalmazából származnak, [Bitstream Vera](licenses/DejaVu-Sans-score-accidentals-Bitstream-Vera.md) licenccel.

A kiadások változásai a [CHANGELOG.md](CHANGELOG.md) fájlban találhatók.
