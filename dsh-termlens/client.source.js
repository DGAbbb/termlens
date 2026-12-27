/* DSH 客户端插件主体。构建脚本会把它拼在共享内核、词表与 LLM 工具之后，置于 window.__ModuleLoader__ 的 factory 内。 */

const NS = 'dsh-termlens';
const STORAGE_KEY = 'termlens.dsh.enabled';
const SETTINGS_KEY = 'termlens.dsh.settings';
const CACHE_KEY = 'termlens.dsh.cache';
const LLM = TermLensLLM;
const HL_NAME = 'termlens-dsh';
const MAX_MATCHES = 4000;
const RESCAN_DELAY = 350;
const SELECTION_DELAY = 80;
const CHAT_SCOPE = '[data-chat-flow]';
const SOURCE_SELECTOR = '[data-text-interaction-source]';
const SELECTION_SKIP_SELECTOR = 'textarea,input,select,option,[contenteditable]';
const SKIP_SELECTOR = 'script,style,noscript,textarea,input,select,option,button,svg,math,pre,code,kbd,samp,[contenteditable],[data-termlens-ignore],[data-termlens-card],[data-termlens-toggle],[data-termlens-explain],[data-termlens-settings]';
const HOST_ROUTE = '/termlens/explain';
const GLOSSARY_ROUTE = '/termlens/glossary';
const HIGHLIGHT_CSS = '::highlight(termlens-dsh) {'
  + ' background-color: rgba(59, 130, 246, 0.22); color: inherit;'
  + ' text-decoration-line: underline; text-decoration-color: rgba(59, 130, 246, 0.85);'
  + ' text-decoration-thickness: 2px; text-underline-offset: 2px; }';

// 卡片必须是实色，避免主题的 overlay token 或第三方主题把解释文字透到背景文字上。
// 浅色/深色都先铺一层不透明底色，再叠主题的 layer-1 颜色（若主题给出的是半透明色也仍然不透明）。
const CARD_SURFACE_CSS = '[data-termlens-card] {'
  + ' background-color: #ffffff !important;'
  + ' background-image: linear-gradient(var(--dsw-alias-bg-layer-1, transparent), var(--dsw-alias-bg-layer-1, transparent)) !important;'
  + ' opacity: 1 !important;'
  + ' -webkit-backdrop-filter: none !important; backdrop-filter: none !important; }'
  + ' body[data-ds-dark-theme] [data-termlens-card] { background-color: #1f2430 !important; }';

const h = React.createElement;

function withCardSurface(node) {
  return h(React.Fragment, null,
    h('style', { key: 'termlens-card-surface' }, CARD_SURFACE_CSS),
    node
  );
}
const EMPTY_SELECTION = { text: '', context: '', rect: null, valid: false };

const ZH = {
  'toggle.label': '术语高亮',
  'toggle.on': '术语高亮与划词解释已开启（点击关闭）',
  'toggle.off': '术语高亮与划词解释已关闭（点击开启）',
  'toggle.unsupported': '当前界面不支持 CSS Custom Highlight API，无法高亮。',
  'explain.label': '解释选中',
  'explain.ready': '解释当前选中的文本（词表命中优先本地解释）',
  'explain.disabled': '先在聊天内容中选中一段文字',
  'explain.tooLong': '选中的文本过长（最多 ' + LLM.MAX_TEXT + ' 个字符）。',
  'explain.loading': '正在请求 DeepSeek…',
  'explain.settings': '配置',
  'settings.open': '设置',
  'settings.label': 'DeepSeek 设置',
  'settings.title': 'DeepSeek API Key',
  'settings.description': 'API Key 只保存在本机浏览器（localStorage），仅用于你主动点击“解释选中”时的解释请求。',
  'settings.keyPlaceholder': 'sk-...',
  'settings.getKey': '获取 API Key',
  'settings.save': '保存',
  'settings.cancel': '取消',
  'settings.clearKey': '清除 Key',
  'settings.clearCache': '清空缓存',
  'settings.cacheLabel': '本地缓存',
  'settings.cacheCount': '已保存解释',
  'settings.keyTooLong': 'API Key 过长。',
  'settings.autoUpdate': '每天自动检查词表更新（最多一次）',
  'settings.glossaryCurrent': '当前词表',
  'settings.glossaryCheck': '立即检查词表更新',
  'settings.glossaryChecking': '正在检查词表更新…',
  'settings.glossaryUpdated': '已更新到最新词表。',
  'settings.glossaryLatest': '词表已是最新。',
  'settings.glossaryDisabled': '自动检查已关闭。',
  'explain.aiDetail': 'AI 详情',
  'explain.refresh': '重新获取',
  'card.close': '关闭',
  'card.expand': '展开全文',
  'card.collapse': '收起',
  'card.example': '例',
  'card.volatile': '该领域变化较快，具体信息请以最新官方文档为准。',
  'glossary.error.unknown': '词表更新失败，请稍后再试。',
  'glossary.error.GLOSSARY_NETWORK': '无法连接词表源，请检查网络。',
  'glossary.error.GLOSSARY_UPSTREAM': '词表源暂时不可用。',
  'glossary.error.GLOSSARY_BAD_SCHEMA': '词表源格式不兼容。',
  'glossary.error.GLOSSARY_TIMEOUT': '词表更新超时。',
  'glossary.error.AUTO_DISABLED': '自动更新已关闭。',
  'glossary.error.HOST_ROUTE_MISSING': 'DSH 宿主路由尚未就绪，请完全重启 DSH 后重试。',
  'glossary.error.NO_SERVICE': '请求服务不可用，请稍后再试。',
  'glossary.error.NETWORK': '网络请求失败，请检查网络连接。',
  'glossary.error.BAD_RESPONSE': '词表服务返回了无法解析的内容。',
  'glossary.error.TIMEOUT': '请求超时，请稍后再试。',
  'glossary.error.METHOD_NOT_ALLOWED': '请求方法不被支持。',
  'glossary.error.BODY_TOO_LARGE': '请求内容过长。',
  'glossary.error.BAD_REQUEST': '请求参数有误。',
  'card.source.local': '本地词表 · 离线解释',
  'card.source.loading': 'DeepSeek · 解释中',
  'card.source.llm': 'DeepSeek · AI 解释',
  'card.source.cache': 'DeepSeek · 本地缓存',
  'card.source.error': 'DeepSeek · 请求失败',
  'card.source.nokey': 'DeepSeek · 未配置 API Key',
  'llm.error.unknown': '解释失败，请稍后再试。',
  'llm.error.NO_KEY': '尚未配置 DeepSeek API Key。请点击“配置”填写，或在设置中配置。',
  'llm.error.UNAUTHORIZED': 'DeepSeek API Key 无效或没有权限，请在设置中检查。',
  'llm.error.INSUFFICIENT_BALANCE': 'DeepSeek 账户余额不足。',
  'llm.error.RATE_LIMITED': '请求过于频繁，请稍后再试。',
  'llm.error.SERVER_ERROR': 'DeepSeek 服务暂时不可用，请稍后再试。',
  'llm.error.NETWORK': '网络请求失败，请检查网络连接。',
  'llm.error.TIMEOUT': '请求超时，请稍后再试。',
  'llm.error.BAD_RESPONSE': 'DeepSeek 返回了空结果，请稍后再试。',
  'llm.error.BAD_REQUEST': '请求参数有误，请检查设置。',
  'llm.error.TEXT_TOO_LONG': '选中的文本过长。',
  'llm.error.NO_TEXT': '没有可解释的选中文本。',
  'llm.error.HTTP_ERROR': 'DeepSeek 请求失败，请稍后再试。',
  'llm.error.NO_SERVICE': '请求服务不可用，请稍后再试。',
  'llm.error.HOST_ROUTE_MISSING': 'DSH 宿主路由尚未就绪，请完全重启 DSH 后重试。',
  'llm.error.METHOD_NOT_ALLOWED': '请求方法不被支持。',
  'llm.error.BODY_TOO_LARGE': '选中的文本过长。'
};
const EN = {
  'toggle.label': 'Term highlight',
  'toggle.on': 'Term highlighting and selection explanation are on (click to turn off)',
  'toggle.off': 'Term highlighting and selection explanation are off (click to turn on)',
  'toggle.unsupported': 'This UI does not support the CSS Custom Highlight API.',
  'explain.label': 'Explain selection',
  'explain.ready': 'Explain the selected text (local glossary first)',
  'explain.disabled': 'Select some text in a chat message first',
  'explain.tooLong': 'The selected text is too long (max ' + LLM.MAX_TEXT + ' characters).',
  'explain.loading': 'Asking DeepSeek…',
  'explain.settings': 'Configure',
  'settings.open': 'Settings',
  'settings.label': 'DeepSeek settings',
  'settings.title': 'DeepSeek API Key',
  'settings.description': 'The API key is stored only in this browser (localStorage) and is used only when you click “Explain selection”.',
  'settings.keyPlaceholder': 'sk-...',
  'settings.getKey': 'Get an API key',
  'settings.save': 'Save',
  'settings.cancel': 'Cancel',
  'settings.clearKey': 'Clear key',
  'settings.clearCache': 'Clear cache',
  'settings.cacheLabel': 'Local cache',
  'settings.cacheCount': 'Saved explanations',
  'settings.keyTooLong': 'The API key is too long.',
  'settings.autoUpdate': 'Automatically check glossary updates once a day',
  'settings.glossaryCurrent': 'Current glossary',
  'settings.glossaryCheck': 'Check glossary updates now',
  'settings.glossaryChecking': 'Checking glossary updates…',
  'settings.glossaryUpdated': 'Glossary updated to the latest version.',
  'settings.glossaryLatest': 'The glossary is already up to date.',
  'settings.glossaryDisabled': 'Automatic checking is turned off.',
  'explain.aiDetail': 'AI details',
  'explain.refresh': 'Refresh',
  'card.close': 'Close',
  'card.expand': 'Read full',
  'card.collapse': 'Collapse',
  'card.example': 'Example',
  'card.volatile': 'This field changes quickly; check the latest official documentation for specifics.',
  'glossary.error.unknown': 'The glossary update failed. Please try again later.',
  'glossary.error.GLOSSARY_NETWORK': 'Cannot reach the glossary source. Please check your connection.',
  'glossary.error.GLOSSARY_UPSTREAM': 'The glossary source is temporarily unavailable.',
  'glossary.error.GLOSSARY_BAD_SCHEMA': 'The glossary source format is incompatible.',
  'glossary.error.GLOSSARY_TIMEOUT': 'The glossary update timed out.',
  'glossary.error.AUTO_DISABLED': 'Automatic updates are turned off.',
  'glossary.error.HOST_ROUTE_MISSING': 'The DSH host route is not ready yet. Fully restart DSH and try again.',
  'glossary.error.NO_SERVICE': 'The update service is unavailable.',
  'glossary.error.NETWORK': 'Network request failed. Please check your connection.',
  'glossary.error.BAD_RESPONSE': 'The glossary service returned an unreadable response.',
  'glossary.error.TIMEOUT': 'The request timed out. Please try again later.',
  'glossary.error.METHOD_NOT_ALLOWED': 'The request method is not supported.',
  'glossary.error.BODY_TOO_LARGE': 'The request payload is too large.',
  'glossary.error.BAD_REQUEST': 'The request parameters are invalid.',
  'card.source.local': 'Local glossary · offline',
  'card.source.loading': 'DeepSeek · asking',
  'card.source.llm': 'DeepSeek · AI explanation',
  'card.source.cache': 'DeepSeek · local cache',
  'card.source.error': 'DeepSeek · request failed',
  'card.source.nokey': 'DeepSeek · no API key',
  'llm.error.unknown': 'Explanation failed. Please try again later.',
  'llm.error.NO_KEY': 'No DeepSeek API key is configured. Click “Configure” to add one.',
  'llm.error.UNAUTHORIZED': 'The DeepSeek API key is invalid or lacks permission.',
  'llm.error.INSUFFICIENT_BALANCE': 'The DeepSeek account has insufficient balance.',
  'llm.error.RATE_LIMITED': 'Too many requests. Please try again later.',
  'llm.error.SERVER_ERROR': 'The DeepSeek service is temporarily unavailable.',
  'llm.error.NETWORK': 'Network request failed. Please check your connection.',
  'llm.error.TIMEOUT': 'The request timed out. Please try again later.',
  'llm.error.BAD_RESPONSE': 'DeepSeek returned an empty result. Please try again.',
  'llm.error.BAD_REQUEST': 'The request parameters are invalid.',
  'llm.error.TEXT_TOO_LONG': 'The selected text is too long.',
  'llm.error.NO_TEXT': 'There is no selected text to explain.',
  'llm.error.HTTP_ERROR': 'The DeepSeek request failed. Please try again later.',
  'llm.error.NO_SERVICE': 'The explanation service is unavailable.',
  'llm.error.HOST_ROUTE_MISSING': 'The DSH host route is not ready yet. Fully restart DSH and try again.',
  'llm.error.METHOD_NOT_ALLOWED': 'The request method is not supported.',
  'llm.error.BODY_TOO_LARGE': 'The selected text is too long.'
};

