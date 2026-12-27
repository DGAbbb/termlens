# TermLens 术语高亮

阅读网页或 DeepSeek Harness 会话时，自动高亮本地词表里的技术术语；点击高亮术语，在当前页面原位显示离线解释卡片，不跳转、不换网址。对词表外的文本，可以选中后主动点击“解释选中”：配置 DeepSeek API Key 时请求结合上下文的 AI 解释并缓存结果；词表命中的文本仍走本地解释，默认不会自动联网。

示例句：`Python、PyTorch、数据处理、模型微调与部署、Git/Linux/Docker，这些是大厂 AI 岗位的通用底座。` 其中 Python、PyTorch、数据处理、模型微调、部署、Git、Linux、Docker 都会被高亮（“模型微调与部署”按两个词分别高亮）。

## 结构

- `core/engine.js` —— 共享内核：词表匹配、本地解释与词表 feed 校验，无依赖；`scan` / `explain` / `lookup` / `validateGlossaryFeed`。
- `core/glossary.json` —— 带版本号的本地词表 feed（版本 `2026.12.27`，394 条 / 891 个词面，含别名，12 类：人工智能、编程与开发、数据、基础设施、Web 与安全、工程与协作、芯片与硬件、网络与协议、安全、产品与商业、数学与统计、交叉学科）。词条含一句话释义，部分含详细说明（detail）、示例（example）与时效提示（volatile）。
- `core/llm.js` —— 共享 LLM 工具：DeepSeek 请求构造（含当前日期提示与更详尽的解释要求）、响应与错误映射、键校验、文本裁剪、缓存与 TTL。
- `extension/` —— Edge / Chrome Manifest V3 扩展。装好即自动高亮，工具栏图标点击开关当前站点；点击术语原位弹卡片（一句话解释 + 详细说明 + 示例 + 时效提示）；选中词表外文本后出现“解释选中”浮动按钮；卡片支持“AI 详情”与“重新获取”；`options.html` 设置 API Key、模型、自动更新词表并管理缓存。
- `dsh-termlens/` —— DeepSeek Harness 客户端插件。会话消息里自动高亮；输入区工具行左侧有开关、“解释选中”和“设置”按钮；点击高亮术语先在原位弹简短卡片，点“展开全文”进入居中阅读层查看详细说明、示例与时效提示；小窗口下卡片自动限高并在内部滚动；词表外划词解释经宿主同源路由 `/termlens/explain` 代理到 DeepSeek，词表更新经 `/termlens/glossary` 读取并缓存。
- `test-page/sample.html` —— 扩展验收页（示例句、链接内术语不跳转、输入框/代码跳过、最长匹配、动态内容、划词解释、深度解释与词表更新）。
- `test-page/dsh-harness.html` —— DSH 客户端离线验收页：模拟聊天 DOM 与最小宿主桩（模块加载器、ctx、React 钩子），只用于验证，不是 DSH 应用本身。
- `tools/build.mjs` —— 把共享内核、词表与 LLM 工具拼（内联）进扩展与 DSH 插件的运行文件；生成文件不要手改。
- `tools/release-dsh.mjs` —— 发布脚本：重新构建并打包 `dsh-termlens`，创建/校验 GitHub Release `v<version>` 并上传插件市场使用的 `termlens-dsh-<version>.tgz`。
- `tools/e2e-extension.mjs` —— 用本机 Edge 无头模式加载扩展的端到端验收（含本地划词、无 Key 提示、DeepSeek 请求/缓存模拟、AI 详情/重新获取、词表在线更新与设置页清缓存、开关往返）。
- `tools/e2e-dsh-client.mjs` —— 用本机 Edge 无头模式跑 DSH 客户端构建产物的离线逻辑验收（不启动 DSH）。
- `tools/live-deepseek.mjs` —— 可选的手动真实 DeepSeek API 冒烟（默认不运行；Key 只从环境变量 `DEEPSEEK_API_KEY` 读取，不写入项目）。
- `tests/` —— Node 内置测试（无第三方依赖）。

