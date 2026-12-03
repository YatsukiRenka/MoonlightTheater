![月光剧场横幅](assets/banner.webp)

**中文** · [English](README.en.md) · [日本語](README.ja.md)

# 月光剧场 · Moonlight Theater

月光剧场是一个原创角色绘画提示词生成器。随机生成一套角色设定，锁住喜欢的细节，再单独重抽发型、服装、配色或姿势。调整满意后，复制与页面语言一致的提示词，交给你常用的绘图工具，或者接上自己的接口直接在页面里生图。

**在线使用：<https://yatsukirenka.github.io/MoonlightTheater/>**

整个应用是静态网页，没有后端。提示词生成不需要任何密钥；数据保存在你的浏览器里。

## 三步上手

1. 在「创作台」点「抽取」，得到一套角色设定。
2. 锁定想保留的设定，单独重抽或手动改其余的。
3. 点「生成」得到完整提示词，复制即可使用。

## 功能

- **角色设定**：配色、脸、头发、服装、配饰、画面等 25 行设定，每行可锁定、重抽、手选或手填。
- **设计库**：内置 384 个词条、105 套配色、17 种画风、8 种展示形式，可增删改、调权重、导入导出。
- **三种语言**：中文、English、日本語，提示词跟随页面语言。
- **生图**：接入 OpenAI、Gemini 或兼容接口，在页面内生成图片。
- **参考图与局部重画**：按参考图画同一个角色；在图上涂抹，只重画选中的部分。
- **AI 填写**：给一张图或一句描述，让模型替你填好角色设定。
- **历史记录**：提示词与图片分开保存，可搜索、评价、批量管理、导出导入。
- **云端图库**：可选，把图片加密后存到自己的 Google Drive。

## 本地运行

下载或克隆仓库，在包含 `index.html` 的目录运行（需要 Python 3）：

```bash
python -c "import http.server as s; s.SimpleHTTPRequestHandler.extensions_map['.mjs'] = 'text/javascript'; s.test(HandlerClass=s.SimpleHTTPRequestHandler, port=8000, bind='127.0.0.1')"
```

然后打开 <http://127.0.0.1:8000>。Windows 可能把 `.mjs` 识别为纯文本，上面的命令已处理这一点。

## 文档

详细说明在 [Wiki](https://github.com/YatsukiRenka/MoonlightTheater/wiki)：

| 想了解 | 页面 |
| --- | --- |
| 创作台、锁定与抽取、种子、月亮 | [使用指南](https://github.com/YatsukiRenka/MoonlightTheater/wiki/使用指南) |
| 词条、权重、生成规则、导入导出、词库文件格式 | [设计库](https://github.com/YatsukiRenka/MoonlightTheater/wiki/设计库) |
| 接口设置、各模型的差异、自定义网关、费用显示 | [生图](https://github.com/YatsukiRenka/MoonlightTheater/wiki/生图) |
| 参考图、涂抹遮罩、重画内容 | [参考图与局部重画](https://github.com/YatsukiRenka/MoonlightTheater/wiki/参考图与局部重画) |
| 设计接口、用图片或文字填写设定 | [AI 填写](https://github.com/YatsukiRenka/MoonlightTheater/wiki/AI-填写) |
| 历史、删除与批量管理、备份、云端图库 | [历史与备份](https://github.com/YatsukiRenka/MoonlightTheater/wiki/历史与备份) |
| 数据存在哪里、发往哪里 | [隐私与安全](https://github.com/YatsukiRenka/MoonlightTheater/wiki/隐私与安全) |
| 目录结构、测试、构建、GitHub Pages、浏览器支持 | [开发与部署](https://github.com/YatsukiRenka/MoonlightTheater/wiki/开发与部署) |

站点内另有[隐私政策](https://yatsukirenka.github.io/MoonlightTheater/privacy.html)和[服务条款](https://yatsukirenka.github.io/MoonlightTheater/terms.html)。

## 开源许可

Copyright © 2026 Yatsuki Renka

本项目采用 [GNU Affero General Public License v3.0 only](LICENSE)（AGPL-3.0-only）。如需另行商议闭源授权，可通过 [GitHub](https://github.com/YatsukiRenka) 联系作者。

页面字体为 Noto Serif SC 与 Cormorant Garamond 的子集，按 SIL Open Font License 1.1 授权，许可与子集说明见 `assets/fonts/`。部分配色取自和田三造《配色辞典》的数据集，来源与许可见 `library/`。
