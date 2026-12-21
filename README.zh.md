<img src="docs/logo.png" alt="" width="112" height="112" />

# Ultimate Music Studio (UMS)

*All models. All engines. One studio.* · **ex YuE2 Studio**

[English](README.md) · [Русский](README.ru.md) · **中文** · [日本語](README.ja.md) · [한국어](README.ko.md) · [Português](README.pt.md) · [Magyar](README.hu.md)

在同一款音乐工作室中使用 YuE2、ACE Music V1 Flash、ACE-Step 和 MiniMax。导入曲目和播放列表，比较不同版本，并通过 RVC 尝试其他音色。

[下载 Ultimate Music Studio](https://github.com/timoncool/YuE2-Studio/releases/latest) · [项目网站](https://timoncool.github.io/YuE2-Studio/zh.html) · [支持项目](DONATE.zh.md)

## 制作第一首歌

Windows x64 提供安装程序和便携 ZIP，Linux x86-64 提供 DEB 和 AppImage，Apple Silicon Mac 提供 DMG。首次启动时，安装所选模型需要的组件和权重。

### ACE Music V1 Flash

在创作页面选择 ACE Music V1 Flash。建议先用 acemusic.cpp，低显存模式保持自动。十个预设只需安装一个，也可改用 HOT-Step-CPP 或 audio.cpp。

默认由模型决定何时结束歌曲。也可以指定大致时长或设置时长上限。

使用 HOT-Step-CPP 和兼容的 NVIDIA CUDA 显卡，可[用自己的录音训练 Flash LoRA](guides/en/creating-music.md#hot-step-flash-lora)。

先试做 30 秒。在风格栏输入“合成器流行乐，108 BPM，温暖的贝斯，清亮的键盘”。把歌词写在 [Verse] 和 [Chorus] 下方。纯音乐请留空歌词。

开启 ABC 会先生成乐谱，关闭则直接生成音乐。如果当前配置支持 ABC 输入，可以将自己的 ABC 乐谱粘贴到乐谱栏。想用 Flash 重做旧歌，请复用提示词，切换模型后创建新版本。重新渲染仍使用原引擎。

在 HOT-Step-CPP 中，想突出人声和乐器的细节，可以试试 **King Balance**；想尝试更多编曲变化，可以选择 **King Diverse**。这两个版本都由 Flash 语言模型微调而来，分别提供 Q4_K_M、Q8_0 和 BF16 格式。两个版本都支持 LoRA。默认关闭 ABC 乐谱自动生成，你可以手动开启，也可以输入自己的乐谱。

6.0 还新增了 YuE2 的 Ruach FTW 4.6B v1 和 v2、全屏歌词编辑，以及本地动态、频率平衡和立体声宽度分析。 [Flash 指南（英文）](guides/en/creating-music.md#ace-music-v1-flash)

打开 **创作**，选择 ACE Music V1 Flash 和已安装的模型配置，输入风格和歌词，或载入示例。点击 **创作**，然后在 **音乐库** 中播放成品。

## 迁移曲库

打开 **音乐库 → 导入 → ACE-Step 或 MiniMax 曲库**。选择已找到的 ACE-Step Studio 或 MiniMax Music3 Studio 曲库，或点击 **选择旧版 Studio 文件夹**。检查预览和所需空间后，点击 **将曲库复制到 YuE2**。原曲库仍保留在原处。

[开始使用](https://timoncool.github.io/YuE2-Studio/zh.html#start) · [功能](https://timoncool.github.io/YuE2-Studio/zh.html#features) · [性能实测](https://timoncool.github.io/YuE2-Studio/zh.html#speed) · [截图](https://timoncool.github.io/YuE2-Studio/zh.html#screenshots) · [示例](https://timoncool.github.io/YuE2-Studio/zh.html#listen)

[安装与迁移 (英文)](guides/en/getting-started.md) · [创作音乐 (英文)](guides/en/creating-music.md) · [模型与运行时 (英文)](guides/en/models-and-runtimes.md) · [MCP 与开发 (英文)](guides/en/automation-and-development.md) · [截图与试听 (英文)](guides/en/showcase.md) · [社区 (英文)](guides/en/community.md)

[模型许可证（英文）](README.md#model-licenses)

[![YuE2、MiniMax Music3、ACE-Step、HOT-Step 和 audio.cpp 引擎（英文界面）](docs/screenshots/en-18-music-engines.webp)](https://timoncool.github.io/YuE2-Studio/zh.html#screenshots)
