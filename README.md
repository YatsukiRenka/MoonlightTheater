![月光剧场横幅](assets/banner.webp)

# 月光剧场 · Moonlight Theater

月光剧场是一个原创角色绘画提示词生成器。随机生成一套角色设定，锁住喜欢的细节，再单独重抽发型、服装、配色或姿势。调整满意后，复制与页面语言一致的提示词，就能交给你常用的绘图工具。

## 使用

1. 在「创作台」点击月亮下方的「抽取」，一次重抽所有未锁定的设定。抽取本身不会写入提示词历史。
2. 在星历表锁定要保留的设定，单独重抽某一项，或点击当前取值手动输入或选择素材。肤色、背景与场景、风格分支、绘制画风和展示形式也在表中。新输入按字段去重后存入设计库。英文可以选填。未提供对应语言文本时，提示词按页面语言回退到可用译文或原文。
3. 在目录编号旁点击「生成」，打开「完整提示词」并记入历史。可以直接编辑、复制或评价提示词，也可以用 » 收起。提示词跟随页面语言，中文、英文和日文页面分别生成对应语言的提示词。

创作台分为月亮、设定和提示词三栏。收起提示词时，前两栏按 4∶6 分配空间。展开时，三栏按 2∶4∶4 分配空间。设定列表和提示词正文各自滚动，页眉和页脚保持可见。窗口小于 1440 × 900 时整页等比缩小，最多缩到 75%，桌面布局最低为 960 × 540。窗口宽度小于 960 时改用移动布局：月亮收进顶部一栏，设定列表在其下滚动，提示词和生图各占一整页，其余页面单列滚动。页眉提供导航、深浅主题和语言切换（中文、English、日本語），页脚提供创作台的图例和快捷键。

四页共用同一块放大到整页的星盘。月亮位于盘面的天顶，等高圈围绕着它，外缘的刻度环比页面大，只在一角露出。切换页面或展开提示词时，整块星盘随月亮转动和移动，黄道环按固定比例反向转动。静止时月亮外圈的刻度和黄道环缓慢转动，月面与设定星保持原位。悬停或聚焦设定可在读数处查看对应角度，指针会停在最后一颗指向的设定星，直到抽取后重新指向光源。

月亮始终绘制固定的月球近侧。种子决定月相、−40° 至 +40° 的明暗交界线倾角和晕染位置，配色决定墨色。画风只影响角色设定和提示词。抽取后，月亮经历一次朔望。单独重抽配色会重新晕染月亮，已有提示词会随改动更新。浏览器不支持 WebGL2 时使用 Canvas 2D 或 SVG 月亮。开启减少动态效果时，星盘静止，月相直接切换。

在「素材与规则」可添加、编辑、删除素材和调整抽取权重，也可在「生成规则」中调整探索度、可选设定概率和历史相似度阈值。导出的设计库 JSON 包含手动条目。导入时选择合并或替换。合并时新增素材并保留同 ID 的本地条目及权重，手动条目按字段去重，当前角色、偏好和锁定项保留。替换时以文件中的素材、配置和手动条目为准，并生成新角色。

「历史记录」分为「提示词」和「生图」，可以搜索记录或按评价筛选，也可进入「管理」批量处理。提示词可恢复角色和编辑文本，恢复后生成使用当前设计库。在创作台点击目录编号可输入种子。若种子已有记录且原始角色符合当前所有锁定值，就重现原始角色。其他情况按当前设计库、设置和锁定值生成，跳过历史相似度检查。两种情况都保留当前锁定项和固定的风格分支与画风偏好。生图记录保留生成用量，图片可保存在本机或 Google Drive。

删除历史记录前会显示确认，删除后不可撤销。删除提示词记录会移除这条记录及其编辑内容，保留当前角色；仍保留的生图记录评价不变。生图按整条记录删除，确认时会显示历史记录中已保存的图片数；若已完成任务还保留未进入历史的图片，会另行提示数量。删除会移除本机图像和对应的已完成任务记录。生图评价仍保存在提示词模型中，记录从云端或备份恢复时评价仍在。仅当记录带有云端副本时，删除才会留下本机标记，防止普通同步将记录带回。图像标记不会自动过期，最多 5,000 条；达到上限后无法删除带云端副本的生图记录。提示词删除标记最多 2,000 条，90 天后过期。在「设置 → 保存与备份」选择「从云端恢复已在本地删除的图像」可清除图像标记，导入包含该记录的备份也会清除。删除只影响此浏览器中的数据。Google Drive 中的图像副本和历史备份都会保留；如需删除云端副本，请在 Google Drive 中处理。已导出的历史备份不受修改。