## 使用

### Edge / Chrome 扩展（手动加载）

1. 打开 `edge://extensions`（Chrome 用 `chrome://extensions`），开启“开发人员模式”。
2. 选择“加载解压缩的扩展”，目录选本仓库中的 `extension/`（例如克隆后的 `<仓库目录>\extension`）。
3. 安装后自动生效：打开任意网页（包括本项目的 `test-page/sample.html`），词表内术语会以浅蓝底+下划线标出。
4. 点击高亮术语，原位弹出简短解释卡片；点卡片里的“展开全文”进入居中阅读层查看完整释义、示例与时效提示。按 Esc 优先关闭阅读层，再按一次关闭卡片；滚动页面或点击别处也可关闭卡片。小窗口下卡片会自动限高并在内部滚动。
5. 选中词表外的文本：选区下方出现“解释选中”按钮。未配置 Key 时卡片会提示配置并显示“设置”按钮，不会发请求；配置 Key 后只有主动点击才请求 DeepSeek，结果按“模型 + 选中文本 + 上下文”缓存 7 天 / 最多 100 条。
6. 点击高亮词弹出的本地卡片底部有“AI 详情”：配置 Key 时主动点击可获取更深入的 AI 解释；结果卡片上的“重新获取”会绕过缓存重新请求。
7. 点击工具栏的 TermLens 图标可关闭/开启当前站点的术语高亮（关闭时图标角标显示 OFF）；该状态按站点保存在本地。
8. 在扩展的选项页（`options.html`）填写或清除 DeepSeek API Key、切换 deepseek-chat / deepseek-reasoner、管理本地解释缓存，并查看词表版本/更新时间、开启或关闭“自动更新词表”或点击“立即检查词表更新”。Key 只保存在本机浏览器存储。

### DSH 插件

在 DeepSeek Harness 里通过插件管理把本仓库的 `dsh-termlens` 目录作为本地 bundle 安装（不要手改 profile 的 `package.json` / `cordis.patch.yml`）。`target` 需要填该目录在本机的**绝对路径**：

```text
plugin_manager action=install_bundle target=<仓库目录>\dsh-termlens
```

安装并启用后刷新 GUI（升级同名插件后需完整重启 DSH 才能加载新的宿主代码）：会话消息里的术语自动高亮；输入区工具行左侧有“术语高亮”开关、“解释选中”与“设置”按钮；点击高亮术语先在原位显示简短离线卡片，点“展开全文”进入居中阅读层查看完整释义、示例与时效提示；小窗口下卡片自动限高并在内部滚动；本地卡片支持“AI 详情”，请求后可“重新获取”；词表外选中文本的解释与设置卡片按与扩展相同的本地优先 / DeepSeek BYOK / 缓存规则工作。开关状态保存在浏览器 localStorage，默认开启。

DSH 插件默认随安装检查一次词表更新，之后每 24 小时最多检查一次，也可在设置卡片中关闭自动更新或点击“立即检查词表更新”。更新请求经宿主 `/termlens/glossary` 路由读取本仓库 `core/glossary.json`，缓存到本机临时目录；词表更新后插件会重建匹配器并重新扫描当前会话，无需刷新。

## 开发与测试

```powershell
node tools/build.mjs
node --test "tests/*.test.mjs"
```

`npm test` 会先构建再跑测试。修改 `core/engine.js`、`core/glossary.json`、`core/llm.js`、`dsh-termlens/client.source.js` 或 `dsh-termlens/host.source.js` 后必须重新构建。

可选的真实浏览器验收（需要本机已装 Edge；可用 `EDGE_PATH` 指定浏览器路径）：

