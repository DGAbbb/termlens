/* TermLens 扩展选项页：DeepSeek API Key、模型、本地缓存与词表更新。 */
(function () {
  'use strict';

  var LLM = globalThis.TermLensLLM;
  var SETTINGS_KEY = 'termlens.settings';
  var CACHE_KEY = 'termlens.cache';

  var keyInput = document.getElementById('apiKey');
  var toggleKey = document.getElementById('toggleKey');
  var modelSelect = document.getElementById('model');
  var saveButton = document.getElementById('save');
  var clearKeyButton = document.getElementById('clearKey');
  var clearCacheButton = document.getElementById('clearCache');
  var cacheCount = document.getElementById('cacheCount');
  var status = document.getElementById('status');
  var autoUpdateGlossary = document.getElementById('autoUpdateGlossary');
  var updateGlossaryButton = document.getElementById('updateGlossary');
  var glossaryInfo = document.getElementById('glossaryInfo');
  var glossaryStatus = document.getElementById('glossaryStatus');

  function setStatus(text) {
    if (status) status.textContent = text || '';
  }

  function setGlossaryStatus(text) {
    if (glossaryStatus) glossaryStatus.textContent = text || '';
  }

  function storageGet(keys) {
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.get(keys, function (data) { resolve(data || {}); });
      } catch (error) {
        resolve({});
      }
    });
  }

  function storageSet(patch) {
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.set(patch, function () { resolve(); });
      } catch (error) {
        resolve();
      }
    });
  }

  function sendRuntimeMessage(message) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage(message, function (response) {
          var error = chrome.runtime.lastError;
          resolve(error ? { ok: false, code: 'NO_RESPONSE' } : response || {});
        });
      } catch (error) {
        resolve({ ok: false, code: 'NO_RESPONSE' });
      }
    });
  }

  function shortDate(value) {
    if (!value) return '未知时间';
    var text = String(value);
    if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
    var date = new Date(text);
    return isNaN(date.getTime()) ? text : date.toISOString().slice(0, 10);
  }

  function renderCache(cache) {
    if (cacheCount) cacheCount.textContent = '已缓存：' + LLM.cacheSize(cache) + ' 条';
  }

  function renderGlossary(info) {
    if (!glossaryInfo || !info) return;
    var current = info.feed && typeof info.feed === 'object' ? info.feed : null;
    var bundled = info.bundled && typeof info.bundled === 'object' ? info.bundled : null;
    if (current) {
      glossaryInfo.textContent = '当前词表：' + current.version + ' · 更新于 ' + shortDate(current.updatedAt)
        + (info.autoUpdateGlossary ? ' · 每天自动检查' : ' · 自动检查已关闭');
    } else if (bundled) {
      glossaryInfo.textContent = '当前词表：随扩展内置 ' + bundled.version + ' · 更新于 ' + shortDate(bundled.updatedAt);
    } else {
      glossaryInfo.textContent = '当前词表：未知';
    }
  }

  function loadGlossary() {
    return sendRuntimeMessage({ type: 'TERMLENS_GET_GLOSSARY' }).then(function (info) {
      renderGlossary(info);
      if (autoUpdateGlossary && info && typeof info.autoUpdateGlossary === 'boolean') {
        autoUpdateGlossary.checked = info.autoUpdateGlossary;
      }
    });
  }

  function load() {
    storageGet([SETTINGS_KEY, CACHE_KEY]).then(function (data) {
      var settings = data[SETTINGS_KEY] || {};
      if (keyInput) keyInput.value = typeof settings.apiKey === 'string' ? settings.apiKey : '';
      if (modelSelect) modelSelect.value = LLM.sanitizeModel(settings.model);
      if (autoUpdateGlossary) autoUpdateGlossary.checked = settings.autoUpdateGlossary !== false;
      renderCache(data[CACHE_KEY]);
      return loadGlossary();
    });
  }

  function collectSettings() {
    var key = keyInput ? keyInput.value.trim() : '';
    var model = modelSelect ? LLM.sanitizeModel(modelSelect.value) : LLM.DEFAULT_MODEL;
    var auto = autoUpdateGlossary ? autoUpdateGlossary.checked !== false : true;
    return { apiKey: key, model: model, autoUpdateGlossary: auto };
  }

  function save() {
    var settings = collectSettings();
    if (settings.apiKey.length > LLM.MAX_API_KEY) {
      setStatus('API Key 过长，请检查。');
      return;
    }
    var patch = {};
    patch[SETTINGS_KEY] = settings;
    storageSet(patch).then(function () {
      if (keyInput) keyInput.value = settings.apiKey;
      setStatus(settings.apiKey ? '已保存。' : '已清空 API Key。');
    });
  }

  function clearKey() {
    var settings = collectSettings();
    settings.apiKey = '';
    var patch = {};
    patch[SETTINGS_KEY] = settings;
    storageSet(patch).then(function () {
      if (keyInput) keyInput.value = '';
      setStatus('已清除已保存的 API Key。');
    });
  }

  function clearCache() {
    var patch = {};
    patch[CACHE_KEY] = { entries: {} };
    storageSet(patch).then(function () {
      renderCache(patch[CACHE_KEY]);
      setStatus('本地解释缓存已清空。');
    });
  }

  function explainGlossaryError(code) {
    if (code === 'GLOSSARY_NETWORK') return '网络连接失败，已保留当前词表。';
    if (code === 'GLOSSARY_UPSTREAM') return '词表服务器返回错误，已保留当前词表。';
    if (code === 'GLOSSARY_BAD_SCHEMA') return '词表格式校验失败，已保留当前词表。';
    if (code === 'GLOSSARY_TIMEOUT') return '检查超时，已保留当前词表。';
    return '检查失败，已保留当前词表。';
  }

  function updateGlossary() {
    if (updateGlossaryButton) updateGlossaryButton.disabled = true;
    setGlossaryStatus('正在检查词表更新…');
    sendRuntimeMessage({ type: 'TERMLENS_CHECK_GLOSSARY' }).then(function (result) {
      return loadGlossary().then(function () {
        if (updateGlossaryButton) updateGlossaryButton.disabled = false;
        if (result && result.ok) {
          setGlossaryStatus(result.updated ? '词表已更新。' : '词表已是最新版本。');
        } else {
          setGlossaryStatus(explainGlossaryError(result && result.code));
        }
      });
    });
  }

  function toggleVisibility() {
    if (!keyInput || !toggleKey) return;
    var hidden = keyInput.type === 'password';
    keyInput.type = hidden ? 'text' : 'password';
    toggleKey.textContent = hidden ? '隐藏' : '显示';
  }

  if (saveButton) saveButton.addEventListener('click', save);
  if (clearKeyButton) clearKeyButton.addEventListener('click', clearKey);
  if (clearCacheButton) clearCacheButton.addEventListener('click', clearCache);
  if (toggleKey) toggleKey.addEventListener('click', toggleVisibility);
  if (autoUpdateGlossary) autoUpdateGlossary.addEventListener('change', save);
  if (updateGlossaryButton) updateGlossaryButton.addEventListener('click', updateGlossary);
  load();
})();