function supportsHighlight() {
  return typeof globalThis.Highlight === 'function'
    && typeof globalThis.CSS !== 'undefined'
    && !!globalThis.CSS.highlights;
}

function readRaw(key) {
  try {
    return globalThis.localStorage.getItem(key);
  } catch (error) {
    return null;
  }
}

function writeRaw(key, value) {
  try {
    globalThis.localStorage.setItem(key, value);
  } catch (error) {
    // 存储不可用时只影响下次启动的默认状态。
  }
}

function readEnabled() {
  try {
    return globalThis.localStorage.getItem(STORAGE_KEY) !== '0';
  } catch (error) {
    return true;
  }
}

function writeEnabled(value) {
  writeRaw(STORAGE_KEY, value ? '1' : '0');
}

function readSettings() {
  let parsed = null;
  try {
    parsed = JSON.parse(readRaw(SETTINGS_KEY) || 'null');
  } catch (error) {
    parsed = null;
  }
  return {
    apiKey: parsed && typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
    model: parsed && typeof parsed.model === 'string' ? LLM.sanitizeModel(parsed.model) : LLM.DEFAULT_MODEL,
    autoUpdateGlossary: parsed && typeof parsed.autoUpdateGlossary === 'boolean' ? parsed.autoUpdateGlossary : true
  };
}

function writeSettings(settings) {
  writeRaw(SETTINGS_KEY, JSON.stringify({
    apiKey: settings && typeof settings.apiKey === 'string' ? settings.apiKey : '',
    model: settings ? LLM.sanitizeModel(settings.model) : LLM.DEFAULT_MODEL,
    autoUpdateGlossary: settings ? settings.autoUpdateGlossary !== false : true
  }));
}

function readCache() {
  let parsed = null;
  try {
    parsed = JSON.parse(readRaw(CACHE_KEY) || 'null');
  } catch (error) {
    parsed = null;
  }
  return LLM.normalizeCache(parsed);
}

function writeCache(cache) {
  writeRaw(CACHE_KEY, JSON.stringify(cache));
}

function lookupLocal(text) {
  const candidates = LLM.lookupCandidates(text);
  for (let i = 0; i < candidates.length; i += 1) {
    const entry = TermLensCore.lookup(candidates[i]);
    if (entry) return entry;
  }
  return null;
}

function truncateTitle(text) {
  const value = String(text || '');
  return value.length > 80 ? value.slice(0, 80) + '…' : value;
}

function llmErrorText(t, code) {
  const key = 'llm.error.' + (code || 'unknown');
  const text = t(key);
  return typeof text === 'string' && text !== key ? text : t('llm.error.unknown');
}

function composeLocalBody(result) {
  if (!result) return '';
  const parts = [];
  if (result.oneLiner) parts.push(result.oneLiner);
  if (result.detail) parts.push(result.detail);
  return parts.join('\n\n');
}

