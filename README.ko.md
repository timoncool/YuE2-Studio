<img src="docs/logo.png" alt="" width="112" height="112" />

# Ultimate Music Studio (UMS)

*All models. All engines. One studio.* · **ex YuE2 Studio**

[English](README.md) · [Русский](README.ru.md) · [中文](README.zh.md) · [日本語](README.ja.md) · **한국어** · [Português](README.pt.md) · [Magyar](README.hu.md)

YuE2, ACE Music V1 Flash, ACE-Step, MiniMax로 한 스튜디오에서 음악을 만드세요. 곡과 플레이리스트를 가져오고, 테이크를 비교하고, RVC로 다른 목소리를 들어 볼 수 있습니다.

[Ultimate Music Studio 다운로드](https://github.com/timoncool/YuE2-Studio/releases/latest) · [프로젝트 사이트](https://timoncool.github.io/YuE2-Studio/ko.html) · [프로젝트 후원](DONATE.ko.md)

## 첫 곡 만들기

Windows x64용 설치 프로그램과 포터블 ZIP, Linux x86-64용 DEB와 AppImage, Apple Silicon Mac용 DMG를 제공합니다. 처음 실행할 때 선택한 모델에 필요한 구성 요소와 가중치를 설치하세요.

### ACE Music V1 Flash

만들기 화면에서 ACE Music V1 Flash를 선택하세요. 처음에는 acemusic.cpp와 저용량 VRAM 자동 설정을 권장합니다. 프리셋 10개 중 하나만 설치하면 됩니다. HOT-Step-CPP이나 audio.cpp도 선택할 수 있습니다.

기본 설정에서는 모델이 곡을 마칠 시점을 정합니다. 대략적인 길이나 최대 길이를 직접 정할 수도 있습니다.

HOT-Step-CPP와 CUDA를 지원하는 호환 NVIDIA GPU가 있으면 [직접 녹음한 음악으로 Flash LoRA를 학습](guides/en/creating-music.md#hot-step-flash-lora)할 수 있습니다.

먼저 30초로 설정하세요. 스타일에 “신스팝, 108 BPM, 따뜻한 베이스, 맑은 건반”을 입력하고 [Verse]와 [Chorus] 아래에 가사를 적으세요. 연주곡은 가사를 비워 두세요.

ABC를 켜면 악보부터 만들고 끄면 곧바로 음악을 생성합니다. ABC 입력을 지원하는 프로필에서는 악보 입력란에 직접 만든 ABC를 붙여 넣으세요. 기존 곡을 Flash로 만들려면 프롬프트를 재사용하고 모델을 바꿔 새 곡을 생성하세요. 다시 렌더링하면 기존 엔진이 사용됩니다.

HOT-Step-CPP에서 목소리와 악기 소리의 섬세한 표현을 원하면 **King Balance**를, 다양한 편곡을 시도하려면 **King Diverse**를 선택하세요. 두 모델 모두 Flash 언어 모델을 미세 조정한 버전으로 Q4_K_M, Q8_0, BF16 형식을 지원합니다. 두 모델 모두 LoRA를 지원합니다. ABC 악보 자동 생성은 기본적으로 꺼져 있습니다. 직접 켜거나 자신의 악보를 입력할 수 있습니다.

6.0에는 YuE2용 Ruach FTW 4.6B v1과 v2, 전체 화면 가사 편집, 다이내믹스와 주파수 균형, 스테레오 폭의 로컬 분석도 추가되었습니다. [Flash 가이드(영어)](guides/en/creating-music.md#ace-music-v1-flash)

**생성** 화면에서 ACE Music V1 Flash와 설치된 모델 프로필을 선택하세요. 스타일과 가사를 입력하거나 예제를 불러오세요. **생성**을 누른 뒤 **라이브러리**에서 완성된 곡을 재생할 수 있습니다.

## 라이브러리 이전

**라이브러리 → 가져오기 → ACE-Step 또는 MiniMax 라이브러리**를 여세요. 찾은 ACE-Step Studio 또는 MiniMax Music3 Studio 라이브러리를 선택하거나 **이전 Studio 폴더 선택**을 누르세요. 미리 보기와 필요한 공간을 확인한 뒤 **YuE2로 라이브러리 복사**를 누르세요. 원본 라이브러리는 그대로 유지됩니다.

[시작하기](https://timoncool.github.io/YuE2-Studio/ko.html#start) · [기능](https://timoncool.github.io/YuE2-Studio/ko.html#features) · [성능 벤치마크](https://timoncool.github.io/YuE2-Studio/ko.html#speed) · [스크린샷](https://timoncool.github.io/YuE2-Studio/ko.html#screenshots) · [샘플](https://timoncool.github.io/YuE2-Studio/ko.html#listen)

[설치 및 이전 (영어)](guides/en/getting-started.md) · [음악 만들기 (영어)](guides/en/creating-music.md) · [모델 및 런타임 (영어)](guides/en/models-and-runtimes.md) · [MCP 및 개발 (영어)](guides/en/automation-and-development.md) · [스크린샷과 샘플 (영어)](guides/en/showcase.md) · [커뮤니티 (영어)](guides/en/community.md)

[모델 라이선스 (영어)](README.md#model-licenses)

[![YuE2, MiniMax Music3, ACE-Step, HOT-Step, audio.cpp 엔진 (영어 인터페이스)](docs/screenshots/en-18-music-engines.webp)](https://timoncool.github.io/YuE2-Studio/ko.html#screenshots)
