/* TermLens 后台：工具栏开关、页面划词解释请求（DeepSeek BYOK，本地缓存）。
 * 只有用户显式点击“解释选中”才会发起网络请求；词表命中的词由内容脚本本地处理，不会到这里。
 */
importScripts('llm.js');

const STORAGE_KEY = 'termlens.sites';
const SETTINGS_KEY = 'termlens.settings';
const CACHE_KEY = 'termlens.cache';
const LLM = globalThis.TermLensLLM;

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
  const settings = data[SETTINGS_KEY];
  return {
    apiKey: settings && typeof settings.apiKey === 'string' ? settings.apiKey : '',
    model: settings && typeof settings.model === 'string' ? LLM.sanitizeModel(settings.model) : LLM.DEFAULT_MODEL,
  };
}

async function explainSelection(text, context) {
  const input = LLM.validateInput({ text, context });
  if (!input.ok) return input;
  const settings = await readSettings();
  const apiKey = settings.apiKey.trim();
  if (!apiKey) return { ok: false, code: 'NO_KEY' };

  const cacheKey = LLM.cacheKey(settings.model, input.text, input.context);
  const cacheData = await storageGet(CACHE_KEY);
  const cached = LLM.cacheGet(cacheData[CACHE_KEY], cacheKey);
  if (cached) return { ok: true, explanation: cached, cached: true };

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
    explainSelection(message.text, message.context)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, code: 'NETWORK' }));
    return true;
  }
});