function shortExplanation(text) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (normalized.length <= 120) return normalized;
  const cut = normalized.slice(0, 120);
  let end = -1;
  const punctuation = '。！？；.!?;';
  for (let i = 0; i < punctuation.length; i += 1) {
    const index = cut.lastIndexOf(punctuation.charAt(i));
    if (index > end) end = index;
  }
  if (end >= 40) return cut.slice(0, end + 1);
  return cut.replace(/[\s,，、;；:：]+$/, '') + '…';
}

/* 只根据锚点与视口尺寸计算浮卡位置；内部滚动与高度封顶由渲染层应用。 */
function computeFloatingLayout(anchor, viewport) {
  const margin = 8;
  const gap = 8;
  const minSideSpace = 120;
  const vw = Math.max(0, Number(viewport && viewport.width) || 0);
  const vh = Math.max(0, Number(viewport && viewport.height) || 0);
  const maxWidth = Math.max(0, Math.min(344, vw - margin * 2));
  let left = margin;
  if (maxWidth > 0) {
    left = Math.min(Math.max(Number(anchor.left) || 0, margin), Math.max(margin, vw - margin - maxWidth));
  }
  const bottomLimit = vh - margin;
  const spaceBelow = bottomLimit - (Number(anchor.bottom) || 0) - gap;
  const spaceAbove = (Number(anchor.top) || 0) - margin - gap;
  if (spaceBelow < minSideSpace && spaceAbove < minSideSpace) {
    return {
      placement: 'viewport',
      left: left,
      maxWidth: maxWidth,
      top: margin,
      bottom: null,
      maxHeight: Math.max(0, vh - margin * 2)
    };
  }
  if (spaceBelow >= spaceAbove) {
    return {
      placement: 'below',
      left: left,
      maxWidth: maxWidth,
      top: (Number(anchor.bottom) || 0) + gap,
      bottom: null,
      maxHeight: Math.max(0, Math.min(spaceBelow, vh - margin * 2))
    };
  }
  return {
    placement: 'above',
    left: left,
    maxWidth: maxWidth,
    top: null,
    bottom: vh - (Number(anchor.top) || 0) + gap,
    maxHeight: Math.max(0, Math.min(spaceAbove, vh - margin * 2))
  };
}

function anchorRectFor(card) {
  if (card && card.anchorRange && typeof card.anchorRange.getBoundingClientRect === 'function') {
    try {
      const rect = card.anchorRange.getBoundingClientRect();
      if (rect && (rect.width || rect.height)) {
        return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
      }
    } catch (error) {
      // 节点重渲染后 Range 可能失效，回退到打开卡片时记录的坐标。
    }
  }
  if (!card) return { left: 0, top: 0, right: 0, bottom: 0 };
  return { left: card.left, top: card.top, right: card.right, bottom: card.bottom };
}

let enabled = readEnabled();
let activeCard = null;
let requestSeq = 0;
let selectionInfo = EMPTY_SELECTION;
const enabledListeners = new Set();
const cardListeners = new Set();
const selectionListeners = new Set();
let glossaryState = {
  version: (typeof TermLensBundledFeed !== 'undefined' && TermLensBundledFeed && typeof TermLensBundledFeed.version === 'string')
    ? TermLensBundledFeed.version
    : '',
  updatedAt: (typeof TermLensBundledFeed !== 'undefined' && TermLensBundledFeed && typeof TermLensBundledFeed.updatedAt === 'string')
    ? TermLensBundledFeed.updatedAt
    : '',
  source: 'bundled',
  checkedAt: 0,
  autoUpdateGlossary: readSettings().autoUpdateGlossary,
  statusKey: '',
  busy: false
};
const glossaryListeners = new Set();

function emit(listeners) {
  listeners.forEach(function (listener) {
    try {
      listener();
    } catch (error) {
      // 单个订阅者出错不应阻断其他订阅者。
    }
  });
}

function subscribeEnabled(listener) {
  enabledListeners.add(listener);
  return function () { enabledListeners.delete(listener); };
}

function getEnabledSnapshot() {
  return enabled;
}

function subscribeCard(listener) {
  cardListeners.add(listener);
  return function () { cardListeners.delete(listener); };
}

function getCardSnapshot() {
  return activeCard;
}

function subscribeSelection(listener) {
  selectionListeners.add(listener);
  return function () { selectionListeners.delete(listener); };
}

function getSelectionSnapshot() {
  return selectionInfo;
}

function subscribeGlossary(listener) {
  glossaryListeners.add(listener);
  return function () { glossaryListeners.delete(listener); };
}

function getGlossarySnapshot() {
  return glossaryState;
}

function setGlossaryState(patch) {
  glossaryState = Object.assign({}, glossaryState, patch);
  emit(glossaryListeners);
}

function readViewportSize() {
  if (typeof window === 'undefined') return { width: 1024, height: 768 };
  const width = Number(window.innerWidth);
  const height = Number(window.innerHeight);
  return {
    width: width > 0 ? width : 1024,
    height: height > 0 ? height : 768
  };
}

let viewportState = readViewportSize();
const viewportListeners = new Set();
let readerOpen = false;
const readerListeners = new Set();

function subscribeViewport(listener) {
  viewportListeners.add(listener);
  return function () { viewportListeners.delete(listener); };
}

function getViewportSnapshot() {
  return viewportState;
}

function updateViewport() {
  const next = readViewportSize();
  if (next.width === viewportState.width && next.height === viewportState.height) return;
  viewportState = next;
  emit(viewportListeners);
}

function subscribeReader(listener) {
  readerListeners.add(listener);
  return function () { readerListeners.delete(listener); };
}

function getReaderSnapshot() {
  return readerOpen;
}

function setReaderOpen(next) {
  const value = !!next;
  if (readerOpen === value) return;
  readerOpen = value;
  emit(readerListeners);
}

function sameRect(a, b) {
  if (!a || !b) return !a && !b;
  return a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;
}

function setSelectionInfo(next) {
  const value = next || EMPTY_SELECTION;
  if (selectionInfo.valid === value.valid
    && selectionInfo.text === value.text
    && selectionInfo.context === value.context
    && sameRect(selectionInfo.rect, value.rect)) return;
  selectionInfo = value;
  emit(selectionListeners);
}

function setActiveCard(next) {
  if (next === null && activeCard === null) return;
  activeCard = next;
  emit(cardListeners);
}

function closeCard() {
  requestSeq += 1;
  setReaderOpen(false);
  if (activeCard !== null) setActiveCard(null);
}

async function requestHostJson(route, payload, timeoutMs) {
  if (typeof globalThis.fetch !== 'function') return { ok: false, code: 'NETWORK' };
  const abort = typeof AbortController === 'function' ? new AbortController() : null;
  const timeout = abort ? setTimeout(function () { abort.abort(); }, timeoutMs) : 0;
  let response;
  try {
    response = await globalThis.fetch(route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: abort ? abort.signal : undefined
    });
  } catch (error) {
    if (timeout) clearTimeout(timeout);
    const aborted = error && (error.name === 'AbortError' || error.name === 'TimeoutError');
    return { ok: false, code: aborted ? 'TIMEOUT' : 'NETWORK' };
  }
  if (timeout) clearTimeout(timeout);
  const contentType = response && response.headers && typeof response.headers.get === 'function'
    ? String(response.headers.get('content-type') || '')
    : '';
  if (contentType && contentType.toLowerCase().indexOf('application/json') === -1) {
    return { ok: false, code: 'HOST_ROUTE_MISSING' };
  }
  let data;
  try {
    data = await response.json();
  } catch (error) {
    return { ok: false, code: 'BAD_RESPONSE' };
  }
  if (!data || typeof data !== 'object') return { ok: false, code: 'BAD_RESPONSE' };
  return data;
}

function requestHostExplain(payload) {
  return requestHostJson(HOST_ROUTE, payload, 32000);
}

function requestHostGlossary(payload) {
  return requestHostJson(GLOSSARY_ROUTE, payload, 16000);
}