### 历史导入与备份

- 「导出历史」会生成明文 `.mlhistory` 文件，包含提示词、关联素材和本地图片。云端生图记录导出本地缩略图和 Drive 文件引用，查看预览或原图时需重新解锁云图库。支持保存对话框的浏览器可以选择盘符、文件夹和文件名，其他浏览器沿用常规下载。日常历史数据库由浏览器用户配置管理，备份文件可保存到其他盘或网盘。 [浏览器保存对话框](https://developer.mozilla.org/docs/Web/API/Window/showSaveFilePicker)
- 「导入历史」会把备份合并到当前设备，同 ID 记录保留本地版本，导入结果受本机保留上限限制。默认保留 100 条提示词和 30 批生图，图片容量默认为 64 MB（64,000,000 字节）。在「设置 → 保存与备份」可直接填写图片容量并选 MB 或 GB，实际可用空间由浏览器决定。本地原图和已缓存的缩略图都计入容量。提示词条数或生图批数可设为 0。
- Drive 整库备份在浏览器中加密，每次产生一个独立版本，可用于恢复提示词和本地生图记录。恢复需要对应备份的口令。较大的本地图片库可用分批同步或导出到文件。生图 API Key、OAuth 令牌和资源设置留在当前浏览器。

在「设置 → 保存与备份」点「使用 Google 登录」，在 Google 弹窗选账号并授权。如果脚本加载后提示登录已就绪，再点一次即可打开弹窗。授权范围是 `drive.appdata`。在另一台设备登录同一个 Google 账号，可选择备份并输入原口令合并恢复。OAuth 访问令牌只保留在当前页面内存。整库备份和云图库仍各自使用加密口令。 [Drive 应用数据目录](https://developers.google.com/workspace/drive/api/guides/appdata) · [Google 浏览器 OAuth](https://developers.google.com/identity/oauth2/web/guides/use-token-model)

站点维护者需在 Google Cloud 启用 Drive API，设置 OAuth 同意屏幕并创建 **Web 应用**客户端。把托管站点的来源加入客户端的「已获授权的 JavaScript 来源」。GitHub Pages 使用 `https://yatsukirenka.github.io`。将公开的 Client ID 存为仓库 Actions 变量 `MOONLIGHT_DRIVE_CLIENT_ID`，或在运行 `npm run build` 时提供这个环境变量。授权可用性由 Google Cloud 的用户范围设置决定。 [Google Web 客户端配置](https://developers.google.com/identity/oauth2/web/guides/get-google-api-clientid)

自建站点、或需要继续访问此前用个人 OAuth 客户端备份的数据时，可在「高级登录设置」选用原客户端。Drive 备份依附于最初授权的 OAuth 应用。 [Drive 应用数据目录](https://developers.google.com/workspace/drive/api/guides/appdata)

## 安全（Security）

主应用页 `index.html` 的内容安全策略只在 `script-src` 中额外允许精确地址 `https://accounts.google.com/gsi/client`，用于保留 Google Identity Services token 流程及现有 Drive 备份授权兼容性。替换为 redirect/PKCE 流程会要求用户在 Google Cloud 重新登记 redirect URI，并中断现有 Drive 备份。应用只在用户主动点击 Google Drive 登录或 Gemini Google OAuth 授权后请求该脚本，不因页面载入、卡片进入视口、悬停或聚焦而加载。该脚本例外没有通配符，且只用于 `index.html`。`privacy.html` 和 `terms.html` 仍只允许同源脚本。

### 云端图库与按需加载

- 连接 Drive 后解锁「云端图库」，各设备使用同一个云图库口令。自动同步默认关闭，可设为每 1 至 1440 分钟运行（默认 15 分钟）。定时同步需要保持页面打开和 Drive 授权有效。授权到期后需重新连接并解锁。间隔长于授权剩余时间时，可以缩短间隔或者点「合并云端生图」手动同步。
- 同步只下载记录信息和最长边 320 像素的缩略图，已有缩略图可以离线浏览。点开图片时才加载最长边 1280 像素的预览图，点「查看原图」或「下载原图」才取回对应的原文件。缩略图和预览图保持宽高比，小图保持原尺寸，动图的两档预览使用静帧。
- 开启自动同步并解锁后，新图先保存原图，再在后台加密上传到 Drive。排队或上传时，会为原图保留空间，必要时可超过设置的保留上限。上传失败后，原图仍在本机，后续普通生图按本机保留上限正常轮换。每批云端原图通过完整性校验后，才会替换本地原图。要整理已有生图记录，可点「用缩略图替换本地原图」，也可以调整本机保留设置。
- 云端同步保留所有仅存在于本机的原图，并在剩余容量内更新有云端备份的缩略图缓存。普通生图和手动调整历史上限仍按本机保留规则整理记录。
- 调低本地保留上限或删除历史记录时，只会移除本机数据。云端图像副本和已保存的整库备份会继续占用 Drive 空间。如需清空云端数据，在 Google Drive 的「设置 → 管理应用」中找到用于授权的应用并删除隐藏应用数据，这会同时移除云图库和整库备份。 [Drive 应用数据目录](https://developers.google.com/workspace/drive/api/guides/appdata)

## 本地运行

下载或克隆仓库，在包含 `index.html` 的目录运行以下命令（需要 Python 3）。

```bash
python -c "import http.server as s; s.SimpleHTTPRequestHandler.extensions_map['.mjs'] = 'text/javascript'; s.test(HandlerClass=s.SimpleHTTPRequestHandler, port=8000, bind='127.0.0.1')"
```

Windows 可能把 `.mjs` 识别为纯文本，导致脚本无法加载。

浏览器打开 <http://127.0.0.1:8000> 即可使用创作台。整个应用都由静态文件提供，提示词生成无需 API Key。

## 浏览器支持

支持网站版本发布日期前 24 个月内发布的 Chrome、Edge、Firefox、macOS Safari 和 iOS Safari 稳定版。支持范围随网站版本滚动。较新 API 使用功能检测并提供降级路径。更早版本不在支持范围内。

## 设置

「设计接口」用于 AI 填写，「生图接口」用于生成角色图像。两类接口在各自的列表中添加、编辑和移除，可分别保存不同账号或网关。API 密钥保存在当前浏览器。

添加设计接口时，可选择 OpenAI、Gemini 或对应格式的自定义接口。填写密钥后，验证连接并选一个默认助手模型。自定义接口须填写完整的对话请求地址，如 `https://gateway.example/v1/chat/completions` 或 `https://gateway.example/v1beta/models/{model}:generateContent`。模型列表地址须与请求地址同源，并拒绝匿名请求才能校验密钥。没有模型列表地址时，直接输入助手模型 ID，保存前仅在本地检查配置。

添加官方 OpenAI 或 Gemini 设计接口时，可选用同一提供方的生图接口密钥。保存后，两条接口各自管理密钥。

## 图片生成

生图抽屉默认关闭。在提示词右下方点击「生图」，或使用创作台右缘的 « 打开。再次点击开关或按 Esc 关闭。抽屉覆盖创作台右侧，默认占三成宽度。拖动左缘握柄或聚焦握柄后按左右方向键，可将宽度调到三成至六成，浏览器会记住宽度。抽屉内的设置、队列和结果可纵向滚动。生成图片需要先生成提示词。

初次使用时，在生图抽屉点击「添加接口」，可在原地选择接口类型，填写 API Key 或 OAuth 配置。验证并获取模型后，选好默认模型并保存，创作台会自动选中新接口。也可以在「设置 → 生图接口」管理这些资源。

点击「生成」会把当前提示词、接口、模型和图像设置加入队列。编辑提示词或随机生成角色不会改变已加入队列的任务。每条接口默认同时运行一个任务，可在接口编辑器中改为 1–4 个。排队和生成中的任务都可以取消，失败、取消或因刷新而中断的任务可以重试。已发送的请求仍可能计费。

切换模型时会沿用该模型支持的设置，并提示哪些值需要调整。「高级图像设置」可以保存、应用、重命名和删除预设。生成结果可在图片卡片上评价。

「高级图像设置」根据所选模型提供参数。点击生成按钮左边的图标可添加多张 PNG、JPEG 或 WebP 参考图。参考图在当前页面中预览，点击生成时由浏览器直接发给所选接口。默认开启的「按参考图画这个角色」会在提示词前补充说明，让模型以参考图中的角色外貌为准；关闭后不添加这段说明。多图结果以卡片叠放，图框随当前图片的宽高比调整。点击当前图可打开同批图片的放大预览。两个视图都支持左右按钮、键盘方向键和手机横向滑动，下载按钮对应当前显示的图片。

要局部重画，可在第一张参考图上涂抹修改区域，或在「高级图像设置」上传同尺寸的透明 PNG 遮罩。在涂抹窗口或参考图区的「重画内容」中勾选要画进遮罩区域的角色设定，也可以填写一行「补充说明」。生图只使用这些内容，并要求模型保留遮罩外的画面。

| 模型 | 设置差异 |
| --- | --- |
| GPT Image 2.6 Sunburst / Flare | 支持复杂度、自定义分辨率和 `xhigh`、`max`。可按项目权限使用 SVG 或 GIF。GIF 可设帧数及延迟，SVG 限单张并使用文生图。 |
| GPT Image 2.5 Sunburst / Flare | 支持自定义分辨率、`xhigh`、`max` 和参考图标注。 |
| GPT Image 2 | 支持自定义分辨率，画质最高 `high`，透明背景为供应商预览功能。 |
| GPT Image 1.5 / 1 Mini | 支持固定尺寸和 `low`、`medium`、`high`。1.5 允许选参考图保真度。 |
| Nano Banana 2.1 | 1K、2K、4K，思考档位「最少／中／高」，支持网页和图片搜索辅助。 |
| Nano Banana 2 | 512、1K、2K、4K，思考档位「最少／高」，支持网页和图片搜索辅助。 |
| Nano Banana 2 Lite | 1K，思考档位「最少／高」。 |
| Nano Banana Pro | 1K、2K、4K，模型自动思考，可使用网页搜索辅助。 |
| Nano Banana | 固定输出分辨率，支持常用画幅。 |

OpenAI 的静态图支持 JPEG/WebP 压缩，并可显示最多三张流式预览。Gemini 多图与启用流式预览的 OpenAI 多图采用分次请求，各次单独计费。Gemini 官方接口可选返回图文或仅图片，Vertex 可设置输出格式和人像生成选项。 [OpenAI 生图指南](https://developers.openai.com/api/docs/guides/image-generation) · [Gemini Nano Banana 生图指南](https://aistudio.google.com/docs/image-generation) · [Vertex AI 生图指南](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/capabilities/image-generation)

验证使用供应商的模型列表接口。验证成功说明接口接受了凭据并返回了模型，实际生图仍取决于供应商的模型权限、账单和配额。

生图结果和历史会显示请求耗时、供应商报告的 Token 总数与费用。优先显示接口返回的实际费用，其次按配置时取得的模型单价估算。OpenAI 与 Google 的官方模型目录没有标准价格字段，已知型号按公开标准价估算。缺少用量或可用单价时会直接标明。 [OpenAI 价目表](https://developers.openai.com/api/docs/pricing) · [Gemini 价目表](https://aistudio.google.com/docs/pricing) · [Vertex AI 价目表](https://cloud.google.com/model-garden/pricing)

API Key 和接口配置保存在当前浏览器按网页来源划分的本地存储中。每条资源可单独编辑和删除。编辑原接口时，密钥栏留空可沿用已经保存的密钥。修改自定义接口的站点或兼容协议时需重新填写。Google 访问令牌只保留在当前页面内存，刷新后需重新授权。已有单条配置会在同一来源下作为独立资源载入。改用其他来源、换设备或清除浏览器数据后，需要重新添加资源。

月光剧场的托管服务只提供静态文件。浏览器直接将生图请求和认证信息发送给所选供应商。若需要使用自己核验过的网页代码，可以用上面的本地启动方式。

### 官方 API

| 设置项 | 模型列表 |
| --- | --- |
| OpenAI · API Key | OpenAI Models API 返回的 GPT Image 模型 |
| Gemini · API Key | Gemini Developer API 返回的 Gemini 生图模型 |

OpenAI 公布的「Sign in with ChatGPT」预览明确排除图片生成工具。GPT 生图使用 OpenAI Images API Key，并受 API 项目的模型权限和账单约束。 [OAuth 能力限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) · [OpenAI Images API](https://developers.openai.com/api/reference/resources/images/methods/generate) · [Gemini 生图](https://ai.google.dev/gemini-api/docs/image-generation)

### Gemini 的 Google OAuth

1. 在 Google Cloud 项目中启用 Vertex AI API（`aiplatform.googleapis.com`）并设置账单。给登录账号授予 **Vertex AI User**（`roles/aiplatform.user`）或同等的模型调用权限。
2. 配置 OAuth 同意屏幕，创建 **Web 应用**类型的 OAuth 客户端。添加「Gemini · Google OAuth」资源时，复制当前站点的来源，添加到该客户端的「已获授权的 JavaScript 来源」。如果同意屏幕处于测试模式，把登录账号加入测试用户。
3. 在同一条资源填写项目 ID 或编号和 Client ID，点击「授权并获取模型」，再选模型并保存。浏览器通过 Google Identity Services 获取 `https://www.googleapis.com/auth/cloud-platform` 范围内的访问令牌，并请求 Vertex AI 模型目录。模型列表和生图使用所填 Cloud 项目的权限与配额。

[Google 浏览器 OAuth Token 流程](https://developers.google.com/identity/oauth2/web/guides/use-token-model) · [Google Cloud Gemini 生图](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/capabilities/image-generation)

### 自定义接口

| 设置项 | 配置 |
| --- | --- |
| 完整接口地址 | 填写外部 HTTPS 或本机回环 HTTP 地址。OpenAI 格式示例为 `https://gateway.example/v1/images/generations`。Gemini 格式示例为 `https://gateway.example/v1beta/models/{model}:generateContent`，`{model}` 会替换为所选模型。 |
| 兼容协议 | OpenAI Images 接收 `data[].b64_json` 或 `data[].url`。Gemini 接收 `candidates[].content.parts[].inlineData`。 |
| 网关 API Key | 可选。OpenAI 格式使用 Bearer，Gemini 格式使用 `x-goog-api-key`。 |
| 模型列表地址 | 选填。默认从标准生图地址推导，其他路径可填写与生图接口同源的 GET 接口。 |
| 参考图编辑地址 | OpenAI 兼容协议可选。默认从 `/images/generations` 推导 `/images/edits`，其他路径可填写与生图接口同源的地址。Gemini 兼容协议在生图请求中内联参考图。 |
| 默认模型 | 验证后从网关返回的列表选择。创作台也可在同一列表切换。 |

自定义网关需要允许当前站点通过浏览器 CORS 调用生图与模型列表。填写网关密钥时，所选的模型列表接口需要拒绝匿名请求，才能校验密钥。网关返回图片链接时，图片链接必须使用 HTTPS，图片服务器也需要允许浏览器读取。网关也可直接返回 Base64 图片。

网关可在模型记录的 `pricing` 提供明确的 `currency` 和价格单位，支持 `per_image`、`per_token`、`per_million_tokens`。按 Token 计价需同时提供 `input` 与 `output`，按张计价提供 `output` 或数值字段 `per_image`。

接口和预览交互参考了 [AI Image Workbench](https://github.com/zengliny/ai-image-workbench)、[LibreChat](https://github.com/LibreChat-AI/docs/blob/main/content/docs/features/image_gen.mdx) 和 [Image Studio](https://github.com/koppkvn/image-gen-open-source)。

## AI 填写

在创作台「生成规则」旁点击「AI 填写」，选择已保存的设计接口，再提供一张图片、文字描述，或两者。助手模型默认使用该接口保存的模型。也可选用其他模型或直接输入模型 ID，应用会记住每个接口上次选择的模型。读图需要支持图片输入的对话模型。浏览器会将输入和设计库条目清单发送给所选设计接口。确认后可将结果应用到角色设计，保留已锁定的条目。勾选「同时用作参考图」并应用后，原图也会加入生图面板的参考图列表。

## GitHub Pages 部署

首次部署时，在仓库「Settings → Pages → Build and deployment」将来源设为 **GitHub Actions**。工作流在 PR 中运行测试和静态构建，在 `main` 更新后发布 `dist/`。也可在 Actions 页面从 `main` 手动运行部署。 [GitHub Pages 发布源](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

本仓库的项目站点地址是 `https://yatsukirenka.github.io/MoonlightTheater/`，与同一账号下使用默认域名的其他 Pages 站点共用 `https://yatsukirenka.github.io` 这个来源。浏览器按来源划分存储，`/MoonlightTheater/` 和同源的其他路径共用 `localStorage` 和 `IndexedDB`。其他同源站点的脚本可读取 `localStorage` 中的明文 API Key 和提示词记录，以及 `IndexedDB` 中的生图记录。 [GitHub Pages 站点类型](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages)

站点页脚链接至[隐私政策](https://yatsukirenka.github.io/MoonlightTheater/privacy.html)和[服务条款](https://yatsukirenka.github.io/MoonlightTheater/terms.html)，两页均提供中文、英文和日文版本。

OAuth 客户端（包括 Drive 备份）的「已获授权的 JavaScript 来源」和网关的 CORS 允许项均使用 `https://yatsukirenka.github.io`。为项目站点配置独立的自定义域名后，应用将拥有单独的来源，这两项也需改为该自定义域名对应的来源。

## 开源许可

Copyright © 2026 Yatsuki Renka

本项目采用 [GNU Affero General Public License v3.0 only](LICENSE)（AGPL-3.0-only）。如需另行商议闭源授权，可通过 [GitHub](https://github.com/YatsukiRenka) 联系作者。

页面字体为 Noto Serif SC 与 Cormorant Garamond 的子集，按 SIL Open Font License 1.1 授权。Noto Serif SC 许可见 `assets/fonts/OFL-NotoSerifSC.txt`，Cormorant Garamond 许可见 `assets/fonts/OFL-CormorantGaramond.txt`，子集说明见 `assets/fonts/README.md`。
