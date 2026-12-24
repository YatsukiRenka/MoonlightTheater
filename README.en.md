![Moonlight Theater banner](assets/banner.webp)

[中文](README.md) · **English** · [日本語](README.ja.md)

# Moonlight Theater

Moonlight Theater generates art prompts for original characters. Draw a random set of character settings, lock the details you like, and reroll the hairstyle, outfit, palette, or pose individually. When you're happy with the result, copy the prompt in the current page language and use it in your usual art tool, or connect your own API to generate images directly on the page.

**Use online at <https://yatsukirenka.github.io/MoonlightTheater/>**

The entire app runs as a static website with no backend. Generating prompts requires no API key. Your data is stored in your browser.

## Get started in three steps

1. In “Studio”, click “Draw” to get a set of character settings.
2. Lock the settings you want to keep. Reroll the others individually or edit them by hand.
3. Click “Generate” to get the full prompt, then copy it to use it.

## Features

- **Character settings** cover 26 rows, including palette, face, hair, outfit, accessories, scene, and a separate proportions row. You can lock or reroll settings, choose values from a list, or enter them by hand.
- **Library** comes with 387 entries, 105 palettes, 16 art styles, and 8 presentation formats. You can add, delete, or edit items, adjust weights, and import or export the library.
- **Three languages** are available (中文, English, and 日本語). Prompts follow the page language.
- **Images** lets you generate images on the page with OpenAI, Gemini, xAI (Grok Imagine), MiniMax, Volcengine Ark (Seedream, experimental), Alibaba Cloud Model Studio (DashScope), NovelAI, or a custom endpoint.
- **Reference Images and Inpainting** lets you draw the same character from reference images and repaint only the area you brush over.
- **AI Autofill** lets a model fill in your character settings from an image or a one-sentence description.
- **Sharing** lets you share an image from the viewer or send a link to its character settings.
- **History** stores prompts and images separately. You can search, rate, manage in bulk, export, and import them, and download multiple images as a ZIP.
- **Cloud gallery and backups** are optional. You can store encrypted images in your own Google Drive and list, restore, or permanently delete Drive backups.
- **Tools · Denoise** removes the fish-scale texture and fragmented shading GPT image models leave in anime-style pictures, without redrawing them. It runs on your own GPU in the browser (WebGPU required), and images are not uploaded.

## Run locally

Download or clone the repository. With Python 3 installed, run this command in the directory containing `index.html`.

```bash
python -c "import http.server as s; s.SimpleHTTPRequestHandler.extensions_map['.mjs'] = 'text/javascript'; s.test(HandlerClass=s.SimpleHTTPRequestHandler, port=8000, bind='127.0.0.1')"
```

Then open <http://127.0.0.1:8000>. Windows may treat `.mjs` files as plain text. The command above handles this.

## Documentation

See the [Wiki](https://github.com/YatsukiRenka/MoonlightTheater/wiki/English) for details.

| Topic | Page |
| --- | --- |
| Studio, locking and drawing, seeds, and the moon | [User Guide](https://github.com/YatsukiRenka/MoonlightTheater/wiki/User-Guide) |
| Entries, weights, generation rules, imports and exports, and library file formats | [Library](https://github.com/YatsukiRenka/MoonlightTheater/wiki/Library) |
| API settings, differences between models, custom gateways, and cost display | [Image Generation](https://github.com/YatsukiRenka/MoonlightTheater/wiki/Image-Generation) |
| Reference images, painting masks, and what to repaint | [Reference Images and Inpainting](https://github.com/YatsukiRenka/MoonlightTheater/wiki/Reference-Images-and-Inpainting) |
| Design API and filling in settings from an image or text | [AI Autofill](https://github.com/YatsukiRenka/MoonlightTheater/wiki/AI-Autofill) |
| History, deletion and bulk management, backups, and the Cloud gallery | [History and Backup](https://github.com/YatsukiRenka/MoonlightTheater/wiki/History-and-Backup) |
| How to use the denoise tool, presets and browser requirements | [Tools](https://github.com/YatsukiRenka/MoonlightTheater/wiki/Tools) |
| Where data is stored and where it is sent | [Privacy and Security](https://github.com/YatsukiRenka/MoonlightTheater/wiki/Privacy-and-Security) |
| Directory structure, tests, builds, GitHub Pages, and browser support | [Development and Deployment](https://github.com/YatsukiRenka/MoonlightTheater/wiki/Development-and-Deployment) |

The site also has a [Privacy Policy](https://yatsukirenka.github.io/MoonlightTheater/privacy.html), with details about anonymous GoatCounter page statistics, and [Terms of Service](https://yatsukirenka.github.io/MoonlightTheater/terms.html).

## Special thanks

- The method behind Tools → Denoise comes from [gpt-anime-denoise](https://github.com/CXP-2024/gpt-anime-denoise) by CXP-2024 (Bilibili: [hihihihi202](https://space.bilibili.com/3546568969947566)). The browser implementation is adapted from [GPT-anime-denoise-web](https://github.com/hhxki/GPT-anime-denoise-web), the WebGPU port by [@hhxki](https://github.com/hhxki). Both are MIT licensed.
- Super-resolution model [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) (Xintao Wang et al., BSD-3-Clause); inference engine ONNX Runtime Web (Microsoft, MIT).

Third-party files and licences are listed in [`vendor/`](vendor/README.md).

## Open-source license

Copyright © 2026 Yatsuki Renka

This project is licensed under the [GNU Affero General Public License v3.0 only](LICENSE) (AGPL-3.0-only). Contact the author on [GitHub](https://github.com/YatsukiRenka) to discuss separate closed-source licensing.

The site uses subsets of Noto Serif SC and Cormorant Garamond, licensed under the SIL Open Font License 1.1. See `assets/fonts/` for the license and details on the subsets. Some palettes come from a dataset based on Sanzo Wada's *A Dictionary of Color Combinations*. See `library/` for the source and license.

The [request to Anthropic](ANTHROPIC.md) is voluntary and leaves the license terms unchanged.
