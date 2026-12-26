/* TermLens 后台：工具栏开关、页面划词解释请求（DeepSeek BYOK，本地缓存）与词表更新。
 * 只有用户显式点击“解释选中”才会发起 LLM 网络请求；词表命中的词由内容脚本本地处理，不会到这里。
 * 词表更新默认每天最多检查一次（可在设置页关闭），失败时保留旧缓存并静默降级。
 */
importScripts('core.js', 'llm.js');

const STORAGE_KEY = 'termlens.sites';
const SETTINGS_KEY = 'termlens.settings';
const CACHE_KEY = 'termlens.cache';
const GLOSSARY_KEY = 'termlens.glossary';
const GLOSSARY_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const GLOSSARY_TIMEOUT_MS = 15000;
const LLM = globalThis.TermLensLLM;
const ENGINE = globalThis.TermLensEngine;
const BUNDLED_FEED = globalThis.TermLensFeed;

function storageGet(keys) {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get(keys, (data) => resolve(data || {}));
    } catch (error) {
      resolve({});
    }
  });
}

function storageSet(patch) {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.set(patch, () => resolve());
    } catch (error) {
      resolve();
    }
  });
}

async function readSettings() {
  const data = await storageGet(SETTINGS_KEY);
  const settings = data[SETTINGS_KEY] || {};
  return {
    apiKey: settings && typeof settings.apiKey === 'string' ? settings.apiKey : '',
    model: settings && typeof settings.model === 'string' ? LLM.sanitizeModel(settings.model) : LLM.DEFAULT_MODEL,
    autoUpdateGlossary: settings && typeof settings.autoUpdateGlossary === 'boolean' ? settings.autoUpdateGlossary : true,
  };
}

async function explainSelection(text, context, force) {
  const input = LLM.validateInput({ text, context });
  if (!input.ok) return input;
  const settings = await readSettings();
  const apiKey = settings.apiKey.trim();
  if (!apiKey) return { ok: false, code: 'NO_KEY' };

  const cacheKey = LLM.cacheKey(settings.model, input.text, input.context);
  const cacheData = await storageGet(CACHE_KEY);
  if (!force) {
    const cached = LLM.cacheGet(cacheData[CACHE_KEY], cacheKey);
    if (cached) return { ok: true, explanation: cached, cached: true };
  }

  const result = await LLM.requestExplanation({
    apiKey,
    model: settings.model,
    text: input.text,
    context: input.context,
  });
  if (!result.ok) return result;

  const nextCache = LLM.cachePut(cacheData[CACHE_KEY], cacheKey, result.explanation);
  const patch = {};
  patch[CACHE_KEY] = nextCache;
  await storageSet(patch);
  return { ok: true, explanation: result.explanation, cached: false };
}

function normalizeStoredGlossary(value) {
  if (!value || typeof value !== 'object') return { feed: null, checkedAt: 0 };
  const checkedAt = typeof value.checkedAt === 'number' ? value.checkedAt : 0;
  let feed = null;
  if (value.feed) {
    const checked = ENGINE.validateGlossaryFeed(value.feed);
    if (checked.ok) feed = checked.feed;
  }
  return { feed, checkedAt };
}

