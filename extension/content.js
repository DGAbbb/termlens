/* TermLens 内容脚本：扫描页面文本并高亮术语；点击高亮词或选中文本后点“解释选中”，原位显示解释。
 * 本地词表命中优先；未命中且已配置 DeepSeek API Key 时，由后台在用户显式点击后请求并缓存。
 */
(function () {
  'use strict';

  var HL_NAME = 'termlens-match';
  var STORAGE_KEY = 'termlens.sites';
  var MAX_MATCHES = 4000;
  var RESCAN_DELAY = 300;
  var SELECTION_DELAY = 80;
  var SKIP_SELECTOR = 'script,style,noscript,textarea,input,select,option,button,svg,math,pre,code,kbd,samp,[contenteditable],[data-termlens-ignore]';
  var SELECTION_SKIP_SELECTOR = 'textarea,input,select,option,[contenteditable]';
  var GLOSSARY_KEY = 'termlens.glossary';

  var engine = globalThis.TermLens;
  var LLM = globalThis.TermLensLLM;
  if (!engine || !LLM) return;

  var siteKey = (location.origin && location.origin !== 'null')
    ? location.origin
    : (location.protocol + '//' + (location.host || 'local'));

  var enabled = true;
  var initialized = false;
  var started = false;
  var matches = [];
  var observer = null;
  var rescanTimer = 0;
  var selectionTimer = 0;

  var host = null;
  var shadow = null;
  var card = null;
  var titleEl = null;
  var bodyEl = null;
  var categoryEl = null;
  var srcEl = null;
  var closeBtn = null;
  var settingsBtn = null;
  var detailBtn = null;
  var refreshBtn = null;
  var cardInfo = null;
  var selBtn = null;
  var cardOpen = false;
  var selectionBtnShown = false;
  var cardToken = 0;
  var selection = null;

  var CARD_STYLE = [
    ':host { all: initial; }',
    '.card { position: fixed; box-sizing: border-box; width: max-content; max-width: 344px; min-width: 220px;',
    '  padding: 12px 14px 10px; border-radius: 10px; background: #ffffff; color: #1f2937;',
    '  border: 1px solid rgba(15, 23, 42, 0.14); box-shadow: 0 12px 32px rgba(15, 23, 42, 0.22);',
    '  font: 13px/1.6 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; z-index: 2147483647;',
    '  pointer-events: auto; -webkit-font-smoothing: antialiased; }',
    '.card[hidden] { display: none !important; }',
    '.head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }',
    '.title { font-size: 15px; font-weight: 650; line-height: 1.35; word-break: break-word; }',
    '.close { flex: none; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 6px; background: transparent;',
    '  color: #6b7280; font: 18px/1 system-ui, sans-serif; cursor: pointer; }',
    '.close:hover { background: rgba(15, 23, 42, 0.07); color: #111827; }',
    '.body { margin: 0; font-size: 13px; line-height: 1.6; color: #374151; white-space: pre-wrap; word-break: break-word; }',
    '.meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin-top: 9px; padding-top: 8px;',
    '  border-top: 1px solid rgba(15, 23, 42, 0.08); font-size: 11px; line-height: 1.4; color: #6b7280; }',
    '.cat { padding: 1px 7px; border-radius: 999px; background: rgba(59, 130, 246, 0.12); color: #1d4ed8; font-weight: 600; }',
    '.cat[hidden] { display: none; }',
    '.src { margin-left: auto; }',
    '.settings, .action { flex: none; height: 22px; padding: 0 8px; border-radius: 6px; border: 1px solid rgba(15, 23, 42, 0.16);',
    '  background: transparent; color: #1d4ed8; font: 11px/1 system-ui, sans-serif; font-weight: 600; cursor: pointer; }',
    '.settings:hover, .action:hover { background: rgba(59, 130, 246, 0.08); }',
    '.settings[hidden], .action[hidden] { display: none !important; }',
    '.selbtn { position: fixed; box-sizing: border-box; display: inline-flex; align-items: center; height: 28px;',
    '  padding: 0 10px; border-radius: 7px; border: 1px solid rgba(15, 23, 42, 0.18); background: #ffffff; color: #1f2937;',
    '  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.2); font: 12px/1 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;',
    '  font-weight: 600; cursor: pointer; z-index: 2147483647; pointer-events: auto; }',
    '.selbtn:hover { background: #f3f4f6; }',
    '.selbtn[hidden] { display: none !important; }',
    '@media (prefers-color-scheme: dark) {',
    '  .card { background: #1f2430; color: #e5e7eb; border-color: rgba(148, 163, 184, 0.28); box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5); }',
    '  .close { color: #94a3b8; } .close:hover { background: rgba(148, 163, 184, 0.16); color: #f8fafc; }',
    '  .body { color: #cbd5e1; } .meta { color: #94a3b8; border-top-color: rgba(148, 163, 184, 0.18); }',
    '  .cat { background: rgba(96, 165, 250, 0.18); color: #bfdbfe; }',
    '  .settings, .action { color: #93c5fd; border-color: rgba(148, 163, 184, 0.3); }',
    '  .settings:hover, .action:hover { background: rgba(96, 165, 250, 0.12); }',
    '  .selbtn { background: #1f2430; color: #e5e7eb; border-color: rgba(148, 163, 184, 0.32); box-shadow: 0 4px 14px rgba(0, 0, 0, 0.45); }',
    '  .selbtn:hover { background: #2a3140; }',
    '}'
  ].join('\n');

  var ERROR_TEXT = {
    NO_TEXT: '没有可解释的选中文本。',
    TEXT_TOO_LONG: '选中的文本过长（最多 ' + LLM.MAX_TEXT + ' 个字符）。',
    NO_KEY: '尚未配置 DeepSeek API Key。请点击“设置”填写，或在扩展选项页中配置。',
    UNAUTHORIZED: 'DeepSeek API Key 无效或没有权限，请在设置中检查。',
    INSUFFICIENT_BALANCE: 'DeepSeek 账户余额不足。',
    RATE_LIMITED: '请求过于频繁，请稍后再试。',
    SERVER_ERROR: 'DeepSeek 服务暂时不可用，请稍后再试。',
    NETWORK: '网络请求失败，请检查网络连接。',
    TIMEOUT: '请求超时，请稍后再试。',
    BAD_RESPONSE: 'DeepSeek 返回了空结果，请稍后再试。',
    BAD_REQUEST: '请求参数有误，请检查设置。',
    HTTP_ERROR: 'DeepSeek 请求失败，请稍后再试。',
    NO_SERVICE: '扩展后台没有响应，请重新加载页面或检查扩展。'
  };

  function errorText(code) {
    return ERROR_TEXT[code] || ERROR_TEXT.HTTP_ERROR;
  }

  function needsSettings(code) {
    return code === 'NO_KEY' || code === 'UNAUTHORIZED';
  }

  function supportsHighlight() {
    return typeof Highlight === 'function' && typeof CSS !== 'undefined' && !!CSS.highlights;
  }

  function readSites() {
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.get(STORAGE_KEY, function (data) {
          var sites = data && data[STORAGE_KEY];
          resolve(sites && typeof sites === 'object' ? sites : {});
        });
      } catch (err) {
        resolve({});
      }
    });
  }

  function persistEnabled() {
    readSites().then(function (sites) {
      sites[siteKey] = enabled;
      var patch = {};
      patch[STORAGE_KEY] = sites;
      try {
        chrome.storage.local.set(patch);
      } catch (err) {
        // 存储不可用时仍保留当前页面的内存状态。
      }
    });
  }

  function sendRuntimeMessage(message, callback) {
    try {
      chrome.runtime.sendMessage(message, function (response) {
        var error = chrome.runtime.lastError;
        if (error) {
          callback({ ok: false, code: 'NO_SERVICE', message: error.message });
          return;
        }
        callback(response);
      });
    } catch (err) {
      callback({ ok: false, code: 'NO_SERVICE', message: String(err) });
    }
  }

  function applyGlossaryFeed(feed) {
    if (!globalThis.TermLensEngine || typeof globalThis.TermLensEngine.validateGlossaryFeed !== 'function') return false;
    var checked = globalThis.TermLensEngine.validateGlossaryFeed(feed);
    if (!checked || !checked.ok || !checked.feed) return false;
    engine = globalThis.TermLensEngine.createTermLens(checked.feed.entries);
    if (started) rescan();
    return true;
  }

  function applyGlossaryInfo(info) {
    if (!info || info.ok !== true || !info.feed) return false;
    return applyGlossaryFeed(info.feed);
  }

  function refreshGlossary() {
    sendRuntimeMessage({ type: 'TERMLENS_GET_GLOSSARY' }, function (info) {
      applyGlossaryInfo(info);
    });
  }

  function maybeUpdateGlossary() {
    sendRuntimeMessage({ type: 'TERMLENS_MAYBE_UPDATE_GLOSSARY' }, function (result) {
      if (result && result.ok && result.feed && applyGlossaryFeed(result.feed)) return;
      refreshGlossary();
    });
  }

  function ensurePopover() {
    if (host) return;
    host = document.createElement('div');
    host.id = 'termlens-popover-host';
    host.setAttribute('data-termlens-ignore', '');
    host.style.cssText = 'all: initial !important; position: fixed !important; left: 0 !important; top: 0 !important;'
      + ' width: 0 !important; height: 0 !important; z-index: 2147483647 !important;';
    shadow = typeof host.attachShadow === 'function' ? host.attachShadow({ mode: 'open' }) : host;
    shadow.innerHTML = '<style>' + CARD_STYLE + '</style>'
      + '<button class="selbtn" type="button" aria-label="解释选中文本" hidden>解释选中</button>'
      + '<div class="card" role="dialog" aria-label="术语解释" hidden>'
      + '<div class="head"><span class="title"></span><button class="close" type="button" aria-label="关闭">×</button></div>'
      + '<p class="body"></p>'
      + '<div class="meta"><span class="cat"></span><span class="src"></span>'
      + '<button class="action detail" type="button" hidden>AI 详情</button>'
      + '<button class="action refresh" type="button" hidden>重新获取</button>'
      + '<button class="settings" type="button" hidden>设置</button></div>'
      + '</div>';
    card = shadow.querySelector('.card');
    titleEl = shadow.querySelector('.title');
    bodyEl = shadow.querySelector('.body');
    categoryEl = shadow.querySelector('.cat');
    srcEl = shadow.querySelector('.src');
    closeBtn = shadow.querySelector('.close');
    settingsBtn = shadow.querySelector('.settings');
    detailBtn = shadow.querySelector('.detail');
    refreshBtn = shadow.querySelector('.refresh');
    selBtn = shadow.querySelector('.selbtn');
    if (closeBtn) {
      closeBtn.addEventListener('click', function (event) {
        event.preventDefault();
        hidePopover();
      });
    }
    if (settingsBtn) {
      settingsBtn.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        sendRuntimeMessage({ type: 'TERMLENS_OPEN_OPTIONS' }, function () {});
      });
    }
    if (detailBtn) detailBtn.addEventListener('click', onDetailButtonClick);
    if (refreshBtn) refreshBtn.addEventListener('click', onRefreshButtonClick);
    if (selBtn) {
      ['mousedown', 'pointerdown'].forEach(function (type) {
        selBtn.addEventListener(type, function (event) {
          event.preventDefault();
          event.stopPropagation();
        });
      });
      selBtn.addEventListener('click', onSelectionButtonClick);
    }
    ['pointerdown', 'mousedown', 'click', 'keydown'].forEach(function (type) {
      card.addEventListener(type, function (event) { event.stopPropagation(); });
    });
    (document.body || document.documentElement).appendChild(host);
  }

  function isInsidePopover(event) {
    if (!host) return false;
    if (typeof event.composedPath === 'function') return event.composedPath().indexOf(host) !== -1;
    return event.target === host;
  }

  function hidePopover() {
    cardToken += 1;
    if (!cardOpen) {
      if (card) card.hidden = true;
      return;
    }
    cardOpen = false;
    cardInfo = null;
    if (card) card.hidden = true;
  }

  function placeCard(rect) {
    if (!card || !rect) return;
    card.style.visibility = 'hidden';
    card.style.left = '0px';
    card.style.top = '0px';
    var cardRect = card.getBoundingClientRect();
    var gap = 8;
    var vw = document.documentElement.clientWidth || window.innerWidth;
    var vh = document.documentElement.clientHeight || window.innerHeight;
    var below = rect.bottom + gap;
    var above = rect.top - gap - cardRect.height;
    var useAbove = (below + cardRect.height > vh - 8) && (above >= 8);
    var top = useAbove ? above : below;
    if (top + cardRect.height > vh - 8) top = Math.max(8, vh - cardRect.height - 8);
    if (top < 8) top = 8;
    var maxLeft = Math.max(8, vw - cardRect.width - 8);
    var left = Math.min(Math.max(rect.left, 8), maxLeft);
    card.style.left = Math.round(left) + 'px';
    card.style.top = Math.round(top) + 'px';
    card.style.visibility = 'visible';
  }

  function showCard(data, info) {
    ensurePopover();
    if (!card) return 0;
    cardToken += 1;
    cardInfo = info || null;
    titleEl.textContent = data.title || '';
    bodyEl.textContent = data.body || '';
    categoryEl.textContent = data.category || '';
    categoryEl.hidden = !data.category;
    srcEl.textContent = data.source || '';
    srcEl.hidden = !data.source;
    if (detailBtn) detailBtn.hidden = !data.showDetail;
    if (refreshBtn) refreshBtn.hidden = !data.showRefresh;
    settingsBtn.hidden = !data.showSettings;
    card.setAttribute('aria-busy', data.busy ? 'true' : 'false');
    card.hidden = false;
    placeCard(data.rect);
    cardOpen = true;
    return cardToken;
  }

  function updateCard(token, data) {
    if (token !== cardToken || !cardOpen) return;
    if (data.body !== undefined) bodyEl.textContent = data.body || '';
    if (data.source !== undefined) {
      srcEl.textContent = data.source || '';
      srcEl.hidden = !data.source;
    }
    if (data.showDetail !== undefined && detailBtn) detailBtn.hidden = !data.showDetail;
    if (data.showRefresh !== undefined && refreshBtn) refreshBtn.hidden = !data.showRefresh;
    if (data.showSettings !== undefined) settingsBtn.hidden = !data.showSettings;
    card.setAttribute('aria-busy', data.busy ? 'true' : 'false');
  }

  function collapseText(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function buildContext(range, text) {
    var node = range.commonAncestorContainer;
    var el = node && node.nodeType === 1 ? node : (node && node.parentElement);
    if (!el || !el.closest) return '';
    var block = el.closest('p,li,td,th,h1,h2,h3,h4,h5,h6,blockquote,pre,article,section,div') || el;
    var full = collapseText(block.innerText || block.textContent || '');
    if (!full) return '';
    var index = full.indexOf(text);
    if (index === -1) index = full.indexOf(collapseText(range.toString()));
    if (index === -1) return full.slice(0, LLM.MAX_CONTEXT);
    var start = Math.max(0, index - 200);
    var end = Math.min(full.length, index + text.length + 200);
    return full.slice(start, end).slice(0, LLM.MAX_CONTEXT);
  }

  function readSelection() {
    var selectionApi = window.getSelection ? window.getSelection() : null;
    if (!selectionApi || selectionApi.isCollapsed || selectionApi.rangeCount === 0) return null;
    var range = selectionApi.getRangeAt(0);
    var startNode = range.startContainer;
    if (!startNode) return null;
    var root = startNode.getRootNode ? startNode.getRootNode() : null;
    if (root && root !== document) return null;
    var startEl = startNode.nodeType === 1 ? startNode : startNode.parentElement;
    if (!startEl || !startEl.closest) return null;
    if (startEl.closest(SELECTION_SKIP_SELECTOR)) return null;
    var text = LLM.normalizeText(selectionApi.toString());
    if (!text) return null;
    var rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return null;
    return { text: text, context: buildContext(range, text), rect: rect };
  }

  function hideSelectionButton() {
    if (selectionTimer) {
      clearTimeout(selectionTimer);
      selectionTimer = 0;
    }
    selection = null;
    if (!selBtn) return;
    selBtn.hidden = true;
    selectionBtnShown = false;
  }

  function showSelectionButton(info) {
    ensurePopover();
    if (!selBtn) return;
    selection = info;
    selBtn.hidden = false;
    selBtn.style.visibility = 'hidden';
    selBtn.style.left = '0px';
    selBtn.style.top = '0px';
    var rect = selBtn.getBoundingClientRect();
    var gap = 6;
    var vw = document.documentElement.clientWidth || window.innerWidth;
    var vh = document.documentElement.clientHeight || window.innerHeight;
    var selRect = info.rect;
    var top = selRect.bottom + gap;
    if (top + rect.height > vh - 8) top = Math.max(8, selRect.top - gap - rect.height);
    var left = Math.min(Math.max(selRect.left, 8), Math.max(8, vw - rect.width - 8));
    selBtn.style.left = Math.round(left) + 'px';
    selBtn.style.top = Math.round(top) + 'px';
    selBtn.style.visibility = 'visible';
    selectionBtnShown = true;
  }

  function updateSelection() {
    if (!started) {
      hideSelectionButton();
      return;
    }
    var info = readSelection();
    if (info) showSelectionButton(info);
    else hideSelectionButton();
  }

  function scheduleSelectionCheck() {
    if (!started || selectionTimer) return;
    selectionTimer = setTimeout(function () {
      selectionTimer = 0;
      updateSelection();
    }, SELECTION_DELAY);
  }

  function onSelectionChange() {
    scheduleSelectionCheck();
  }

  function onSelectionEvent(event) {
    if (event && isInsidePopover(event)) return;
    scheduleSelectionCheck();
  }

  function composeLocalBody(result) {
    if (!result) return '';
    if (result.source === 'none') return result.oneLiner || '';
    var parts = [];
    if (result.oneLiner) parts.push(result.oneLiner);
    if (result.detail) parts.push(result.detail);
    if (result.example) parts.push('例：' + result.example);
    if (result.volatile) parts.push('提示：该领域变化较快，具体信息请以最新官方文档为准。');
    return parts.join('\n\n');
  }

  function localCardFor(result, rect) {
    return {
      title: result.title,
      body: composeLocalBody(result),
      category: result.category || '',
      source: '本地词表 · 离线解释',
      rect: rect,
      showDetail: result.source !== 'none'
    };
  }

  function showPopover(match) {
    var result = engine.explain(match.entryId, match.term);
    var rect = match.range.getBoundingClientRect();
    var info = {
      text: match.term,
      context: buildContext(match.range, match.term),
      rect: rect
    };
    showCard(localCardFor(result, rect), info);
  }

  function requestAiDetail(info, force) {
    if (!info || !info.text) return;
    explainSelection({ text: info.text, context: info.context, rect: info.rect }, { skipLocal: true, force: force === true });
  }

  function onDetailButtonClick(event) {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    requestAiDetail(cardInfo, false);
  }

  function onRefreshButtonClick(event) {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    requestAiDetail(cardInfo, true);
  }

  function explainSelection(info, options) {
    if (!info) return;
    options = options || {};
    var text = LLM.normalizeText(info.text);
    if (!text) return;
    if (!options.skipLocal) {
      var candidates = LLM.lookupCandidates(info.text);
      var entry = null;
      for (var i = 0; i < candidates.length; i += 1) {
        entry = engine.lookup(candidates[i]);
        if (entry) break;
      }
      if (entry) {
        var result = engine.explain(entry.id, entry.term);
        showCard(localCardFor(result, info.rect), { text: entry.term, context: info.context, rect: info.rect });
        return;
      }
    }
    if (text.length > LLM.MAX_TEXT) {
      showCard({
        title: '选中的文本过长',
        body: '最多解释 ' + LLM.MAX_TEXT + ' 个字符，请缩短后重试。',
        source: '',
        rect: info.rect,
        showDetail: false,
        showRefresh: false
      });
      return;
    }
    var token = showCard({
      title: text,
      body: '正在请求 DeepSeek…',
      source: 'DeepSeek · 解释中',
      rect: info.rect,
      showDetail: false,
      showRefresh: false,
      busy: true
    }, { text: text, context: info.context, rect: info.rect });
    sendRuntimeMessage({ type: 'TERMLENS_EXPLAIN_SELECTION', text: text, context: info.context, force: options.force === true }, function (response) {
      if (token !== cardToken || !cardOpen) return;
      if (!response || response.ok !== true) {
        var code = response && response.code ? response.code : 'HTTP_ERROR';
        updateCard(token, {
          body: errorText(code),
          source: 'DeepSeek · 请求失败',
          showDetail: false,
          showRefresh: !needsSettings(code),
          showSettings: needsSettings(code),
          busy: false
        });
        return;
      }
      updateCard(token, {
        body: response.explanation || '',
        source: response.cached ? 'DeepSeek · 本地缓存' : 'DeepSeek · AI 解释',
        showDetail: false,
        showRefresh: true,
        showSettings: false,
        busy: false
      });
    });
  }

  function onSelectionButtonClick(event) {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    if (!started) return;
    var info = selection;
    hideSelectionButton();
    if (info) explainSelection(info);
  }

  function rescan() {
    rescanTimer = 0;
    if (!started) return;
    matches = [];
    if (supportsHighlight()) CSS.highlights.delete(HL_NAME);
    var root = document.body;
    if (!root) return;

    var found = [];
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var node;
    while ((node = walker.nextNode())) {
      var text = node.nodeValue;
      if (!text || !text.trim()) continue;
      var parent = node.parentElement;
      if (!parent || parent.isContentEditable) continue;
      if (parent.closest(SKIP_SELECTOR)) continue;
      var hits = engine.scan(text);
      for (var i = 0; i < hits.length; i += 1) {
        var hit = hits[i];
        try {
          var range = document.createRange();
          range.setStart(node, hit.start);
          range.setEnd(node, hit.end);
          found.push({ range: range, entryId: hit.entryId, term: hit.term });
        } catch (err) {
          // 文本节点在扫描期间被页面移除时忽略该条。
        }
        if (found.length >= MAX_MATCHES) break;
      }
      if (found.length >= MAX_MATCHES) break;
    }
    matches = found;

    if (matches.length && supportsHighlight()) {
      try {
        var hl = new Highlight();
        for (var j = 0; j < matches.length; j += 1) hl.add(matches[j].range);
        CSS.highlights.set(HL_NAME, hl);
      } catch (err) {
        matches = [];
      }
    }
  }

  function scheduleRescan() {
    if (!started || rescanTimer) return;
    rescanTimer = setTimeout(rescan, RESCAN_DELAY);
  }

  function onMutations(records) {
    for (var i = 0; i < records.length; i += 1) {
      var target = records[i].target;
      if (host && (target === host || host.contains(target))) continue;
      scheduleRescan();
      return;
    }
  }

  function findMatchAt(x, y) {
    var candidates = [];
    try {
      if (typeof document.caretRangeFromPoint === 'function') {
        var range = document.caretRangeFromPoint(x, y);
        if (range && range.startContainer && range.startContainer.nodeType === 3) {
          candidates.push({ node: range.startContainer, offset: range.startOffset });
        }
      }
    } catch (err) { /* 某些浏览器对非文本区域会抛错。 */ }
    try {
      if (typeof document.caretPositionFromPoint === 'function') {
        var pos = document.caretPositionFromPoint(x, y);
        if (pos && pos.offsetNode && pos.offsetNode.nodeType === 3) {
          candidates.push({ node: pos.offsetNode, offset: pos.offset });
        }
      }
    } catch (err) { /* 同上。 */ }
    for (var c = 0; c < candidates.length; c += 1) {
      var candidate = candidates[c];
      for (var i = 0; i < matches.length; i += 1) {
        var match = matches[i];
        if (match.range.startContainer === candidate.node
          && candidate.offset >= match.range.startOffset
          && candidate.offset <= match.range.endOffset) {
          return match;
        }
      }
    }
    return null;
  }

  function onClick(event) {
    if (!started || event.button !== 0) return;
    if (isInsidePopover(event)) return;
    var selectionApi = window.getSelection ? window.getSelection() : null;
    if (selectionApi && !selectionApi.isCollapsed) {
      hidePopover();
      return;
    }
    if (event.detail > 1) {
      hidePopover();
      return;
    }
    var match = findMatchAt(event.clientX, event.clientY);
    if (match) {
      event.preventDefault();
      event.stopPropagation();
      showPopover(match);
      return;
    }
    hidePopover();
  }

  function onKeyDown(event) {
    if (event.key !== 'Escape') return;
    if (!cardOpen && !selectionBtnShown) return;
    hidePopover();
    hideSelectionButton();
    event.preventDefault();
    event.stopPropagation();
  }

  function onViewportChange() {
    hidePopover();
    hideSelectionButton();
  }

  function start() {
    if (started || !initialized) return;
    if (!supportsHighlight()) return;
    ensurePopover();
    started = true;
    observer = new MutationObserver(onMutations);
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('mouseup', onSelectionEvent, true);
    document.addEventListener('keyup', onSelectionEvent, true);
    window.addEventListener('scroll', onViewportChange, true);
    window.addEventListener('resize', onViewportChange, true);
    rescan();
    updateSelection();
  }

  function stop() {
    if (started) {
      started = false;
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (rescanTimer) {
        clearTimeout(rescanTimer);
        rescanTimer = 0;
      }
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('mouseup', onSelectionEvent, true);
      document.removeEventListener('keyup', onSelectionEvent, true);
      window.removeEventListener('scroll', onViewportChange, true);
      window.removeEventListener('resize', onViewportChange, true);
      hidePopover();
      hideSelectionButton();
      matches = [];
      if (supportsHighlight()) CSS.highlights.delete(HL_NAME);
    }
  }

  function notifyState() {
    try {
      chrome.runtime.sendMessage({ type: 'TERMLENS_STATE', enabled: enabled });
    } catch (err) { /* 扩展上下文失效时忽略。 */ }
  }

  function setEnabled(next) {
    next = !!next;
    if (initialized && enabled === next) return;
    enabled = next;
    if (enabled) start();
    else stop();
    persistEnabled();
    notifyState();
  }

  chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    if (!message || message.type !== 'TERMLENS_TOGGLE') return;
    if (!initialized) {
      sendResponse({ enabled: enabled });
      return;
    }
    setEnabled(!enabled);
    sendResponse({ enabled: enabled });
  });

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== 'local') return;
    if (changes[GLOSSARY_KEY] && changes[GLOSSARY_KEY].newValue && changes[GLOSSARY_KEY].newValue.feed) {
      applyGlossaryFeed(changes[GLOSSARY_KEY].newValue.feed);
    }
    if (!changes[STORAGE_KEY]) return;
    if (!initialized) return;
    var sites = changes[STORAGE_KEY].newValue || {};
    var next = sites[siteKey] !== false;
    if (next === enabled) return;
    enabled = next;
    if (enabled) start();
    else stop();
    notifyState();
  });

  readSites().then(function (sites) {
    if (initialized) return;
    enabled = sites[siteKey] !== false;
    initialized = true;
    if (enabled) start();
    notifyState();
    refreshGlossary();
    maybeUpdateGlossary();
  });
})();