/* 把当前 DOM 中的已渲染聊天文本与本地词表做匹配，并维护高亮与点击命中。不修改任何聊天 DOM。 */
const controller = (function () {
  let started = false;
  let matches = [];
  let observer = null;
  let timer = 0;
  let selectionTimer = 0;

  function scan() {
    const scope = document.querySelector(CHAT_SCOPE);
    if (!scope) return [];
    const result = [];
    const roots = scope.querySelectorAll(SOURCE_SELECTOR);
    for (let r = 0; r < roots.length; r += 1) {
      const root = roots[r];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
      let node;
      while ((node = walker.nextNode())) {
        const parent = node.parentElement;
        if (!parent || parent.isContentEditable) continue;
        if (parent.closest(SOURCE_SELECTOR) !== root) continue;
        if (parent.closest(SKIP_SELECTOR)) continue;
        const text = node.nodeValue || '';
        if (!text.trim()) continue;
        const hits = TermLensCore.scan(text);
        for (let i = 0; i < hits.length; i += 1) {
          const hit = hits[i];
          try {
            const range = document.createRange();
            range.setStart(node, hit.start);
            range.setEnd(node, hit.end);
            result.push({ range: range, entryId: hit.entryId, term: hit.term });
          } catch (error) {
            // 扫描期间文本节点被替换时跳过。
          }
          if (result.length >= MAX_MATCHES) return result;
        }
      }
    }
    return result;
  }

  function applyHighlight() {
    if (!supportsHighlight()) return;
    try {
      globalThis.CSS.highlights.delete(HL_NAME);
      if (matches.length === 0) return;
      const highlight = new globalThis.Highlight();
      for (let i = 0; i < matches.length; i += 1) highlight.add(matches[i].range);
      globalThis.CSS.highlights.set(HL_NAME, highlight);
    } catch (error) {
      matches = [];
    }
  }

  function rescan() {
    timer = 0;
    if (!started) return;
    matches = [];
    if (supportsHighlight()) globalThis.CSS.highlights.delete(HL_NAME);
    matches = scan();
    if (matches.length) applyHighlight();
  }

  function scheduleRescan() {
    if (!started || timer) return;
    timer = setTimeout(rescan, RESCAN_DELAY);
  }

  function onMutations(records) {
    for (let i = 0; i < records.length; i += 1) {
      const record = records[i];
      const target = record.target;
      const element = target.nodeType === 1 ? target : target.parentElement;
      if (element && element.closest(CHAT_SCOPE)) {
        scheduleRescan();
        return;
      }
      for (let j = 0; j < record.addedNodes.length; j += 1) {
        const added = record.addedNodes[j];
        if (added.nodeType !== 1) continue;
        if (added.matches(CHAT_SCOPE) || added.querySelector(CHAT_SCOPE)) {
          scheduleRescan();
          return;
        }
      }
    }
  }

  function findMatchAt(x, y) {
    const candidates = [];
    try {
      if (typeof document.caretRangeFromPoint === 'function') {
        const range = document.caretRangeFromPoint(x, y);
        if (range && range.startContainer && range.startContainer.nodeType === 3) {
          candidates.push({ node: range.startContainer, offset: range.startOffset });
        }
      }
    } catch (error) { /* 非文本区域可能抛错。 */ }
    try {
      if (typeof document.caretPositionFromPoint === 'function') {
        const position = document.caretPositionFromPoint(x, y);
        if (position && position.offsetNode && position.offsetNode.nodeType === 3) {
          candidates.push({ node: position.offsetNode, offset: position.offset });
        }
      }
    } catch (error) { /* 同上。 */ }
    for (let c = 0; c < candidates.length; c += 1) {
      const candidate = candidates[c];
      for (let i = 0; i < matches.length; i += 1) {
        const match = matches[i];
        if (match.range.startContainer === candidate.node
          && candidate.offset >= match.range.startOffset
          && candidate.offset <= match.range.endOffset) {
          return match;
        }
      }
    }
    return null;
  }

  function elementFor(node) {
    if (!node) return null;
    if (node.nodeType === 1) return node;
    return node.parentElement || null;
  }

  function insideChat(node) {
    const element = elementFor(node);
    return !!(element && typeof element.closest === 'function' && element.closest(CHAT_SCOPE));
  }

  function readChatSelection() {
    const selection = globalThis.getSelection ? globalThis.getSelection() : null;
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    if (!insideChat(range.startContainer) || !insideChat(range.endContainer)) return null;
    const startElement = elementFor(range.startContainer);
    if (!startElement || typeof startElement.closest !== 'function') return null;
    if (startElement.closest(SELECTION_SKIP_SELECTOR)) return null;
    const text = LLM.normalizeText(selection.toString());
    if (!text) return null;
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return null;
    let context = '';
    const contextRoot = startElement.closest(SOURCE_SELECTOR);
    if (contextRoot) {
      const full = String(contextRoot.textContent || '').replace(/\s+/g, ' ').trim();
      const index = full.indexOf(text);
      if (index >= 0) {
        context = full.slice(Math.max(0, index - 200), Math.min(full.length, index + text.length + 200));
      } else {
        context = full;
      }
      context = context.slice(0, LLM.MAX_CONTEXT);
    }
    return {
      text: text,
      context: context,
      rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
      range: range
    };
  }

  function updateSelection() {
    if (!started) {
      setSelectionInfo(EMPTY_SELECTION);
      return;
    }
    const info = readChatSelection();
    setSelectionInfo(info ? { text: info.text, context: info.context, rect: info.rect, range: info.range, valid: true } : EMPTY_SELECTION);
  }

  function scheduleSelectionUpdate() {
    if (!started || selectionTimer) return;
    selectionTimer = setTimeout(function () {
      selectionTimer = 0;
      updateSelection();
    }, SELECTION_DELAY);
  }

  function onSelectionChange() {
    scheduleSelectionUpdate();
  }

  function onSelectionEvent(event) {
    const target = event && event.target;
    if (target && typeof target.closest === 'function'
      && target.closest('[data-termlens-card],[data-termlens-reader]')) return;
    scheduleSelectionUpdate();
  }

  function presentCard(card) {
    requestSeq += 1;
    setReaderOpen(false);
    setActiveCard(card);
    return requestSeq;
  }

  function contextForRange(range, text) {
    const startElement = elementFor(range && range.startContainer);
    if (!startElement || typeof startElement.closest !== 'function') return '';
    const contextRoot = startElement.closest(SOURCE_SELECTOR);
    if (!contextRoot) return '';
    const full = String(contextRoot.textContent || '').replace(/\s+/g, ' ').trim();
    const needle = String(text || '');
    const index = full.indexOf(needle);
    let context = full;
    if (index >= 0) context = full.slice(Math.max(0, index - 200), Math.min(full.length, index + needle.length + 200));
    return context.slice(0, LLM.MAX_CONTEXT);
  }

  function showTermCard(match) {
    const rect = match.range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return;
    const result = TermLensCore.explain(match.entryId, match.term);
    const inputRect = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    const viewport = readViewportSize();
    presentCard({
      kind: 'explain',
      title: result.title || match.term,
      definition: composeLocalBody(result),
      summary: result.oneLiner || composeLocalBody(result),
      example: result.example || '',
      volatile: !!result.volatile,
      category: result.category || '',
      sourceKey: 'card.source.local',
      left: rect.left,
      top: rect.top,
      bottom: rect.bottom,
      right: rect.right,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      anchorRange: match.range,
      inputText: match.term,
      inputContext: contextForRange(match.range, match.term),
      inputRect: inputRect,
      showAiDetailButton: result.source !== 'none',
      showRefreshButton: false,
      showReaderButton: !!(result.detail || result.example || result.volatile)
    });
  }

  function requestAi(info, force) {
    const text = LLM.normalizeText(info && info.text);
    if (!text) return;
    const rect = info.rect;
    const context = info.context || '';
    const viewport = readViewportSize();
    const base = {
      kind: 'explain',
      title: truncateTitle(text),
      category: '',
      left: rect.left,
      top: rect.top,
      bottom: rect.bottom,
      right: rect.right,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      anchorRange: info.range || null,
      inputText: text,
      inputContext: context,
      inputRect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
    };
    if (text.length > LLM.MAX_TEXT) {
      presentCard(Object.assign({}, base, {
        definitionKey: 'explain.tooLong',
        sourceKey: 'card.source.error'
      }));
      return;
    }
    const settings = readSettings();
    const apiKey = settings.apiKey.trim();
    if (!apiKey) {
      presentCard(Object.assign({}, base, {
        definitionKey: 'llm.error.NO_KEY',
        sourceKey: 'card.source.nokey',
        showSettingsButton: true
      }));
      return;
    }
    const model = settings.model || LLM.DEFAULT_MODEL;
    const cacheKey = LLM.cacheKey(model, text, context);
    if (!force) {
      const cached = LLM.cacheGet(readCache(), cacheKey);
      if (cached) {
        presentCard(Object.assign({}, base, {
          definition: cached,
          summary: shortExplanation(cached),
          sourceKey: 'card.source.cache',
          showRefreshButton: true,
          showReaderButton: true
        }));
        return;
      }
    }
    const token = ++requestSeq;
    setActiveCard(Object.assign({}, base, {
      definitionKey: 'explain.loading',
      sourceKey: 'card.source.loading',
      busy: true
    }));
    requestHostExplain({ apiKey: apiKey, model: model, text: text, context: context }).then(function (result) {
      if (token !== requestSeq) return;
      if (result && result.ok && typeof result.explanation === 'string' && result.explanation.trim()) {
        const explanation = result.explanation.trim();
        writeCache(LLM.cachePut(readCache(), cacheKey, explanation));
        setActiveCard(Object.assign({}, base, {
          definition: explanation,
          summary: shortExplanation(explanation),
          sourceKey: 'card.source.llm',
          busy: false,
          showRefreshButton: true,
          showReaderButton: true
        }));
        return;
      }
      const code = result && typeof result.code === 'string' ? result.code : 'HTTP_ERROR';
      const needsSettings = code === 'NO_KEY' || code === 'UNAUTHORIZED';
      setActiveCard(Object.assign({}, base, {
        errorCode: code,
        sourceKey: 'card.source.error',
        showSettingsButton: needsSettings,
        showRefreshButton: !needsSettings,
        busy: false
      }));
    });
  }

  function explainSelection() {
    if (!started) return;
    // 以点击瞬间的选区为准，避免 80ms 防抖尚未刷新时解释上一段旧选区。
    const live = readChatSelection();
    if (!live) return;
    setReaderOpen(false);
    updateSelection();
    const info = selectionInfo;
    if (!info || !info.valid) return;
    const text = LLM.normalizeText(info.text);
    if (!text) return;
    const local = lookupLocal(info.text);
    if (local) {
      const result = TermLensCore.explain(local.id, local.term);
      const viewport = readViewportSize();
      presentCard({
        kind: 'explain',
        title: result.title || text,
        definition: composeLocalBody(result),
        summary: result.oneLiner || composeLocalBody(result),
        example: result.example || '',
        volatile: !!result.volatile,
        category: result.category || '',
        sourceKey: 'card.source.local',
        left: info.rect.left,
        top: info.rect.top,
        bottom: info.rect.bottom,
        right: info.rect.right,
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
        anchorRange: live.range || null,
        inputText: local.term,
        inputContext: info.context,
        inputRect: { left: info.rect.left, top: info.rect.top, right: info.rect.right, bottom: info.rect.bottom },
        showAiDetailButton: result.source !== 'none',
        showReaderButton: !!(result.detail || result.example || result.volatile)
      });
      return;
    }
    requestAi({ text: text, context: info.context, rect: info.rect, range: live.range || null }, false);
  }

  function explainWithAi(force) {
    if (!activeCard || !activeCard.inputText) return;
    const rect = activeCard.inputRect || {
      left: activeCard.left,
      top: activeCard.top,
      right: activeCard.right,
      bottom: activeCard.bottom
    };
    requestAi({ text: activeCard.inputText, context: activeCard.inputContext || '', rect: rect, range: activeCard.anchorRange || null }, force === true);
  }

  function openSettings() {
    presentCard({ kind: 'settings' });
  }

  function onClick(event) {
    if (!started || event.button !== 0) return;
    const target = event.target;
    if (target && typeof target.closest === 'function'
      && target.closest('[data-termlens-card],[data-termlens-reader]')) return;
    const selection = globalThis.getSelection ? globalThis.getSelection() : null;
    if (selection && !selection.isCollapsed) {
      closeCard();
      return;
    }
    if (event.detail > 1) {
      closeCard();
      return;
    }
    const match = findMatchAt(event.clientX, event.clientY);
    if (match) {
      event.preventDefault();
      event.stopPropagation();
      showTermCard(match);
      return;
    }
    closeCard();
  }

  function onKeyDown(event) {
    if (event.key !== 'Escape') return;
    if (readerOpen) {
      setReaderOpen(false);
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (activeCard) {
      closeCard();
      event.preventDefault();
      event.stopPropagation();
    }
  }

  function onViewportChange(event) {
    const target = event && event.target;
    if (target && typeof target.closest === 'function'
      && target.closest('[data-termlens-card],[data-termlens-reader]')) return;
    if (activeCard) closeCard();
  }

  function onResize() {
    updateViewport();
  }

  function start() {
    if (started || !supportsHighlight()) return;
    if (typeof document === 'undefined') return;
    started = true;
    updateViewport();
    observer = new MutationObserver(onMutations);
    observer.observe(document.body || document.documentElement, { childList: true, subtree: true, characterData: true });
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('mouseup', onSelectionEvent, true);
    window.addEventListener('scroll', onViewportChange, true);
    window.addEventListener('resize', onResize, true);
    if (globalThis.visualViewport && typeof globalThis.visualViewport.addEventListener === 'function') {
      globalThis.visualViewport.addEventListener('resize', onResize);
    }
    rescan();
    updateSelection();
  }

  function stop() {
    if (!started) return;
    started = false;
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (timer) {
      clearTimeout(timer);
      timer = 0;
    }
    if (selectionTimer) {
      clearTimeout(selectionTimer);
      selectionTimer = 0;
    }
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('selectionchange', onSelectionChange);
    document.removeEventListener('mouseup', onSelectionEvent, true);
    window.removeEventListener('scroll', onViewportChange, true);
    window.removeEventListener('resize', onResize, true);
    if (globalThis.visualViewport && typeof globalThis.visualViewport.removeEventListener === 'function') {
      globalThis.visualViewport.removeEventListener('resize', onResize);
    }
    setSelectionInfo(EMPTY_SELECTION);
    closeCard();
    matches = [];
    if (supportsHighlight()) globalThis.CSS.highlights.delete(HL_NAME);
  }

  function sync() {
    if (enabled) start();
    else stop();
  }

  function dispose() {
    stop();
  }

  return {
    sync: sync,
    dispose: dispose,
    explainSelection: explainSelection,
    explainWithAi: explainWithAi,
    refresh: function () {
      if (started) rescan();
    },
    openSettings: openSettings,
    openReader: function () {
      if (!activeCard || activeCard.kind !== 'explain') return;
      setReaderOpen(true);
    },
    closeReader: function () { setReaderOpen(false); },
    closeCard: closeCard
  };
})();

function applyGlossaryFeed(feed, source) {
  try {
    if (typeof TermLensEngine === 'undefined' || !TermLensEngine
      || typeof TermLensEngine.validateGlossaryFeed !== 'function'
      || typeof TermLensEngine.createTermLens !== 'function') return false;
    const checked = TermLensEngine.validateGlossaryFeed(feed);
    if (!checked || !checked.ok) return false;
    TermLensFeed = checked.feed;
    TermLensCore = TermLensEngine.createTermLens(checked.feed.entries);
    setGlossaryState({
      version: checked.feed.version,
      updatedAt: checked.feed.updatedAt,
      source: source || 'remote'
    });
    controller.refresh();
    return true;
  } catch (error) {
    return false;
  }
}

async function refreshGlossaryFromHost(options) {
  const opts = options || {};
  const settings = readSettings();
  const payload = opts.check
    ? { action: 'check', autoUpdate: settings.autoUpdateGlossary, force: opts.force === true }
    : { action: 'get' };
  if (opts.check) setGlossaryState({ busy: true, statusKey: opts.silent ? '' : 'settings.glossaryChecking' });
  const result = await requestHostGlossary(payload);
  if (!result || !result.ok) {
    const code = result && typeof result.code === 'string' ? result.code : 'BAD_RESPONSE';
    setGlossaryState({
      busy: false,
      statusKey: opts.silent ? '' : 'glossary.error.' + code,
      autoUpdateGlossary: settings.autoUpdateGlossary
    });
    return result;
  }
  if (result.feed) applyGlossaryFeed(result.feed, opts.check && result.updated ? 'remote' : (result.source || 'cache'));
  let statusKey = glossaryState.statusKey;
  if (opts.check) {
    if (opts.silent) statusKey = '';
    else if (result.skipped && result.code === 'AUTO_DISABLED') statusKey = 'settings.glossaryDisabled';
    else if (result.skipped) statusKey = 'settings.glossaryLatest';
    else statusKey = result.updated ? 'settings.glossaryUpdated' : 'settings.glossaryLatest';
  }
  setGlossaryState({
    busy: false,
    statusKey: statusKey,
    checkedAt: typeof result.checkedAt === 'number' ? result.checkedAt : glossaryState.checkedAt,
    autoUpdateGlossary: settings.autoUpdateGlossary
  });
  return result;
}

function setEnabled(next) {
  const value = !!next;
  if (enabled === value) return;
  enabled = value;
  writeEnabled(value);
  controller.sync();
  if (!value) controller.closeCard();
  emit(enabledListeners);
}

const buttonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  height: '28px',
  padding: '0 10px',
  borderRadius: '8px',
  border: '1px solid var(--dsw-alias-border-l2)',
  background: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: '12px',
  lineHeight: '1',
  fontFamily: 'inherit',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  userSelect: 'none'
};

