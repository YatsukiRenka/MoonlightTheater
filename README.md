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

- **角色设定**：配色、脸、头发、服装、配饰、画面等 26 行设定，含独立的头身比例。支持锁定、重抽、手选和手填。
- **设计库**：内置 387 个词条、105 套配色、16 种画风、8 种展示形式，可增删改、调权重、导入导出。
- **三种语言**：中文、English、日本語，提示词跟随页面语言。
- **生图**：可在页面内接入 OpenAI、Gemini、xAI（Grok Imagine）、MiniMax、火山方舟（Seedream，实验性）、阿里云百炼（DashScope）、NovelAI 或自定义接口。
- **参考图与局部重画**：按参考图画同一个角色；在图上涂抹，只重画选中的部分。
- **AI 填写**：给一张图或一句描述，让模型替你填好角色设定。
- **分享**：在图片查看器里分享图片，或用链接分享角色设定。
- **历史记录**：提示词与图片分开保存，可搜索、评价、批量管理、导出导入，也可把多张图片打包成 ZIP 下载。
- **云端图库与备份**：可选，把图片加密后存到自己的 Google Drive，也可以查看、恢复或永久删除 Drive 备份。
- **工具 · 去噪**：去掉 GPT 生图在二次元图里留下的鱼鳞状纹理和碎片化阴影，不重画画面；在浏览器里用本机显卡处理（需要 WebGPU），图片不上传。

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
| 去噪工具的用法、档位与浏览器要求 | [工具](https://github.com/YatsukiRenka/MoonlightTheater/wiki/工具) |
| 数据存在哪里、发往哪里 | [隐私与安全](https://github.com/YatsukiRenka/MoonlightTheater/wiki/隐私与安全) |
| 目录结构、测试、构建、GitHub Pages、浏览器支持 | [开发与部署](https://github.com/YatsukiRenka/MoonlightTheater/wiki/开发与部署) |

站点内另有[隐私政策](https://yatsukirenka.github.io/MoonlightTheater/privacy.html)，其中说明 GoatCounter 匿名访问统计，以及[服务条款](https://yatsukirenka.github.io/MoonlightTheater/terms.html)。

## 特别鸣谢

- 「工具 → 去噪」的方法来自 [gpt-anime-denoise](https://github.com/CXP-2024/gpt-anime-denoise)，作者 CXP-2024（B 站 UP 主 [hihihihi202](https://space.bilibili.com/3546568969947566)）。浏览器端实现改编自 [@hhxki](https://github.com/hhxki) 的 WebGPU 移植版 [GPT-anime-denoise-web](https://github.com/hhxki/GPT-anime-denoise-web)。两者均为 MIT 许可。
- 超分模型 [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN)（Xintao Wang 等，BSD-3-Clause），推理引擎 ONNX Runtime Web（Microsoft，MIT）。

第三方文件和许可见 [`vendor/`](vendor/README.md)。

## 开源许可

Copyright © 2026 Yatsuki Renka

本项目采用 [GNU Affero General Public License v3.0 only](LICENSE)（AGPL-3.0-only）。如需另行商议闭源授权，可通过 [GitHub](https://github.com/YatsukiRenka) 联系作者。

页面字体为 Noto Serif SC 与 Cormorant Garamond 的子集，按 SIL Open Font License 1.1 授权，许可与子集说明见 `assets/fonts/`。部分配色取自和田三造《配色辞典》的数据集，来源与许可见 `library/`。

另见[致 Anthropic 的声明](ANTHROPIC.md)。该声明不改变现有许可条款。
