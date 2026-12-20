<img src="docs/logo.png" alt="" width="112" height="112" />

# Ultimate Music Studio (UMS)

*All models. All engines. One studio.* · **ex YuE2 Studio**

[English](README.md) · **Русский** · [中文](README.zh.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Português](README.pt.md) · [Magyar](README.hu.md)

YuE2, ACE Music V1 Flash, ACE-Step и MiniMax в одной музыкальной студии. Переносите треки и плейлисты, сравнивайте дубли и пробуйте другие голоса через RVC.

[Скачать Ultimate Music Studio](https://github.com/timoncool/YuE2-Studio/releases/latest) · [Сайт проекта](https://timoncool.github.io/YuE2-Studio/ru.html) · [Поддержать проект](DONATE.ru.md)

## Первая песня

Для Windows x64 доступны установщик и портативный архив, для Linux x86-64 — DEB и AppImage, для macOS на Apple Silicon — DMG. При первом запуске установите предложенные компоненты и веса выбранной модели.

### 6.0 · ACE Music V1 Flash

Для ACE Music V1 Flash выберите модель в форме создания. По умолчанию выбран Serveurperso. Для BF16 нужно чуть больше 13 ГиБ свободной видеопамяти с учётом резерва студии. Если видеокарта не сообщает ни объём свободной памяти, ни общий объём, студия предложит Q8_0. При нехватке видеопамяти режим «Авто» загружает модели по очереди, поэтому первый звук появится позже. Чтобы попробовать audio.cpp или HOT-Step, откройте настройки модели и выберите движок и точность. Скачивать все варианты не нужно.

Для пробы задайте 30 секунд. В поле стиля опишите звук: «Синти-поп, 108 BPM, тёплый бас, звонкие клавиши». Введите слова под метками [Verse] и [Chorus]. Для инструментала оставьте текст пустым.

Включите ABC, чтобы сначала сочинить партитуру, или отключите для генерации без неё. Свою ABC можно вставить в Serveurperso. Чтобы услышать старую песню на Flash, перенесите её промпт в форму, смените модель и создайте новый вариант. Повторный рендер использует прежний движок.

Ещё в 6.0: Ruach FTW 4.6B v1 и v2 для YuE2, полноэкранный редактор текста и локальный анализ динамики, частотного баланса и ширины стерео. [Инструкция по Flash (EN)](guides/en/creating-music.md#ace-music-v1-flash)

Нажмите **Создать**. Готовая песня появится в **Медиатеке**.

## Инструменты и обучение

- В разделе **Инструменты** выберите две или больше записей для сравнения. На диаграммах можно скрывать дубли и отслеживать одну запись по всем параметрам. Значение правее означает «больше», а не «лучше».
- [Обучение HOT-Step Flash на CUDA](guides/en/creating-music.md#hot-step-flash-lora) использует новые примеры, сгенерированные по стилям и текстам, а не звук исходных записей. Доступны LM и, если профиль поддерживает, DiT.
- Обновляйте каталог в разделе моделей и движков, чтобы получить совместимые наборы и пресеты. [Все изменения 6.0](CHANGELOG.md)

### ACE Music V1 Flash · RTX 4090 · Windows · CUDA 13.5

В каждой ячейке — время от запуска до WAV в секундах и прирост видеопамяти в ГиБ. Медианы трёх запросов на 120 секунд. С ABC движок сначала пишет партитуру. Low VRAM выключен.

| Движок | С ABC | Без ABC |
| --- | ---: | ---: |
| Serveurperso BF16 | 47.00 / 11.79 | 36.82 / 11.74 |
| Serveurperso Q8_0 | 34.00 / 7.98 | 26.15 / 7.94 |
| HOT-Step BF16 | 52.12 / 11.99 | 43.81 / 12.04 |
| HOT-Step Q8_0 | 44.24 / 8.71 | 35.12 / 8.73 |
| audio.cpp F16 | 54.79 / 11.64 | 43.29 / 11.45 |
| audio.cpp Q8_0 | 44.41 / 8.23 | 33.88 / 8.08 |

[Послушать все 36 записей](https://timoncool.github.io/ACE-Music-Flash-Benchmark/)

## Перенос библиотеки

Откройте **Медиатека → Импорт → Библиотека ACE-Step или MiniMax**. Выберите найденную библиотеку ACE-Step Studio или MiniMax Music3 Studio либо нажмите **Выбрать папку старой студии**. Проверьте содержимое и свободное место, затем нажмите **Скопировать библиотеку в YuE2**. Исходная библиотека остаётся на месте.

[Как начать](https://timoncool.github.io/YuE2-Studio/ru.html#start) · [Что умеет](https://timoncool.github.io/YuE2-Studio/ru.html#features) · [Замеры производительности](https://timoncool.github.io/YuE2-Studio/ru.html#speed) · [Скриншоты](https://timoncool.github.io/YuE2-Studio/ru.html#screenshots) · [Примеры](https://timoncool.github.io/YuE2-Studio/ru.html#listen)

[Установка и миграция (англ.)](guides/en/getting-started.md) · [Создание музыки (англ.)](guides/en/creating-music.md) · [Модели и движки (англ.)](guides/en/models-and-runtimes.md) · [MCP и разработка (англ.)](guides/en/automation-and-development.md) · [Скриншоты и примеры (англ.)](guides/en/showcase.md) · [Сообщество (англ.)](guides/en/community.md)

[Лицензии моделей (англ.)](README.md#model-licenses)

[![Движки YuE2, MiniMax Music3, ACE-Step, HOT-Step и audio.cpp (интерфейс на английском)](docs/screenshots/en-18-music-engines.webp)](https://timoncool.github.io/YuE2-Studio/ru.html#screenshots)
