/* TermLens 共享 LLM 工具：请求构造、DeepSeek 请求、错误码与本地缓存。
 * 无依赖；不读写存储（由调用方决定存哪里）。扩展后台、DSH 宿主与 DSH 客户端共用。
 * 默认不会自动联网：只有用户显式点击“解释选中”且已配置 API Key 时才由调用方发起请求。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TermLensLLM = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var VERSION = '0.2.0';
  var ENDPOINT = 'https://api.deepseek.com/chat/completions';
  var DEFAULT_MODEL = 'deepseek-chat';
  var MODELS = ['deepseek-chat', 'deepseek-reasoner'];
  var MAX_TEXT = 600;
  var MAX_CONTEXT = 1200;
  var MAX_API_KEY = 512;
  // 快速演进的领域隔几天就可能变化，缓存只保留 7 天；用户可随时点“重新获取”强制刷新。
  var CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  var CACHE_LIMIT = 100;
  var PROMPT_VERSION = 'v2';
  var EDGE_PUNCTUATION = /^[\s\u3000"'“”‘’()（）\[\]【】,，.。;；:：!！?？、]+|[\s\u3000"'“”‘’()（）\[\]【】,，.。;；:：!！?？、]+$/g;

  var SYSTEM_PROMPT = '你是术语解释助手。请用简体中文，针对“选中文本”，结合“上下文”，给出准确、有深度且易读的解释。要求：\n1. 先用一句话说明它的含义或身份；如果是术语/缩写，写出全称与通用定义。\n2. 解释它在本段语境中的具体所指、作用或影响，必要时补充关键机制、步骤或容易混淆的区别。\n3. 给出一个简短的具体例子或常见使用场景。\n4. 如涉及快速演进的领域（如 AI 模型、框架、版本、工具），明确说明你知识的时间范围，并提醒用户以官方最新文档确认；不确定或超出知识范围时直接说明，不要编造。\n5. 使用“1.”“2.”编号分段，只输出纯文本解释，不要标题、Markdown 代码块或引号。';

  function collapse(value) {
    return String(value).replace(/\s+/g, ' ').trim();
  }

  function normalizeText(value) {
    if (typeof value !== 'string') return '';
    return collapse(value);
  }

  function normalizeContext(value) {
    if (typeof value !== 'string') return '';
    return collapse(value).slice(0, MAX_CONTEXT);
  }

  // 本地词表查找名：先原文，再尝试去掉首尾标点后的文本。
  function lookupCandidates(value) {
    var normalized = normalizeText(value);
    var stripped = normalized.replace(EDGE_PUNCTUATION, '');
    if (!stripped || stripped === normalized) return normalized ? [normalized] : [];
    return [normalized, stripped];
  }

  function sanitizeModel(value) {
    return MODELS.indexOf(value) !== -1 ? value : DEFAULT_MODEL;
  }

  function validateInput(input) {
    var text = normalizeText(input && input.text);
    var context = normalizeContext(input && input.context);
    if (!text) return { ok: false, code: 'NO_TEXT' };
    if (text.length > MAX_TEXT) return { ok: false, code: 'TEXT_TOO_LONG' };
    return { ok: true, text: text, context: context };
  }

  function formatDate(now) {
    var date = new Date(typeof now === 'number' ? now : Date.now());
    if (isNaN(date.getTime())) date = new Date();
    var month = String(date.getMonth() + 1).padStart(2, '0');
    var day = String(date.getDate()).padStart(2, '0');
    return date.getFullYear() + '-' + month + '-' + day;
  }

  function buildMessages(text, context, now) {
    return [
      { role: 'system', content: SYSTEM_PROMPT },
      {
        role: 'user',
        content: '当前日期（供判断时效）：' + formatDate(now)
          + '\n\n选中文本：' + text
          + '\n\n上下文：' + (context || '（无）')
      }
    ];
  }

  function buildRequestBody(options) {
    return {
      model: sanitizeModel(options && options.model),
      messages: buildMessages(
        normalizeText(options && options.text),
        normalizeContext(options && options.context),
        options && options.now
      ),
      temperature: 0.4,
      max_tokens: 700,
      stream: false
    };
  }

  function mapStatus(status) {
    if (status === 400 || status === 422) return 'BAD_REQUEST';
    if (status === 401 || status === 403) return 'UNAUTHORIZED';
    if (status === 402) return 'INSUFFICIENT_BALANCE';
    if (status === 429) return 'RATE_LIMITED';
    if (status >= 500) return 'SERVER_ERROR';
    return 'HTTP_ERROR';
  }

  function extractExplanation(payload) {
    if (!payload || typeof payload !== 'object') return '';
    var choices = payload.choices;
    if (!Array.isArray(choices) || choices.length === 0) return '';
    var message = choices[0] && choices[0].message;
    return message && typeof message.content === 'string' ? message.content.trim() : '';
  }

  async function requestExplanation(options) {
    var input = validateInput(options || {});
    if (!input.ok) return input;
    var apiKey = options && typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
    if (!apiKey) return { ok: false, code: 'NO_KEY' };
    if (apiKey.length > MAX_API_KEY) return { ok: false, code: 'BAD_REQUEST' };
    var fetchImpl = options && typeof options.fetchImpl === 'function'
      ? options.fetchImpl
      : (typeof fetch === 'function' ? fetch : null);
    if (!fetchImpl) return { ok: false, code: 'NETWORK' };

    var body = buildRequestBody({
      model: options.model,
      text: input.text,
      context: input.context,
      now: options.now
    });
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 25000;
    var timeoutTimer = controller
      ? setTimeout(function () { controller.abort(); }, timeoutMs)
      : 0;
    var response;
    try {
      response = await fetchImpl(ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + apiKey
        },
        body: JSON.stringify(body),
        signal: controller ? controller.signal : undefined
      });
    } catch (error) {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      var aborted = error && (error.name === 'AbortError' || error.name === 'TimeoutError');
      return { ok: false, code: aborted ? 'TIMEOUT' : 'NETWORK' };
    }
    if (timeoutTimer) clearTimeout(timeoutTimer);

    var rawText = '';
    try {
      rawText = await response.text();
    } catch (error) {
      return { ok: false, code: 'NETWORK' };
    }
    if (!response.ok) return { ok: false, code: mapStatus(response.status), status: response.status };

    var payload = null;
    try {
      payload = rawText ? JSON.parse(rawText) : null;
    } catch (error) {
      payload = null;
    }
    var explanation = extractExplanation(payload);
    if (!explanation) return { ok: false, code: 'BAD_RESPONSE', status: response.status };
    return { ok: true, explanation: explanation };
  }

  // ---- 本地缓存（纯函数，持久化由调用方负责） ----

  function hash(value) {
    var text = String(value);
    var h1 = 2166136261;
    var h2 = 5381;
    for (var i = 0; i < text.length; i += 1) {
      var code = text.charCodeAt(i);
      h1 ^= code;
      h1 = Math.imul(h1, 16777619);
      h2 = (Math.imul(h2, 33) + code) | 0;
    }
    return (h1 >>> 0).toString(36) + '-' + (h2 >>> 0).toString(36);
  }

  function cacheKey(model, text, context) {
    return 'v' + PROMPT_VERSION + '-' + sanitizeModel(model) + '-'
      + hash(normalizeText(text) + '\u0000' + normalizeContext(context));
  }

  function normalizeCache(store) {
    var out = { entries: {} };
    if (!store || typeof store !== 'object' || !store.entries || typeof store.entries !== 'object') return out;
    var keys = Object.keys(store.entries);
    for (var i = 0; i < keys.length; i += 1) {
      var entry = store.entries[keys[i]];
      if (entry && typeof entry === 'object' && typeof entry.explanation === 'string' && typeof entry.ts === 'number') {
        out.entries[keys[i]] = { explanation: entry.explanation, ts: entry.ts };
      }
    }
    return out;
  }

  function cacheGet(store, key, now) {
    var cache = normalizeCache(store);
    var entry = cache.entries[key];
    if (!entry) return null;
    var current = typeof now === 'number' ? now : Date.now();
    if (current - entry.ts > CACHE_TTL_MS) return null;
    return entry.explanation;
  }

  function cachePut(store, key, explanation, now) {
    if (typeof explanation !== 'string' || !explanation) return normalizeCache(store);
    var cache = normalizeCache(store);
    var current = typeof now === 'number' ? now : Date.now();
    cache.entries[key] = { explanation: explanation, ts: current };
    var keys = Object.keys(cache.entries);
    for (var i = 0; i < keys.length; i += 1) {
      if (current - cache.entries[keys[i]].ts > CACHE_TTL_MS) delete cache.entries[keys[i]];
    }
    keys = Object.keys(cache.entries);
    if (keys.length > CACHE_LIMIT) {
      keys.sort(function (a, b) { return cache.entries[a].ts - cache.entries[b].ts; });
      for (var j = 0; j < keys.length - CACHE_LIMIT; j += 1) delete cache.entries[keys[j]];
    }
    return cache;
  }

  function cacheSize(store) {
    return Object.keys(normalizeCache(store).entries).length;
  }

  return {
    version: VERSION,
    ENDPOINT: ENDPOINT,
    DEFAULT_MODEL: DEFAULT_MODEL,
    MODELS: MODELS,
    MAX_TEXT: MAX_TEXT,
    MAX_CONTEXT: MAX_CONTEXT,
    MAX_API_KEY: MAX_API_KEY,
    CACHE_TTL_MS: CACHE_TTL_MS,
    CACHE_LIMIT: CACHE_LIMIT,
    PROMPT_VERSION: PROMPT_VERSION,
    formatDate: formatDate,
    normalizeText: normalizeText,
    normalizeContext: normalizeContext,
    lookupCandidates: lookupCandidates,
    sanitizeModel: sanitizeModel,
    validateInput: validateInput,
    buildMessages: buildMessages,
    buildRequestBody: buildRequestBody,
    mapStatus: mapStatus,
    extractExplanation: extractExplanation,
    requestExplanation: requestExplanation,
    cacheKey: cacheKey,
    normalizeCache: normalizeCache,
    cacheGet: cacheGet,
    cachePut: cachePut,
    cacheSize: cacheSize
  };
});