```powershell
npm test           # 构建 + 20 项单元/构建测试
npm run e2e:ext    # 加载 extension/，验证高亮、点击卡片、链接不跳转、Esc、开关、划词本地/无 Key/DeepSeek 请求与缓存、AI 详情/重新获取、词表在线更新、设置页
npm run e2e:dsh    # 加载 dsh-termlens/client.js，在模拟聊天 DOM 上验证高亮、跳过规则、短卡/全文阅读层、自适应与内部滚动、开关、动态补扫、划词解释、宿主路由、缓存、深度解释、词表更新与热替换、设置卡、dispose
```

`e2e:dsh` 是离线逻辑验收，验证的是构建产物与浏览器 DOM 行为；它不启动真实 DSH GUI，因此 DSH 界面里的按钮外观、卡片视觉与槽位渲染仍需在 DSH 中人工确认。`e2e:ext` 中 DeepSeek 请求由 CDP Fetch 拦截并返回固定响应，验证的是请求形状、缓存与界面流程，不是真实 API 账号验证。

### 发布并同步 DSH 插件市场

插件市场（`dshmarket`）的收录列表位于 `awesome-dsh-plugin/awesome-dsh-plugin` 的 `data/plugins/`。每个版本要同时完成 GitHub Release 与收录条目更新，市场才能识别版本并提供对应安装包：

1. 同步版本号：根 `package.json`、`extension/manifest.json`、`dsh-termlens/package.json` 保持一致，并更新 `tests/build.test.mjs` 的版本断言与本文件更新记录。
2. 跑质量门：`npm test`、`npm run e2e:dsh`、`npm run e2e:ext`。
3. 提交并推送 `main`。
4. 生成 GitHub Release：`npm run release:dsh`。脚本会重新构建、打包 `dsh-termlens`、创建 `v<version>` Release 并上传 `termlens-dsh-<version>.tgz`；需要 `GITHUB_TOKEN` 或本机 git 凭据管理器中已登录的 GitHub 凭据（令牌只在内存中使用）。`node tools/release-dsh.mjs --dry-run` 只做本地构建和打包检查。
5. 更新 `awesome-dsh-plugin/awesome-dsh-plugin` 的 `data/plugins/DGAbbb__termlens--dsh-termlens.yml`：把 `tarball` 改为 `https://github.com/DGAbbb/termlens/releases/download/v<version>/termlens-dsh-<version>.tgz`，功能或简介变化时同步 `description.en` / `description.zh`；推送到开放 PR 的分支，或新建 PR。CI 会重新检查，仓库满足一天年龄后会自动通过。
6. 等 PR 合并后，市场会随新 Release 显示对应版本与安装包。

> 仅推送代码而不创建 GitHub Release、不更新条目 `tarball` 时，市场看不到版本更新；因此每次发版都要执行第 4、5 步。

### 真实 DeepSeek API 冒烟（手动、会产生费用）

默认测试不会发起真实 API 请求。需要验证真实 DeepSeek 调用时，先自备一个 DeepSeek 开放平台 API Key，在终端里临时设置环境变量后运行（不要把 Key 写进项目文件或发到聊天里）：

```powershell
$env:DEEPSEEK_API_KEY = 'sk-…'
npm run live:deepseek
# 可选：指定文本、上下文或模型
npm run live:deepseek -- --text "模型微调" --context "所在段落上下文" --model deepseek-chat
```

该脚本通过共享的 `core/llm.js` 真实请求 `https://api.deepseek.com/chat/completions`，打印解释或错误码，用于验证 Key 是否有效、账号是否有余额、请求/响应格式是否正常；不会保存 Key，也不会自动调用。扩展与 DSH 界面里的真实联网解释仍需你在设置页填入 Key 后手动点击“解释选中”确认。

## 更新记录

### v0.3.1

- DSH 解释卡片改为“简短浮卡 + 居中全文阅读层”：浮卡只显示一句话摘要，点“展开全文”查看详细说明、示例与时效提示；长内容不再撑出视野。
- 浮卡按窗口尺寸自适应上下位置并限制最大高度，正文区域内部滚动；设置卡片同样按视口限高并滚动。
- 窗口缩短时卡片保持打开并重新布局；按 Esc 优先收起阅读层，再按一次关闭浮卡。

