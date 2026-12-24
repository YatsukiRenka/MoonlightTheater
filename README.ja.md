![月光劇場のバナー](assets/banner.webp)

[中文](README.md) · [English](README.en.md) · **日本語**

# 月光劇場 · Moonlight Theater

月光劇場は、オリジナルキャラクターの作画プロンプトを生成するツールです。キャラクター設定をランダムに一式生成し、気に入った設定をロックしてから、髪型、衣装、配色、ポーズを個別に再抽選できます。好みの仕上がりになったら、ページと同じ言語のプロンプトをコピーして普段お使いの作画ツールで使えます。ご自身のエンドポイントに接続して、ページ内で直接画像を生成することもできます。

**オンライン版** <https://yatsukirenka.github.io/MoonlightTheater/>

アプリ全体がバックエンドのない静的なウェブページです。プロンプトの生成にキーは一切不要です。データはお使いのブラウザーに保存されます。

## はじめの 3 ステップ

1. 「スタジオ」で「抽選」をクリックすると、キャラクター設定が一式生成されます。
2. 残したい設定をロックし、残りの設定は個別に再抽選するか、手動で変更します。
3. 「生成」をクリックすると、完成したプロンプトが表示されます。コピーしてお使いください。

## 機能

- **キャラクター設定**には、配色、顔、髪、衣装、アクセサリー、画面など 26 行の設定があり、頭身は独立した項目です。設定のロック、再抽選、候補からの選択、手入力ができます。
- **ライブラリ**には、387 件の項目、105 種類の配色、16 種類の画風、8 種類の構図が収録されています。項目の追加、削除、編集、重みの調整、読み込み、書き出しができます。
- **3 言語対応**で、中文、English、日本語から選べます。プロンプトはページと同じ言語で生成されます。
- **画像**では、OpenAI、Gemini、xAI（Grok Imagine）、MiniMax、Volcengine Ark（Seedream、試験的対応）、Alibaba Cloud Model Studio（DashScope）、NovelAI、またはカスタムエンドポイントに接続して、ページ内で画像を生成できます。
- **参照画像と部分再描画**では、参照画像をもとに同じキャラクターを描けます。画像を塗って範囲を指定し、その部分だけを描き直せます。
- **AI 自動入力**では、画像を 1 枚または説明を 1 文渡すと、モデルがキャラクター設定を入力します。
- **共有**では、画像ビューアーから画像を共有したり、リンクでキャラクター設定を渡したりできます。
- **履歴**には、プロンプトと画像が別々に保存されます。検索、評価、一括管理、書き出し、読み込みに対応し、複数の画像をまとめて ZIP でダウンロードできます。
- **クラウドギャラリーとバックアップ**は任意です。ご自身の Google Drive に画像を暗号化して保存でき、Drive のバックアップは一覧表示、復元、完全削除ができます。
- **ツール · ノイズ除去**では、GPT の画像生成がアニメ調の画像に残すうろこ状の模様や断片的な陰影を、描き直さずに取り除けます。ブラウザーで端末の GPU を使って処理し（WebGPU が必要です）、画像はアップロードされません。

## ローカルでの実行

リポジトリをダウンロードまたはクローンし、`index.html` のあるディレクトリで次のコマンドを実行します。Python 3 が必要です。

```bash
python -c "import http.server as s; s.SimpleHTTPRequestHandler.extensions_map['.mjs'] = 'text/javascript'; s.test(HandlerClass=s.SimpleHTTPRequestHandler, port=8000, bind='127.0.0.1')"
```

続いて <http://127.0.0.1:8000> を開きます。Windows では `.mjs` がプレーンテキストとして認識されることがあります。上のコマンドはこの問題に対応しています。

## ドキュメント

詳しくは [Wiki](https://github.com/YatsukiRenka/MoonlightTheater/wiki/日本語) をご覧ください。

| 内容 | ページ |
| --- | --- |
| スタジオ、ロックと抽選、シード、月 | [使い方ガイド](https://github.com/YatsukiRenka/MoonlightTheater/wiki/使い方ガイド) |
| 項目、重み、生成ルール、読み込みと書き出し、ライブラリファイルの形式 | [ライブラリ](https://github.com/YatsukiRenka/MoonlightTheater/wiki/ライブラリ) |
| エンドポイントの設定、モデルごとの違い、カスタムゲートウェイ、費用の表示 | [画像生成](https://github.com/YatsukiRenka/MoonlightTheater/wiki/画像生成) |
| 参照画像、描画マスク、描き直す内容 | [参照画像と部分再描画](https://github.com/YatsukiRenka/MoonlightTheater/wiki/参照画像と部分再描画) |
| デザイン API、画像やテキストを使った設定の入力 | [AI 自動入力](https://github.com/YatsukiRenka/MoonlightTheater/wiki/AI-自動入力) |
| 履歴、削除と一括管理、バックアップ、クラウドギャラリー | [履歴とバックアップ](https://github.com/YatsukiRenka/MoonlightTheater/wiki/履歴とバックアップ) |
| ノイズ除去ツールの使い方、強さの設定、ブラウザーの要件 | [ツール](https://github.com/YatsukiRenka/MoonlightTheater/wiki/ツール) |
| データの保存先と送信先 | [プライバシーとセキュリティ](https://github.com/YatsukiRenka/MoonlightTheater/wiki/プライバシーとセキュリティ) |
| ディレクトリ構成、テスト、ビルド、GitHub Pages、ブラウザー対応 | [開発とデプロイ](https://github.com/YatsukiRenka/MoonlightTheater/wiki/開発とデプロイ) |

サイト内には、GoatCounter による匿名アクセス統計の説明を含む[プライバシーポリシー](https://yatsukirenka.github.io/MoonlightTheater/privacy.html)と[利用規約](https://yatsukirenka.github.io/MoonlightTheater/terms.html)もあります。

## 謝辞

- 「ツール → ノイズ除去」の手法は、CXP-2024（bilibili: [hihihihi202](https://space.bilibili.com/3546568969947566)）による [gpt-anime-denoise](https://github.com/CXP-2024/gpt-anime-denoise) に基づいています。ブラウザー版の実装は、[@hhxki](https://github.com/hhxki) による WebGPU 移植版 [GPT-anime-denoise-web](https://github.com/hhxki/GPT-anime-denoise-web) を改変したものです。どちらも MIT ライセンスです。
- 超解像モデル [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN)（Xintao Wang ほか、BSD-3-Clause）、推論エンジン ONNX Runtime Web（Microsoft、MIT）。

サードパーティのファイルとライセンスは [`vendor/`](vendor/README.md) を参照してください。

## オープンソースライセンス

Copyright © 2026 Yatsuki Renka

本プロジェクトには [GNU Affero General Public License v3.0 only](LICENSE)（AGPL-3.0-only）が適用されます。クローズドソースでの利用許諾について個別に相談する場合は、[GitHub](https://github.com/YatsukiRenka) から作者にご連絡ください。

ページで使用するフォントは Noto Serif SC と Cormorant Garamond のサブセットです。SIL Open Font License 1.1 に基づいて提供されており、ライセンスとサブセットの説明は `assets/fonts/` をご覧ください。一部の配色は和田三造『配色辞典』のデータセットに由来します。出典とライセンスは `library/` をご覧ください。

[Anthropic へのお願い](ANTHROPIC.md)は任意の協力を求めるもので、ライセンス条件に変更はありません。
