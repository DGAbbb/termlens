/* TermLens 共享 LLM 工具：请求构造、DeepSeek 请求、错误码与本地缓存。
 * 无依赖；不读写存储（由调用方决定存哪里）。扩展后台、DSH 宿主与 DSH 客户端共用。
 * 默认不会自动联网：只有用户显式点击“解释选中”且已配置 API Key 时才由调用方发起请求。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TermLensLLM = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var VERSION = '0.1.0';
  var ENDPOINT = 'https://api.deepseek.com/chat/completions';
  var DEFAULT_MODEL = 'deepseek-chat';
  var MODELS = ['deepseek-chat', 'deepseek-reasoner'];
  var MAX_TEXT = 400;
  var MAX_CONTEXT = 600;
  var MAX_API_KEY = 512;
  var CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
  var CACHE_LIMIT = 100;
  var PROMPT_VERSION = 'v1';
  var EDGE_PUNCTUATION = /^[\s\u3000"'“”‘’()（）\[\]【】,，.。;；:：!！?？、]+|[\s\u3000"'“”‘’()（）\[\]【】,，.。;；:：!！?？、]+$/g;

  var SYSTEM_PROMPT = '你是术语解释助手。请用简体中文，针对“选中文本”，结合“上下文”，用 1 到 2 句简短的话解释它的含义；如果它是术语或缩写，先给出通用定义，再说明它在本段中的具体所指。只输出解释正文，不要标题、列表、Markdown 或引号。若上下文不足以判断，请直说需要更多上下文，不要编造。';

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

  function buildMessages(text, context) {
    return [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: '选中文本：' + text + '\n\n上下文：' + (context || '（无）') }
    ];
  }

  function buildRequestBody(options) {
    return {
      model: sanitizeModel(options && options.model),
      messages: buildMessages(normalizeText(options && options.text), normalizeContext(options && options.context)),
      temperature: 0.3,
      max_tokens: 260,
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

    var body = buildRequestBody({ model: options.model, text: input.text, context: input.context });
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