async function fetchGlossaryFromNetwork() {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), GLOSSARY_TIMEOUT_MS) : 0;
  try {
    const response = await fetch(ENGINE.GLOSSARY_FEED_URL, {
      cache: 'no-store',
      signal: controller ? controller.signal : undefined,
    });
    if (!response.ok) return { ok: false, code: 'GLOSSARY_UPSTREAM', status: response.status };
    let data;
    try {
      data = await response.json();
    } catch (error) {
      return { ok: false, code: 'GLOSSARY_BAD_SCHEMA' };
    }
    const checked = ENGINE.validateGlossaryFeed(data);
    if (!checked.ok) return { ok: false, code: 'GLOSSARY_BAD_SCHEMA' };
    return { ok: true, feed: checked.feed };
  } catch (error) {
    const aborted = error && (error.name === 'AbortError' || error.name === 'TimeoutError');
    return { ok: false, code: aborted ? 'GLOSSARY_TIMEOUT' : 'GLOSSARY_NETWORK' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function maybeUpdateGlossary(force) {
  const settings = await readSettings();
  if (!force && !settings.autoUpdateGlossary) return { ok: false, code: 'AUTO_DISABLED' };
  const data = await storageGet(GLOSSARY_KEY);
  const stored = normalizeStoredGlossary(data[GLOSSARY_KEY]);
  const now = Date.now();
  if (!force && stored.checkedAt && now - stored.checkedAt < GLOSSARY_CHECK_INTERVAL_MS) {
    return { ok: true, skipped: true, feed: stored.feed };
  }
  const result = await fetchGlossaryFromNetwork();
  if (result.ok) {
    await storageSet({ [GLOSSARY_KEY]: { feed: result.feed, checkedAt: now } });
    return { ok: true, feed: result.feed, updated: true };
  }
  // Do not advance checkedAt on a failed fetch: the release CDN or a transient
  // network error should be retried on the next automatic check instead of
  // being suppressed for 24 hours.
  return result;
}

async function glossaryInfo() {
  const data = await storageGet([GLOSSARY_KEY, SETTINGS_KEY]);
  const stored = normalizeStoredGlossary(data[GLOSSARY_KEY]);
  const settings = data[SETTINGS_KEY] || {};
  return {
    ok: true,
    feed: stored.feed,
    checkedAt: stored.checkedAt,
    autoUpdateGlossary: typeof settings.autoUpdateGlossary === 'boolean' ? settings.autoUpdateGlossary : true,
    bundled: {
      version: BUNDLED_FEED && typeof BUNDLED_FEED.version === 'string' ? BUNDLED_FEED.version : '',
      updatedAt: BUNDLED_FEED && typeof BUNDLED_FEED.updatedAt === 'string' ? BUNDLED_FEED.updatedAt : '',
    },
  };
}

async function setBadge(tabId, enabled) {
  try {
    await chrome.action.setBadgeText({ tabId, text: enabled ? '' : 'OFF' });
    if (!enabled) await chrome.action.setBadgeBackgroundColor({ tabId, color: '#6b7280' });
  } catch (error) {
    // 标签页可能已经关闭，忽略即可。
  }
}

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || typeof tab.id !== 'number') return;
  try {
    const result = await chrome.tabs.sendMessage(tab.id, { type: 'TERMLENS_TOGGLE' });
    if (result && typeof result.enabled === 'boolean') await setBadge(tab.id, result.enabled);
  } catch (error) {
    // 浏览器内部页面、PDF 查看器等页面无法注入内容脚本；此时没有可切换的高亮。
  }
});

chrome.runtime.onInstalled.addListener(() => {
  void maybeUpdateGlossary(false);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message) return;
  if (message.type === 'TERMLENS_STATE') {
    if (sender.tab && typeof sender.tab.id === 'number') void setBadge(sender.tab.id, message.enabled === true);
    return;
  }
  if (message.type === 'TERMLENS_OPEN_OPTIONS') {
    try {
      chrome.runtime.openOptionsPage(() => {
        const error = chrome.runtime.lastError;
        sendResponse({ ok: !error });
      });
    } catch (error) {
      sendResponse({ ok: false });
    }
    return true;
  }
  if (message.type === 'TERMLENS_EXPLAIN_SELECTION') {
    explainSelection(message.text, message.context, message.force === true)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, code: 'NETWORK' }));
    return true;
  }
  if (message.type === 'TERMLENS_GET_GLOSSARY') {
    glossaryInfo()
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, code: 'GLOSSARY_NETWORK' }));
    return true;
  }
  if (message.type === 'TERMLENS_MAYBE_UPDATE_GLOSSARY') {
    maybeUpdateGlossary(false)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, code: 'GLOSSARY_NETWORK' }));
    return true;
  }
  if (message.type === 'TERMLENS_CHECK_GLOSSARY') {
    maybeUpdateGlossary(true)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, code: 'GLOSSARY_NETWORK' }));
    return true;
  }
});
