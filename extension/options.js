/* TermLens 扩展选项页：保存/清除 DeepSeek API Key、选择模型、查看与清空本地解释缓存。 */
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

  function setStatus(text) {
    if (status) status.textContent = text || '';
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

  function renderCache(cache) {
    if (cacheCount) cacheCount.textContent = '已缓存：' + LLM.cacheSize(cache) + ' 条';
  }

  function load() {
    storageGet([SETTINGS_KEY, CACHE_KEY]).then(function (data) {
      var settings = data[SETTINGS_KEY] || {};
      if (keyInput) keyInput.value = typeof settings.apiKey === 'string' ? settings.apiKey : '';
      if (modelSelect) modelSelect.value = LLM.sanitizeModel(settings.model);
      renderCache(data[CACHE_KEY]);
    });
  }

  function save() {
    var key = keyInput ? keyInput.value.trim() : '';
    if (key.length > LLM.MAX_API_KEY) {
      setStatus('API Key 过长，请检查。');
      return;
    }
    var model = modelSelect ? LLM.sanitizeModel(modelSelect.value) : LLM.DEFAULT_MODEL;
    var patch = {};
    patch[SETTINGS_KEY] = { apiKey: key, model: model };
    storageSet(patch).then(function () {
      if (keyInput) keyInput.value = key;
      setStatus(key ? '已保存。' : '已清空 API Key。');
    });
  }

  function clearKey() {
    var model = modelSelect ? LLM.sanitizeModel(modelSelect.value) : LLM.DEFAULT_MODEL;
    var patch = {};
    patch[SETTINGS_KEY] = { apiKey: '', model: model };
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
  load();
})();