### v0.3.0

- 词表扩至 394 条 / 891 个词面 / 12 类，新增芯片与硬件、网络与协议、安全、产品与商业、数学与统计、交叉学科等领域；重点词条补充“详细说明（detail）+ 示例（example）+ 时效提示（volatile）”。
- 词表改为带版本号与更新时间的 feed（`schemaVersion: 1`）；扩展每日自动检查更新（选项页可关闭）并支持立即检查，DSH 插件经宿主 `/termlens/glossary` 路由检查与读取；更新后重建匹配器并重新扫描，无需刷新页面或重启。
- 划词解释与“AI 详情”的提示词要求更详尽；发送上限提升为选中文本 600 字符、上下文 1200 字符；缓存有效期调整为 7 天（仍最多 100 条），“重新获取”绕过缓存重新请求。
- 扩展新增 `https://raw.githubusercontent.com/*` 主机权限用于词表更新（只下载公开词表，不发送页面或选中文本）；Key、缓存与开关仍只存于本机。

### v0.2.1

- DSH 插件的术语解释卡片与设置卡片改为不透明实色背景（浅色 `#ffffff`、深色 `#1f2430`），并显式设置 `opacity: 1`、禁用 `backdrop-filter`；优先在主题 `layer-1` 色之上铺一层不透明底色，避免主题的 overlay token 或半透明主题让卡片透出底层文字。
- 浏览器扩展的弹层卡片本来就是不透明实色背景，本次仅同步版本号。

## 当前范围与已知限制

- 术语高亮与词表命中解释完全离线、不收集数据；但词表自动更新（默认开启）或手动检查会向 `raw.githubusercontent.com` 请求公开词表文件，不携带页面文本或选中文本。无法访问时继续使用内置词表。
- 词表外划词解释以及“AI 详情”“重新获取”需要用户主动点击且已配置 DeepSeek API Key；不会自动请求。未配置 Key 时只提示配置。
- 扩展把 Key 存在 `chrome.storage.local`，DSH 插件把 Key 存在浏览器 localStorage（`termlens.dsh.settings`）；两端状态、Key、缓存与词表更新时间互不相通。DSH 的划词解释请求经本机宿主发送，宿主不落盘 Key。
- 不跳转、不修改页面正文与聊天 DOM；高亮用 CSS Custom Highlight API。扩展声明了 `https://api.deepseek.com/*` 与 `https://raw.githubusercontent.com/*` 主机权限，分别用于主动触发的解释请求和词表更新。
- 只发送主动选中的文本（最多 600 字符）与所在段落上下文（最多 1200 字符），不发送整页或整段会话。缓存按“模型 + 选中文本 + 上下文”有效 7 天、最多 100 条。
- 按词表最长匹配、不重叠；英文/ASCII 术语大小写不敏感并校验词边界；中文词面按词表匹配。
- 代码块、输入框、按钮、可编辑区域不参与高亮（扩展与 DSH 插件规则一致）。
- 词表以一句话短释为主，部分重点词条带详细说明、示例与时效提示；不区分上下文词义（例如“训练”按机器学习语境解释）。高频词较多时可能显得密集，用开关关闭。词表更新以本仓库 `main` 分支的 `core/glossary.json` 为源。
- DSH 插件依赖已在当前版本验证的 `data-chat-flow` / `data-text-interaction-source` 选择器，只覆盖已渲染的消息文本；DSH 升级后若结构变化需复核。
- 尚未实现（P1+）：自定义词表、生词本/SM-2、站点黑名单/白名单、中英切换、Firefox/Safari、PDF 直接阅读。
- DSH 客户端的逻辑已用模拟 DOM 在 Edge 无头浏览器里验收；真实 DSH 界面里的外观与槽位渲染尚未截图验证。

## 许可证

本项目以 [MIT License](LICENSE) 开源。