function buttonStyleFor(disabled) {
  return disabled
    ? Object.assign({}, buttonStyle, { opacity: 0.5, cursor: 'default' })
    : buttonStyle;
}

function Toggle(props) {
  const on = React.useSyncExternalStore(subscribeEnabled, getEnabledSnapshot);
  const selection = React.useSyncExternalStore(subscribeSelection, getSelectionSnapshot);
  const supported = supportsHighlight();
  const t = props.t;
  const title = supported ? t(on ? 'toggle.on' : 'toggle.off') : t('toggle.unsupported');
  const explainDisabled = !on || !supported || !selection.valid;
  let explainTitle = t('explain.disabled');
  if (!supported) explainTitle = t('toggle.unsupported');
  else if (on && selection.valid) {
    explainTitle = selection.text.length > LLM.MAX_TEXT ? t('explain.tooLong') : t('explain.ready');
  }
  return h(React.Fragment, null,
    h('style', null, HIGHLIGHT_CSS),
    h('span', {
      style: { display: 'inline-flex', alignItems: 'center', gap: '6px' }
    },
      h('button', {
        type: 'button',
        'data-termlens-toggle': '',
        'aria-pressed': on,
        title: title,
        disabled: false,
        onClick: function () { setEnabled(!on); },
        style: buttonStyle
      },
        h('span', {
          'aria-hidden': true,
          style: {
            display: 'inline-block',
            width: '7px',
            height: '7px',
            borderRadius: '50%',
            background: on
              ? 'var(--dsw-alias-state-success-primary)'
              : 'var(--dsw-alias-state-idle-primary)',
            opacity: supported ? 1 : 0.4
          }
        }, null),
        h('span', null, t('toggle.label'))
      ),
      h('button', {
        type: 'button',
        'data-termlens-explain': '',
        disabled: explainDisabled,
        title: explainTitle,
        onClick: function () { controller.explainSelection(); },
        onMouseDown: function (event) { event.preventDefault(); },
        onPointerDown: function (event) { event.preventDefault(); },
        style: buttonStyleFor(explainDisabled)
      }, t('explain.label')),
      h('button', {
        type: 'button',
        'data-termlens-settings': '',
        title: t('settings.label'),
        'aria-label': t('settings.label'),
        onClick: function () { controller.openSettings(); },
        style: buttonStyle
      }, t('settings.open'))
    )
  );
}

