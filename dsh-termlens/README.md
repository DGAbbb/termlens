# TermLens 术语高亮（DSH 插件）

在 DeepSeek Harness 的 Web GUI 会话消息里自动高亮本地词表中的技术术语；点击高亮术语原位弹出离线解释卡片。还可以选中会话文本并点击“解释选中”：词表/别名命中仍走本地解释，未命中时使用你配置的 DeepSeek API Key 获取结合上下文的解释，并在本地缓存。默认不会自动联网。

## 行为

- **自动高亮**：插件加载后，扫描当前聊天流中已渲染的消息文本（经 `[data-chat-flow]` 与 `[data-text-interaction-source]` 锚点），用 CSS Custom Highlight API 绘制高亮，不改动聊天 DOM。
- **点击高亮词**：卡片显示术语标题、一句话释义、分类与“本地词表 · 离线解释”标记，不跳转；卡片优先放在术语下方，空间不足时放到上方并限制在视口内。解释卡片与设置卡片使用不透明实色背景（浅色 `#ffffff` / 深色 `#1f2430`，显式 `opacity: 1`、禁用 `backdrop-filter`），不会透出底下的聊天文字。
- **划词/选中解释**：在会话消息里选中文本后，输入区工具行左侧的“解释选中”按钮变为可用（也可在任何页面选中后点浮动按钮，见浏览器扩展）。点击后：
  1. 选中文本是词表术语/别名（忽略大小写与首尾标点）→ 本地解释；
  2. 否则若已配置 DeepSeek API Key（本地 localStorage）→ 向宿主同源路由 `/termlens/explain` 发送“选中文本 + 所在段落上下文”，由宿主代为请求 DeepSeek，等待时卡片显示“正在请求 DeepSeek…”；
  3. 成功结果写入本地缓存（按模型 + 选中文本 + 上下文哈希，最多 100 条、30 天），再次查询直接显示缓存；
  4. 未配置 Key 或请求失败 → 卡片显示原因，必要时出现“配置”按钮打开设置卡片。
- **设置**：同一工具行的“设置”按钮打开 DeepSeek 设置卡片：API Key、模型（deepseek-chat / deepseek-reasoner）、保存、清除 Key、查看与清空缓存。也可以点击“术语高亮”按钮关闭/开启全部功能；开关状态保存在 localStorage（`termlens.dsh.enabled`，默认开）。
- **默认不联网**：只有点击“解释选中”且词表未命中且已配置 Key 时才发起网络请求；高亮与点击高亮词完全离线。
- **动态补扫**：消息流变化时防抖重扫，不会因为新消息到来而关闭已打开的解释卡片。
- **不改聊天组件**：不注册 `conversation.chat.node`，不替换任何内置渲染器。

## 隐私与安全

- API Key 保存在浏览器 localStorage（`termlens.dsh.settings`），随解释请求发送给本机 DSH 宿主，再由宿主请求 `https://api.deepseek.com/chat/completions`；宿主不落盘 Key。
- 只发送你主动选中的文本（最多 400 字符）与所在段落的上下文（最多 600 字符），不发送整段会话或聊天历史。
- 词表高亮与词表点击解释不发送任何网络请求。

## 使用要求

- 需要 Chromium 内核并支持 CSS Custom Highlight API 的浏览器/桌面壳（现代 Edge、Chrome、Electron）。
- DSH 需要处于运行状态并加载本插件；如果设置卡片提示“DSH 宿主路由尚未就绪”，说明新的宿主代码尚未加载，请完整重启 DSH（关闭窗口后重新打开）再试。
- 仅对词表中的术语生效；词表不含上下文推理，不区分词义（例如“训练”按机器学习语境解释）。
- 会话消息正文里的 `pre`、`code`、按钮、输入框等区域不参与高亮与划词。

## 安装

在 DeepSeek Harness 中把本目录作为本地插件包安装（bundle 安装，不手写 profile 的 `package.json` / `cordis.patch.yml`）。`target` 需要填本目录在本机的**绝对路径**：

```text
plugin_manager action=install_bundle target=<仓库目录>\dsh-termlens
```

升级已安装的同名包时，替换包后通常需要重启 DSH 才能加载新的宿主/客户端代码。安装后在插件列表里核对显示名、描述与图标；本机没有在运行带 GUI 的 DSH 时，客户端视觉效果无法在安装前验证。

## 开发

- `client.source.js` 是客户端主体；`host.source.js` 是宿主路由主体。
- `node tools/build.mjs` 会拼装 `client.js`（客户端，含共享内核、词表、LLM 工具）与 `index.js`（宿主，含 LLM 工具与 `/termlens/explain` 路由）。**不要手改** `client.js` / `index.js`。
- `locale/*.json` 仅提供插件列表的显示元数据；界面内文案在 `client.source.js` 的 `ZH` / `EN` 字典中。
- 与浏览器扩展 `extension/` 共用同一内核、词表与 LLM 工具，但两端的开关状态、API Key 与缓存互不相通。

## 已知限制

- 仅覆盖会话消息文本；不覆盖输入框、代码块、工具输出细节、侧栏与设置页。
- 选中内容的解释需要先在聊天消息中选择文本；旧消息若通过虚拟列表被移除，会随之失去高亮。
- 缓存按完整选中文本与上下文前缀哈希，上下文变化会重新请求。
- 浏览器扩展与 DSH 插件各自保存 Key 与缓存；自定义词表、生词本等尚未实现。
