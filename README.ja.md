<img src="docs/logo.png" alt="" width="112" height="112" />

# Ultimate Music Studio (UMS)

*All models. All engines. One studio.* · **ex YuE2 Studio**

[English](README.md) · [Русский](README.ru.md) · [中文](README.zh.md) · **日本語** · [한국어](README.ko.md) · [Português](README.pt.md) · [Magyar](README.hu.md)

YuE2、ACE Music V1 Flash、ACE-Step、MiniMax をひとつの音楽スタジオで。曲とプレイリストを取り込み、テイクを聴き比べ、RVC で別の歌声を試せます。

[Ultimate Music Studio をダウンロード](https://github.com/timoncool/YuE2-Studio/releases/latest) · [プロジェクトサイト](https://timoncool.github.io/YuE2-Studio/ja.html) · [プロジェクトを支援](DONATE.ja.md)

## 最初の曲を作る

Windows x64 にはインストーラーとポータブル ZIP、Linux x86-64 には DEB と AppImage、Apple Silicon 搭載 Mac には DMG を用意しています。初回起動時に、選択したモデルに必要なコンポーネントと重みをインストールします。

### ACE Music V1 Flash

作成画面で ACE Music V1 Flash を選びます。まずは acemusic.cpp で低 VRAM 設定を自動にします。10 種類のプリセットのうち、必要なのは 1 つだけです。HOT-Step-CPP や audio.cpp も使えます。

曲の長さは既定で自動です。おおよその長さや上限も指定できます。

HOT-Step-CPP と対応する NVIDIA CUDA GPU があれば、[自分の録音で Flash LoRA を学習](guides/en/creating-music.md#hot-step-flash-lora)できます。

まずは 30 秒で試します。スタイルに「シンセポップ、108 BPM、温かいベース、澄んだ鍵盤」と入力し、[Verse] と [Chorus] の下に歌詞を書きます。インストなら歌詞は空欄にします。

ABC をオンにすると先に楽譜を作り、オフなら直接音楽を生成します。ABC 入力に対応したプロファイルでは、楽譜欄に自作の ABC を貼り付けられます。以前の曲を Flash で試すには、プロンプトを再利用し、モデルを切り替えて新しい曲を作成します。再レンダリングでは元のエンジンが使われます。

HOT-Step-CPP では、歌声や楽器の細かな表現を重視するなら **King Balance**、さまざまなアレンジを試すなら **King Diverse** を選べます。どちらも Flash の言語モデルを調整したもので、Q4_K_M、Q8_0、BF16 の各形式があります。どちらも LoRA に対応しています。ABC 楽譜の自動生成は初期設定ではオフです。オンにするか、自分の楽譜を入力できます。

6.0 では YuE2 用 Ruach FTW 4.6B v1 と v2、歌詞の全画面編集、ダイナミクス・周波数バランス・ステレオ幅のローカル分析も追加しました。 [Flash ガイド（英語）](guides/en/creating-music.md#ace-music-v1-flash)

**作成** を開き、ACE Music V1 Flash とインストール済みのプロファイルを選びます。スタイルと歌詞を入力するか、サンプルを読み込みます。**作成** を押すと、完成した曲を **ライブラリ** で再生できます。

## ライブラリを移行する

**ライブラリ → インポート → ACE-Step または MiniMax のライブラリ** を開きます。検出された ACE-Step Studio または MiniMax Music3 Studio のライブラリを選ぶか、**以前の Studio のフォルダーを選択** を押します。プレビューと必要な空き容量を確認し、**YuE2 にライブラリをコピー** を押します。元のライブラリはそのまま残ります。

[はじめかた](https://timoncool.github.io/YuE2-Studio/ja.html#start) · [できること](https://timoncool.github.io/YuE2-Studio/ja.html#features) · [性能ベンチマーク](https://timoncool.github.io/YuE2-Studio/ja.html#speed) · [スクリーンショット](https://timoncool.github.io/YuE2-Studio/ja.html#screenshots) · [サンプル](https://timoncool.github.io/YuE2-Studio/ja.html#listen)

[インストールと移行 (英語)](guides/en/getting-started.md) · [曲を作る (英語)](guides/en/creating-music.md) · [モデルと実行環境 (英語)](guides/en/models-and-runtimes.md) · [MCP と開発 (英語)](guides/en/automation-and-development.md) · [画面・試聴 (英語)](guides/en/showcase.md) · [コミュニティ (英語)](guides/en/community.md)

[モデルのライセンス（英語）](README.md#model-licenses)

[![YuE2、MiniMax Music3、ACE-Step、HOT-Step、audio.cpp のエンジン（英語インターフェース）](docs/screenshots/en-18-music-engines.webp)](https://timoncool.github.io/YuE2-Studio/ja.html#screenshots)