function SettingsCard(props) {
  const t = props.t;
  const glossary = React.useSyncExternalStore(subscribeGlossary, getGlossarySnapshot);
  const viewport = React.useSyncExternalStore(subscribeViewport, getViewportSnapshot);
  const initial = readSettings();
  const settingsState = React.useState(function () {
    return { apiKey: initial.apiKey, model: initial.model, autoUpdateGlossary: initial.autoUpdateGlossary };
  });
  const draft = settingsState[0];
  const setDraft = settingsState[1];
  const cacheState = React.useState(function () { return LLM.cacheSize(readCache()); });
  const cacheCount = cacheState[0];
  const setCacheCount = cacheState[1];
  const statusState = React.useState('');
  const status = statusState[0];
  const setStatus = statusState[1];
  const updateField = function (field, value) {
    setDraft(function (previous) {
      const next = Object.assign({}, previous);
      next[field] = value;
      return next;
    });
  };
  const save = function () {
    const key = String(draft.apiKey || '').trim();
    if (key.length > LLM.MAX_API_KEY) {
      setStatus(t('settings.keyTooLong'));
      return;
    }
    writeSettings({ apiKey: key, model: draft.model, autoUpdateGlossary: draft.autoUpdateGlossary !== false });
    setGlossaryState({ autoUpdateGlossary: draft.autoUpdateGlossary !== false });
    controller.closeCard();
  };
  const clearKey = function () {
    writeSettings({ apiKey: '', model: draft.model, autoUpdateGlossary: draft.autoUpdateGlossary !== false });
    updateField('apiKey', '');
    setStatus(t('settings.clearKey'));
  };
  const clearCache = function () {
    writeCache({ entries: {} });
    setCacheCount(0);
    setStatus(t('settings.clearCache'));
  };
  const vw = viewport.width;
  const vh = viewport.height;
  const margin = 8;
  const width = Math.max(0, Math.min(400, vw - margin * 2));
  const left = Math.max(margin, Math.round((vw - width) / 2));
  const minHeight = Math.min(220, Math.max(0, vh - margin * 2));
  const top = Math.max(margin, Math.min(Math.round(vh * 0.18), Math.max(margin, vh - margin - minHeight)));
  const maxHeight = Math.max(0, vh - top - margin);
  const inputStyle = {
    width: '100%',
    boxSizing: 'border-box',
    height: '32px',
    padding: '0 8px',
    borderRadius: '6px',
    border: '1px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-base)',
    color: 'var(--dsw-alias-label-primary)',
    fontFamily: 'inherit',
    fontSize: '12px'
  };
  const primaryButtonStyle = Object.assign({}, buttonStyle, {
    background: 'var(--dsw-alias-brand-primary)',
    borderColor: 'var(--dsw-alias-brand-primary)',
    color: 'var(--dsw-alias-bg-base)'
  });
  const dangerButtonStyle = Object.assign({}, buttonStyle, {
    color: 'var(--dsw-alias-state-error-primary)'
  });
  let glossaryStatus = '';
  if (glossary.statusKey) {
    if (glossary.statusKey.indexOf('glossary.error.') === 0) {
      const errorCode = glossary.statusKey.slice('glossary.error.'.length);
      const key = 'glossary.error.' + errorCode;
      const text = t(key);
      glossaryStatus = typeof text === 'string' && text !== key ? text : t('glossary.error.unknown');
    } else {
      glossaryStatus = t(glossary.statusKey);
    }
  }
  return h('div', {
    'data-termlens-card': '',
    'data-termlens-settings-card': '',
    role: 'dialog',
    'aria-label': t('settings.title'),
    style: {
      position: 'fixed',
      left: left + 'px',
      top: top + 'px',
      width: width + 'px',
      maxHeight: maxHeight + 'px',
      overflowY: 'auto',
      overscrollBehavior: 'contain',
      boxSizing: 'border-box',
      padding: '14px',
      borderRadius: '10px',
      border: '1px solid var(--dsw-alias-border-l2)',
      background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
      color: 'var(--dsw-alias-label-primary)',
      boxShadow: '0 12px 32px rgba(0, 0, 0, 0.28)',
      fontFamily: 'inherit',
      fontSize: '13px',
      lineHeight: '1.5',
      pointerEvents: 'auto',
      zIndex: 1100
    },
    onClick: function (event) { event.stopPropagation(); },
    onMouseDown: function (event) { event.stopPropagation(); },
    onPointerDown: function (event) { event.stopPropagation(); }
  },
    h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '8px' } },
      h('span', { style: { fontSize: '14px', fontWeight: 650 } }, t('settings.title')),
      h('button', {
        type: 'button',
        'aria-label': t('card.close'),
        title: t('card.close'),
        onClick: function (event) {
          event.preventDefault();
          controller.closeCard();
        },
        style: {
          flex: 'none',
          width: '24px',
          height: '24px',
          padding: '0',
          border: '0',
          borderRadius: '6px',
          background: 'transparent',
          color: 'var(--dsw-alias-label-tertiary)',
          font: '18px/1 system-ui, sans-serif',
          cursor: 'pointer'
        }
      }, '×')
    ),
    h('p', { style: { margin: '0 0 10px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, t('settings.description')),
    h('label', { style: { display: 'block', marginBottom: '8px' } },
      h('span', { style: { display: 'block', marginBottom: '4px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, t('settings.label')),
      h('input', {
        type: 'password',
        'data-termlens-key-input': '',
        value: draft.apiKey,
        placeholder: t('settings.keyPlaceholder'),
        autoComplete: 'off',
        spellCheck: false,
        onChange: function (event) { updateField('apiKey', event.target.value); },
        style: inputStyle
      })
    ),
    h('label', { style: { display: 'block', marginBottom: '10px' } },
      h('span', { style: { display: 'block', marginBottom: '4px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, 'Model'),
      h('select', {
        'data-termlens-model': '',
        value: draft.model,
        onChange: function (event) { updateField('model', event.target.value); },
        style: inputStyle
      }, LLM.MODELS.map(function (model) {
        return h('option', { key: model, value: model }, model);
      }))
    ),
    h('label', {
      style: {
        display: 'flex',
        alignItems: 'center',
        gap: '6px',
        marginBottom: '12px',
        fontSize: '11px',
        color: 'var(--dsw-alias-label-caption)'
      }
    },
      h('input', {
        type: 'checkbox',
        'data-termlens-auto-update': '',
        checked: draft.autoUpdateGlossary !== false,
        onChange: function (event) { updateField('autoUpdateGlossary', !!event.target.checked); }
      }),
      h('span', null, t('settings.autoUpdate'))
    ),
    h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px' } },
      h('button', { type: 'button', 'data-termlens-save': '', onClick: save, style: primaryButtonStyle }, t('settings.save')),
      h('button', { type: 'button', 'data-termlens-cancel': '', onClick: function () { controller.closeCard(); }, style: buttonStyle }, t('settings.cancel')),
      h('button', { type: 'button', 'data-termlens-clear-key': '', onClick: clearKey, style: dangerButtonStyle }, t('settings.clearKey'))
    ),
    h('div', { style: { paddingTop: '8px', marginBottom: '8px', borderTop: '1px solid var(--dsw-alias-border-l1)' } },
      h('div', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-caption)' } },
        t('settings.glossaryCurrent') + ': ' + (glossary.version || '-')
          + (glossary.updatedAt ? ' · ' + String(glossary.updatedAt).slice(0, 10) : '')
      ),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '5px' } },
        h('button', {
          type: 'button',
          'data-termlens-check-glossary': '',
          disabled: !!glossary.busy,
          onClick: function () { void refreshGlossaryFromHost({ check: true, force: true, silent: false }); },
          style: buttonStyleFor(!!glossary.busy)
        }, glossary.busy ? t('settings.glossaryChecking') : t('settings.glossaryCheck'))
      ),
      glossaryStatus
        ? h('p', { style: { margin: '5px 0 0', fontSize: '11px', color: 'var(--dsw-alias-label-caption)' } }, glossaryStatus)
        : null
    ),
    h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', paddingTop: '8px', borderTop: '1px solid var(--dsw-alias-border-l1)', fontSize: '11px', color: 'var(--dsw-alias-label-caption)' } },
      h('span', null, t('settings.cacheLabel') + ': ' + cacheCount + ' / ' + LLM.CACHE_LIMIT),
      h('button', { type: 'button', 'data-termlens-clear-cache': '', onClick: clearCache, style: buttonStyleFor(false) }, t('settings.clearCache')),
      h('a', {
        href: 'https://platform.deepseek.com/api_keys',
        target: '_blank',
        rel: 'noreferrer',
        style: { color: 'var(--dsw-alias-brand-primary)', textDecoration: 'none' }
      }, t('settings.getKey'))
    ),
    status ? h('p', { style: { margin: '8px 0 0', fontSize: '11px', color: 'var(--dsw-alias-label-caption)' } }, status) : null
  );
}

function TermCard(props) {
  const card = React.useSyncExternalStore(subscribeCard, getCardSnapshot);
  const on = React.useSyncExternalStore(subscribeEnabled, getEnabledSnapshot);
  const reading = React.useSyncExternalStore(subscribeReader, getReaderSnapshot);
  const viewport = React.useSyncExternalStore(subscribeViewport, getViewportSnapshot);
  const t = props.t;
  if (card && card.kind === 'settings') return withCardSurface(h(SettingsCard, { t: t }));
  if (!card || !on) return null;

  const title = card.titleKey ? t(card.titleKey) : (card.title || '');
  let body = card.definition || '';
  if (card.definitionKey) body = t(card.definitionKey);
  else if (card.errorCode) body = llmErrorText(t, card.errorCode);
  const summaryText = card.summary ? card.summary : body;
  const sourceKey = card.sourceKey || 'card.source.local';
  const resolvedSource = t(sourceKey);
  const finalSource = typeof resolvedSource === 'string' && resolvedSource !== sourceKey
    ? resolvedSource
    : t('card.source.local');
  const anchor = anchorRectFor(card);
  const layout = computeFloatingLayout(anchor, viewport);
  const openReader = !!(card.kind === 'explain' && card.showReaderButton);
  const readingCard = reading && card.kind === 'explain';
  const stopPropagation = function (event) { event.stopPropagation(); };
  const smallButton = Object.assign({}, buttonStyle, { height: '22px', padding: '0 8px', fontSize: '11px' });
  const closeStyle = {
    flex: 'none',
    width: '24px',
    height: '24px',
    padding: '0',
    border: '0',
    borderRadius: '6px',
    background: 'transparent',
    color: 'var(--dsw-alias-label-tertiary)',
    font: '18px/1 system-ui, sans-serif',
    cursor: 'pointer'
  };
  const paragraphStyle = {
    margin: '0',
    fontSize: '13px',
    lineHeight: '1.6',
    color: 'var(--dsw-alias-label-secondary)',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word'
  };
  const exampleStyle = {
    margin: '6px 0 0',
    paddingLeft: '8px',
    borderLeft: '2px solid var(--dsw-alias-border-l1)',
    fontSize: '12px',
    lineHeight: '1.55',
    color: 'var(--dsw-alias-label-secondary)',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word'
  };
  const volatileStyle = {
    margin: '6px 0 0',
    fontSize: '11px',
    lineHeight: '1.45',
    color: 'var(--dsw-alias-label-caption)'
  };
  const footerStyle = {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '6px 10px',
    marginTop: '9px',
    paddingTop: '8px',
    borderTop: '1px solid var(--dsw-alias-border-l1)',
    fontSize: '11px',
    lineHeight: '1.4',
    color: 'var(--dsw-alias-label-caption)'
  };

  const footer = function (inReader) {
    return h('div', { style: footerStyle },
      card.category
        ? h('span', {
          style: {
            padding: '1px 7px',
            borderRadius: '999px',
            background: 'var(--dsw-alias-bg-layer-2)',
            color: 'var(--dsw-alias-label-secondary)',
            fontWeight: 600
          }
        }, card.category)
        : null,
      h('span', { style: { marginLeft: 'auto' } }, finalSource),
      !inReader && openReader
        ? h('button', {
          type: 'button',
          'data-termlens-card-expand': '',
          onClick: function (event) {
            event.preventDefault();
            controller.openReader();
          },
          style: smallButton
        }, t('card.expand'))
        : null,
      card.showAiDetailButton
        ? h('button', {
          type: 'button',
          'data-termlens-card-detail': '',
          onClick: function (event) {
            event.preventDefault();
            controller.explainWithAi(false);
          },
          style: smallButton
        }, t('explain.aiDetail'))
        : null,
      card.showRefreshButton
        ? h('button', {
          type: 'button',
          'data-termlens-card-refresh': '',
          disabled: !!card.busy,
          onClick: function (event) {
            event.preventDefault();
            controller.explainWithAi(true);
          },
          style: buttonStyleFor(!!card.busy)
        }, t('explain.refresh'))
        : null,
      card.showSettingsButton
        ? h('button', {
          type: 'button',
          'data-termlens-card-settings': '',
          onClick: function (event) {
            event.preventDefault();
            controller.openSettings();
          },
          style: smallButton
        }, t('explain.settings'))
        : null
    );
  };

  const floatCard = h('div', {
    'data-termlens-card': '',
    'data-termlens-floating-card': '',
    role: 'dialog',
    'aria-label': title,
    'aria-hidden': readingCard ? 'true' : undefined,
    'aria-busy': card.busy ? 'true' : 'false',
    style: {
      position: 'fixed',
      left: layout.left + 'px',
      top: layout.top === null ? 'auto' : (layout.top + 'px'),
      bottom: layout.bottom === null ? 'auto' : (layout.bottom + 'px'),
      width: 'max-content',
      maxWidth: layout.maxWidth + 'px',
      minWidth: Math.min(220, layout.maxWidth) + 'px',
      maxHeight: layout.maxHeight + 'px',
      overflow: 'hidden',
      display: 'flex',
      flexDirection: 'column',
      boxSizing: 'border-box',
      padding: '12px 14px 10px',
      borderRadius: '10px',
      border: '1px solid var(--dsw-alias-border-l2)',
      background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
      color: 'var(--dsw-alias-label-primary)',
      boxShadow: '0 12px 32px rgba(0, 0, 0, 0.28)',
      fontFamily: 'inherit',
      fontSize: '13px',
      lineHeight: '1.6',
      pointerEvents: 'auto',
      zIndex: 1000
    },
    onClick: stopPropagation,
    onMouseDown: stopPropagation,
    onPointerDown: stopPropagation
  },
    h('div', {
      style: {
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: '8px',
        marginBottom: '6px',
        flex: 'none'
      }
    },
      h('span', {
        style: {
          fontSize: '15px',
          fontWeight: 650,
          lineHeight: '1.35',
          wordBreak: 'break-word',
          display: '-webkit-box',
          WebkitBoxOrient: 'vertical',
          WebkitLineClamp: 2,
          overflow: 'hidden',
          minWidth: 0
        }
      }, title),
      h('button', {
        type: 'button',
        'data-termlens-card-close': '',
        'aria-label': t('card.close'),
        title: t('card.close'),
        onClick: function (event) {
          event.preventDefault();
          controller.closeCard();
        },
        style: closeStyle
      }, '×')
    ),
    h('div', {
      'data-termlens-card-scroll': '',
      style: {
        flex: '1 1 auto',
        minHeight: 0,
        overflowY: 'auto',
        overscrollBehavior: 'contain',
        margin: '0 -4px',
        padding: '0 4px'
      }
    },
      h('p', {
        style: Object.assign({}, paragraphStyle, {
          display: '-webkit-box',
          WebkitBoxOrient: 'vertical',
          WebkitLineClamp: 2,
          overflow: 'hidden'
        })
      }, summaryText)
    ),
    h('div', { style: { flex: 'none' } }, footer(false))
  );

  const readerCard = readingCard
    ? h('div', {
      'data-termlens-reader': '',
      role: 'presentation',
      style: {
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '12px',
        boxSizing: 'border-box',
        background: 'rgba(0, 0, 0, 0.35)',
        pointerEvents: 'auto'
      },
      onClick: function (event) {
        event.preventDefault();
        event.stopPropagation();
        controller.closeReader();
      },
      onMouseDown: function (event) { event.stopPropagation(); }
    },
      h('div', {
        'data-termlens-reader-panel': '',
        'data-termlens-card': '',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': title,
        style: {
          width: Math.max(0, Math.min(640, viewport.width - 24)) + 'px',
          maxHeight: Math.max(0, viewport.height - 24) + 'px',
          display: 'flex',
          flexDirection: 'column',
          boxSizing: 'border-box',
          padding: '16px 18px 14px',
          borderRadius: '12px',
          border: '1px solid var(--dsw-alias-border-l2)',
          background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
          color: 'var(--dsw-alias-label-primary)',
          boxShadow: '0 18px 48px rgba(0, 0, 0, 0.32)',
          fontFamily: 'inherit',
          fontSize: '14px',
          lineHeight: '1.65',
          overflow: 'hidden',
          pointerEvents: 'auto'
        },
        onClick: stopPropagation,
        onMouseDown: stopPropagation,
        onPointerDown: stopPropagation
      },
        h('div', {
          style: {
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: '10px',
            marginBottom: '10px',
            flex: 'none'
          }
        },
          h('span', {
            style: { fontSize: '18px', fontWeight: 650, lineHeight: '1.35', wordBreak: 'break-word' }
          }, title),
          h('button', {
            type: 'button',
            'data-termlens-reader-close': '',
            'aria-label': t('card.collapse'),
            title: t('card.collapse'),
            onClick: function (event) {
              event.preventDefault();
              controller.closeReader();
            },
            style: closeStyle
          }, '×')
        ),
        h('div', {
          'data-termlens-reader-scroll': '',
          style: {
            flex: '1 1 auto',
            minHeight: 0,
            overflowY: 'auto',
            overscrollBehavior: 'contain',
            margin: '0 -4px',
            padding: '0 4px'
          }
        },
          h('p', { style: Object.assign({}, paragraphStyle, { fontSize: '14px' }) }, body),
          card.example
            ? h('p', { style: exampleStyle }, t('card.example') + '：' + card.example)
            : null,
          card.volatile
            ? h('p', { style: volatileStyle }, t('card.volatile'))
            : null
        ),
        h('div', { style: { flex: 'none' } }, footer(true))
      )
    )
    : null;

  return withCardSurface(h(React.Fragment, null, floatCard, readerCard));
}
return {
  inject: ['slots', 'locale'],
  apply(ctx) {
    ctx.effect(function () {
      return ctx.locale.register(NS, {
        zh: ZH,
        en: EN,
        ja: EN,
        es: EN,
        fr: EN,
        de: EN,
        ru: EN,
        pt: EN
      });
    }, 'dsh-termlens: dictionaries');

    ctx.effect(function () {
      controller.sync();
      return function () { controller.dispose(); };
    }, 'dsh-termlens: highlighter');

    const initialSettings = readSettings();
    if (initialSettings.autoUpdateGlossary) {
      void refreshGlossaryFromHost({ check: true, force: false, silent: true });
    } else {
      void refreshGlossaryFromHost({ silent: true });
    }

    ctx.slots.inject('conversation.input.left', function () {
      return ctx.slots.register({
        name: 'conversation.input.left',
        id: 'termlens-toggle',
        order: 6,
        locale: NS
      }, Toggle);
    });

    ctx.slots.inject('shell.overlay', function () {
      return ctx.slots.register({
        name: 'shell.overlay',
        id: 'termlens-card',
        order: 100,
        locale: NS
      }, TermCard);
    });
  }
};
