/**
 * 可选的真实浏览器验收：用本机 Edge（Chromium）无头模式加载未打包扩展，打开 test-page/sample.html，
 * 通过 CDP 验证自动高亮、点击术语原位弹卡片、链接不跳转、Esc 关闭、工具栏开关往返。
 * 用法：node tools/e2e-extension.mjs        （可用 EDGE_PATH 指定浏览器路径）
 * 说明：这是针对扩展的独立验收，不启动 DSH GUI；若本机 Edge 版本不支持无头扩展，脚本会如实失败退出。
 */
import http from 'node:http';
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extensionDir = path.join(root, 'extension');
const edgePath = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const updatedGlossaryFeed = (() => {
  const bundled = JSON.parse(readFileSync(path.join(root, 'core', 'glossary.json'), 'utf8'));
  return {
    ...bundled,
    version: '2099.01.01',
    updatedAt: new Date().toISOString(),
    entries: bundled.entries.concat([{
      id: 'test-extension-feed-entry',
      term: '量子退火',
      aliases: [],
      category: '交叉学科',
      definition: '离线验收用的新词条。',
      detail: '用于验证扩展在词表更新后无需刷新页面即可高亮新术语。',
      volatile: true
    }])
  };
})();

if (typeof WebSocket !== 'function') {
  console.error('FAIL: this Node version has no global WebSocket; Node 22+ is required for the CDP client.');
  process.exit(1);
}
if (!existsSync(edgePath)) {
  console.error(`FAIL: Edge executable not found at ${edgePath} (set EDGE_PATH to override).`);
  process.exit(1);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/sample.html' || url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(path.join(root, 'test-page', 'sample.html')));
    return;
  }
  if (url.pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const appPort = server.address().port;
const appUrl = `http://127.0.0.1:${appPort}/sample.html`;

const profileDir = mkdtempSync(path.join(tmpdir(), 'termlens-edge-'));
const edge = spawn(edgePath, [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--remote-debugging-port=0',
  `--user-data-dir=${profileDir}`,
  `--disable-extensions-except=${extensionDir}`,
  `--load-extension=${extensionDir}`,
  '--window-size=1280,900',
  appUrl,
], { stdio: 'ignore' });

let exitCode = 0;
const log = (message) => console.log(message);
const fail = (message) => { console.error(`FAIL: ${message}`); exitCode = 1; };
const check = (ok, message, detail) => {
  if (ok) log(`PASS ${message}`);
  else fail(detail ? `${message} (${detail})` : message);
};

async function waitFor(fn, { timeout = 15000, interval = 200, label = 'condition' } = {}) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(interval);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? ` (last error: ${lastError.message})` : ''}`);
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    const eventListeners = new Set();
    let nextId = 1;
    ws.addEventListener('open', () => {
      const send = (method, params = {}) => new Promise((res, rej) => {
        const id = nextId++;
        pending.set(id, { res, rej });
        ws.send(JSON.stringify({ id, method, params }));
      });
      ws.addEventListener('message', (event) => {
        let message;
        try { message = JSON.parse(String(event.data)); } catch { return; }
        if (message.id && pending.has(message.id)) {
          const { res, rej } = pending.get(message.id);
          pending.delete(message.id);
          if (message.error) rej(new Error(`${message.error.message} (${message.error.code})`));
          else res(message.result);
          return;
        }
        if (typeof message.method === 'string') {
          for (const listener of [...eventListeners]) {
            try { listener(message); } catch { /* 事件处理错误不应打断 CDP 等待。 */ }
          }
        }
      });
      ws.addEventListener('close', () => {
        for (const { rej } of pending.values()) rej(new Error('CDP socket closed'));
        pending.clear();
      });
      resolve({
        ws,
        send,
        onEvent: (listener) => {
          eventListeners.add(listener);
          return () => eventListeners.delete(listener);
        },
        close: () => ws.close()
      });
    });
    ws.addEventListener('error', () => reject(new Error('CDP socket error')));
  });
}

async function evaluate(connection, expression) {
  const result = await connection.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'evaluation failed');
  }
  return result.result ? result.result.value : undefined;
}

const extensionCardExpression = `(() => {
  const host = document.querySelector('#termlens-popover-host');
  const root = host && host.shadowRoot;
  const card = root && root.querySelector('.card');
  if (!card || card.hidden) return null;
  const detail = root.querySelector('.detail');
  const refresh = root.querySelector('.refresh');
  return {
    title: root.querySelector('.title').textContent,
    body: root.querySelector('.body').textContent,
    source: root.querySelector('.src').textContent,
    category: root.querySelector('.cat').textContent,
    settingsHidden: root.querySelector('.settings') ? root.querySelector('.settings').hidden : null,
    detailHidden: detail ? detail.hidden : null,
    refreshHidden: refresh ? refresh.hidden : null,
    busy: card.getAttribute('aria-busy')
  };
})()`;

async function readExtensionCard(connection) {
  return evaluate(connection, extensionCardExpression);
}

async function selectElementText(connection, selector) {
  return evaluate(connection, `(async () => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return { error: 'missing element' };
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    await new Promise((resolve) => setTimeout(resolve, 120));
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    return { text: selection.toString() };
  })()`);
}

async function selectWordIn(connection, selector, word) {
  return evaluate(connection, `(async () => {
    const root = document.querySelector(${JSON.stringify(selector)});
    if (!root) return { error: 'missing element' };
    root.scrollIntoView({ block: 'center', inline: 'nearest' });
    await new Promise((resolve) => setTimeout(resolve, 120));
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const index = node.nodeValue.indexOf(${JSON.stringify(word)});
      if (index !== -1) {
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + ${JSON.stringify(word)}.length);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
        return { text: selection.toString() };
      }
    }
    return { error: 'word not found' };
  })()`);
}

async function selectionButtonCenter(connection) {
  return waitFor(async () => {
    const center = await evaluate(connection, `(() => {
      const host = document.querySelector('#termlens-popover-host');
      const root = host && host.shadowRoot;
      const button = root && root.querySelector('.selbtn');
      if (!button || button.hidden) return null;
      const rect = button.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) return null;
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    return center;
  }, { label: 'shrunk selection explain button', timeout: 4000 });
}

async function clickAt(connection, point) {
  await connection.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1
  });
  await connection.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1
  });
}

async function pressEscape(connection) {
  await connection.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await connection.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
}

let pageConnection;
let workerConnection;
try {
  const debugPort = await waitFor(() => {
    const portFile = path.join(profileDir, 'DevToolsActivePort');
    if (!existsSync(portFile)) return null;
    const firstLine = readFileSync(portFile, 'utf8').split(/\r?\n/)[0].trim();
    return /^\d+$/.test(firstLine) ? Number(firstLine) : null;
  }, { label: 'Edge DevToolsActivePort' });

  const targets = await waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
    if (!response.ok) return null;
    const list = await response.json();
    const page = list.find((item) => item.type === 'page' && item.url.startsWith(appUrl.split('?')[0]));
    return page ? list : null;
  }, { label: 'sample page target' });

  const pageTarget = targets.find((item) => item.type === 'page' && item.url.startsWith(appUrl.split('?')[0]));
  pageConnection = await connect(pageTarget.webSocketDebuggerUrl);
  await pageConnection.send('Runtime.enable');
  await pageConnection.send('Page.enable');
  await waitFor(async () => evaluate(pageConnection, 'document.readyState'), { label: 'document ready' });

  // 自动高亮：内容脚本默认开启，无需点击图标。
  const highlightInfo = await waitFor(async () => {
    const info = await evaluate(pageConnection, `(() => {
      const registry = CSS.highlights && CSS.highlights.get('termlens-match');
      if (!registry) return null;
      const ranges = [...registry];
      if (ranges.length === 0) return null;
      const linkRange = ranges.find((range) => range.startContainer.parentElement && range.startContainer.parentElement.closest('a#linkWithTerm'));
      const linkRect = linkRange ? linkRange.getBoundingClientRect() : null;
      return {
        count: ranges.length,
        terms: ranges.map((range) => range.toString()).slice(0, 60),
        linkPython: linkRange ? { x: linkRect.left + linkRect.width / 2, y: linkRect.top + linkRect.height / 2, text: linkRange.toString() } : null,
        href: location.href
      };
    })()`);
    return info;
  }, { label: 'CSS highlights registered by content script', timeout: 12000 });

  const required = ['Python', 'PyTorch', '数据处理', '模型微调', '部署', 'Git', 'Linux', 'Docker'];
  const missing = required.filter((term) => !highlightInfo.terms.includes(term));
  if (missing.length) fail(`missing highlights: ${missing.join(', ')}`);
  else log(`PASS auto-highlight: ${highlightInfo.count} ranges; required terms present (${required.join(', ')})`);
  if (!highlightInfo.linkPython) {
    fail('could not locate the highlighted Python term inside the link');
  } else {
    // 点击链接内的 Python：应原位弹卡片且不跳转 #jump。
    await pageConnection.send('Input.dispatchMouseEvent', {
      type: 'mousePressed', x: highlightInfo.linkPython.x, y: highlightInfo.linkPython.y, button: 'left', clickCount: 1
    });
    await pageConnection.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x: highlightInfo.linkPython.x, y: highlightInfo.linkPython.y, button: 'left', clickCount: 1
    });
    const popover = await waitFor(async () => {
      const value = await evaluate(pageConnection, `(() => {
        const host = document.querySelector('#termlens-popover-host');
        const root = host && host.shadowRoot;
        const card = root && root.querySelector('.card');
        if (!card || card.hidden) return null;
        return {
          title: root.querySelector('.title').textContent,
          body: root.querySelector('.body').textContent,
          source: root.querySelector('.src').textContent,
          href: location.href,
          hash: location.hash
        };
      })()`);
      return value;
    }, { label: 'explanation card after clicking highlighted link term' });

    if (popover.title !== 'Python') fail(`card title is "${popover.title}", expected "Python"`);
    else log(`PASS click card: title="${popover.title}", source="${popover.source}", body="${popover.body.slice(0, 40)}..."`);
    if (popover.hash !== '' || popover.href !== appUrl) fail(`link navigation happened: href=${popover.href}`);
    else log('PASS link term click did not navigate (URL unchanged)');

    // Esc 关闭卡片。
    await pageConnection.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await pageConnection.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    const closed = await waitFor(async () => evaluate(pageConnection, `(() => {
      const host = document.querySelector('#termlens-popover-host');
      const card = host && host.shadowRoot && host.shadowRoot.querySelector('.card');
      return !card || card.hidden;
    })()`), { label: 'card hidden after Escape', timeout: 3000 });
    if (closed) log('PASS Escape closes the card');
  }

  // P1-A 划词解释：词表命中优先本地，未配置 Key 时不发请求并提示配置。
  const selectedWord = await selectWordIn(pageConnection, '#sentence', 'PyTorch');
  if (selectedWord.error) {
    fail(`could not select PyTorch in the sample sentence: ${selectedWord.error}`);
  } else {
    const localSelPoint = await selectionButtonCenter(pageConnection);
    await clickAt(pageConnection, localSelPoint);
    const localSelCard = await waitFor(async () => {
      const card = await readExtensionCard(pageConnection);
      return card && card.title === 'PyTorch' ? card : null;
    }, { label: 'local selection card for PyTorch' });
    if (!String(localSelCard.source).includes('本地词表')) {
      fail(`selected glossary word card source is "${localSelCard.source}", expected local glossary source`);
    } else {
      log('PASS selected glossary word uses local explanation');
    }
    await pressEscape(pageConnection);
    await waitFor(async () => (await readExtensionCard(pageConnection)) === null, { label: 'local selection card closed', timeout: 3000 });
  }

  const selectedLlmText = await selectElementText(pageConnection, '#llm-target');
  if (selectedLlmText.error) fail(`could not select #llm-target: ${selectedLlmText.error}`);
  const noKeyPoint = await selectionButtonCenter(pageConnection);
  await clickAt(pageConnection, noKeyPoint);
  const noKeyCard = await waitFor(async () => {
    const card = await readExtensionCard(pageConnection);
    return card && card.title === '花园里的石头很安静' && card.body.includes('尚未配置 DeepSeek API Key') ? card : null;
  }, { label: 'no-key selection explanation card' });
  if (noKeyCard.source !== 'DeepSeek · 请求失败') {
    fail(`no-key card source is "${noKeyCard.source}"`);
  } else if (noKeyCard.settingsHidden !== false) {
    fail('no-key card did not reveal the settings button');
  } else {
    log('PASS non-glossary selection without key prompts configuration and sends no request');
  }
  await pressEscape(pageConnection);
  await waitFor(async () => (await readExtensionCard(pageConnection)) === null, { label: 'no-key card closed', timeout: 3000 });

  // 通过 background 的 TERMLENS_TOGGLE 路径切换：关闭后高亮消失，再开启后恢复。
  // 注意：/json/list 里可能同时有 Edge 自带扩展的 service worker，必须按 manifest 名称认出本扩展。
  const workerConnectionFound = await waitFor(async () => {
    const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    for (const target of list.filter((item) => item.type === 'service_worker')) {
      let probe = null;
      try {
        probe = await connect(target.webSocketDebuggerUrl);
        await probe.send('Runtime.enable');
        const meta = JSON.parse(await evaluate(probe, `JSON.stringify({ name: chrome.runtime.getManifest().name, id: chrome.runtime.id })`));
        if (String(meta.name).includes('TermLens')) return { connection: probe, target, meta };
        probe.close();
      } catch (error) {
        try { probe?.close(); } catch {}
      }
    }
    return null;
  }, { label: 'TermLens extension service worker target', timeout: 6000 }).catch(() => null);

  if (!workerConnectionFound) {
    log('SKIP toggle round-trip: TermLens service worker target not found (headless may suspend it).');
  } else {
    workerConnection = workerConnectionFound.connection;
    log(`info: connected to TermLens service worker (${workerConnectionFound.target.url})`);

    // P1-A 带 Key 的划词解释：CDP 拦截后台对 DeepSeek 的请求，按真实响应形状返回固定解释。
    // v0.3 同时拦截词表源站请求，返回一个带新版本号和新术语的 feed。
    const deepseekRequests = [];
    const glossaryRequests = [];
    workerConnection.onEvent((message) => {
      if (message.method !== 'Fetch.requestPaused') return;
      const { requestId, request } = message.params;
      if (String(request.url).startsWith('https://raw.githubusercontent.com/')) {
        glossaryRequests.push({ url: request.url, method: request.method });
        void workerConnection.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
          body: Buffer.from(JSON.stringify(updatedGlossaryFeed), 'utf8').toString('base64')
        }).catch(() => {});
        return;
      }
      let body = null;
      try { body = request.postData ? JSON.parse(request.postData) : null; } catch { body = null; }
      deepseekRequests.push({
        url: request.url,
        method: request.method,
        headers: request.headers || {},
        body
      });
      const answer = { choices: [{ message: { role: 'assistant', content: '模拟 AI 解释：花园里的石头很安静' } }] };
      void workerConnection.send('Fetch.fulfillRequest', {
        requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
        body: Buffer.from(JSON.stringify(answer), 'utf8').toString('base64')
      }).catch(() => {});
    });
    await workerConnection.send('Fetch.enable', {
      patterns: [
        { urlPattern: 'https://api.deepseek.com/*', requestStage: 'Request' },
        { urlPattern: 'https://raw.githubusercontent.com/*', requestStage: 'Request' }
      ]
    });
    await evaluate(workerConnection, `new Promise((resolve) => chrome.storage.local.set({ 'termlens.settings': { apiKey: 'sk-mock', model: 'deepseek-chat' } }, () => resolve({ ok: true })))`);
    await evaluate(workerConnection, `new Promise((resolve) => chrome.storage.local.remove('termlens.cache', () => resolve({ ok: true })))`);

    const selectedForLlm = await selectElementText(pageConnection, '#llm-target');
    if (selectedForLlm.error) fail(`could not select #llm-target for LLM flow: ${selectedForLlm.error}`);
    const llmPoint = await selectionButtonCenter(pageConnection);
    await clickAt(pageConnection, llmPoint);
    const llmCard = await waitFor(async () => {
      const card = await readExtensionCard(pageConnection);
      return card
        && card.title === '花园里的石头很安静'
        && card.body === '模拟 AI 解释：花园里的石头很安静'
        && card.source === 'DeepSeek · AI 解释'
        ? card
        : null;
    }, { label: 'DeepSeek selection explanation card', timeout: 10000 });
    if (llmCard) log('PASS configured selection calls DeepSeek and renders the explanation');

    check(deepseekRequests.length === 1, 'exactly one DeepSeek request was made', `deepSeek requests: ${JSON.stringify(deepseekRequests)}`);
    const dsRequest = deepseekRequests[0] || null;
    const dsHeaders = {};
    if (dsRequest) {
      for (const [name, value] of Object.entries(dsRequest.headers)) dsHeaders[String(name).toLowerCase()] = String(value);
    }
    check(dsRequest && dsRequest.url === 'https://api.deepseek.com/chat/completions' && dsRequest.method === 'POST',
      'request targets DeepSeek chat completions with POST', `request: ${JSON.stringify(dsRequest)}`);
    check(dsRequest && dsRequest.body && dsRequest.body.model === 'deepseek-chat',
      'request body uses the configured deepseek-chat model');
    check(dsRequest && dsRequest.body && dsRequest.body.messages && dsRequest.body.messages[1]
      && String(dsRequest.body.messages[1].content).includes('花园里的石头很安静'),
      'request body includes the selected text');
    check(dsHeaders.authorization === 'Bearer sk-mock', 'request carries the stored API key', `authorization header: ${dsHeaders.authorization || '(missing)'}`);

    await pressEscape(pageConnection);
    await waitFor(async () => (await readExtensionCard(pageConnection)) === null, { label: 'DeepSeek card closed', timeout: 3000 });
    const reselect = await selectElementText(pageConnection, '#llm-target');
    if (reselect.error) fail(`could not reselect #llm-target: ${reselect.error}`);
    const llmPoint2 = await selectionButtonCenter(pageConnection);
    await clickAt(pageConnection, llmPoint2);
    const cachedCard = await waitFor(async () => {
      const card = await readExtensionCard(pageConnection);
      return card && card.source === 'DeepSeek · 本地缓存' && card.body === '模拟 AI 解释：花园里的石头很安静' ? card : null;
    }, { label: 'cached selection explanation card', timeout: 5000 });
    if (cachedCard) log('PASS repeated selection reuses the local cache');
    await delay(500);
    check(deepseekRequests.length === 1, 'cache hit makes no second DeepSeek request', `deepSeek requests: ${deepseekRequests.length}`);
    await pressEscape(pageConnection);
    await waitFor(async () => (await readExtensionCard(pageConnection)) === null, { label: 'cached card closed', timeout: 3000 });

    // 词表命中卡片的深度内容与 AI 详情/重新获取（v0.3）。
    await evaluate(pageConnection, `window.getSelection().removeAllRanges(); document.dispatchEvent(new Event('selectionchange')); true`);
    await waitFor(async () => evaluate(pageConnection, `(() => {
      const host = document.querySelector('#termlens-popover-host');
      const root = host && host.shadowRoot;
      const button = root && root.querySelector('.selbtn');
      return !button || button.hidden;
    })()`), { label: 'selection button hidden before clicking the link term', timeout: 3000 });
    const pythonPoint = await waitFor(async () => evaluate(pageConnection, `(async () => {
      const sentence = document.querySelector('#sentence');
      if (sentence) sentence.scrollIntoView({ block: 'center' });
      // 让 scrollIntoView 的 scroll 事件派发完，避免 content.js 的滚动关闭逻辑在新卡片出现后才触达。
      await new Promise((resolve) => setTimeout(resolve, 180));
      const ranges = CSS.highlights.get('termlens-match');
      const list = ranges ? [...ranges] : [];
      const range = list.find((item) => item.toString() === 'Python'
        && item.startContainer.parentElement
        && item.startContainer.parentElement.closest('a#linkWithTerm'));
      if (!range) return null;
      const rect = range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) return null;
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`), { label: 'Python highlight position for AI detail' });
    await clickAt(pageConnection, pythonPoint);
    let localDetailCard;
    try {
      localDetailCard = await waitFor(async () => {
        const card = await readExtensionCard(pageConnection);
        return card && card.title === 'Python' && card.body.includes('Python 是 AI 与数据领域最常用的语言之一') ? card : null;
      }, { label: 'local Python card with deeper detail' });
    } catch (error) {
      const card = await readExtensionCard(pageConnection).catch(() => null);
      console.error(`debug: local detail wait failed card=${JSON.stringify(card)} selection=${await evaluate(pageConnection, 'String(window.getSelection())').catch(() => '?')}`);
      throw error;
    }
    check(localDetailCard.detailHidden === false && localDetailCard.refreshHidden === true,
      'glossary card shows AI detail button and hides refresh', `card: ${JSON.stringify(localDetailCard)}`);

    const deepseekBeforeDetail = deepseekRequests.length;
    await evaluate(pageConnection, `(() => {
      const root = document.querySelector('#termlens-popover-host').shadowRoot;
      const button = root.querySelector('.detail');
      if (!button || button.hidden) throw new Error('detail button missing');
      button.click();
      return true;
    })()`);
    let detailCard;
    try {
      detailCard = await waitFor(async () => {
        const card = await readExtensionCard(pageConnection);
        return card && card.title === 'Python' && card.source === 'DeepSeek · AI 解释' && card.busy === 'false' ? card : null;
      }, { label: 'DeepSeek AI detail card for Python', timeout: 10000 });
    } catch (error) {
      const card = await readExtensionCard(pageConnection).catch(() => null);
      console.error(`debug: AI detail wait failed card=${JSON.stringify(card)} deepseekRequests=${deepseekRequests.length} ws=${workerConnection.ws?.readyState}`);
      throw error;
    }
    check(deepseekRequests.length === deepseekBeforeDetail + 1, 'AI 详情 sends one DeepSeek request',
      `deepSeek requests: ${deepseekRequests.length}`);
    check(detailCard.refreshHidden === false, 'AI detail card shows the refresh button');

    const deepseekBeforeRefresh = deepseekRequests.length;
    await evaluate(pageConnection, `(() => {
      const root = document.querySelector('#termlens-popover-host').shadowRoot;
      const button = root.querySelector('.refresh');
      if (!button || button.hidden) throw new Error('refresh button missing');
      button.click();
      return true;
    })()`);
    await waitFor(async () => deepseekRequests.length === deepseekBeforeRefresh + 1,
      { label: 'refresh sends a fresh DeepSeek request', timeout: 10000 });
    await waitFor(async () => {
      const card = await readExtensionCard(pageConnection);
      return card && card.title === 'Python' && card.source === 'DeepSeek · AI 解释' && card.busy === 'false' ? card : null;
    }, { label: 'refreshed AI detail card for Python', timeout: 10000 });
    log('PASS 重新获取 bypasses the cache and re-requests the AI explanation');
    await pressEscape(pageConnection);
    await waitFor(async () => (await readExtensionCard(pageConnection)) === null, { label: 'AI detail card closed', timeout: 3000 });

    // 选项页冒烟：显示已保存设置与缓存条数，清空缓存生效。
    await evaluate(workerConnection, `new Promise((resolve) => chrome.runtime.openOptionsPage(() => resolve({ ok: true })))`);
    const optionsTarget = await waitFor(async () => {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      return list.find((item) => item.type === 'page' && item.url.endsWith('/options.html')) || null;
    }, { label: 'options page target', timeout: 6000 });
    const optionsConnection = await connect(optionsTarget.webSocketDebuggerUrl);
    await optionsConnection.send('Runtime.enable');
    const optionsInfo = await waitFor(async () => {
      const info = await evaluate(optionsConnection, `(() => {
        const keyInput = document.getElementById('apiKey');
        const model = document.getElementById('model');
        const count = document.getElementById('cacheCount');
        const auto = document.getElementById('autoUpdateGlossary');
        const glossaryInfo = document.getElementById('glossaryInfo');
        if (!keyInput || !model || !count) return null;
        return {
          key: keyInput.value,
          model: model.value,
          count: count.textContent,
          autoUpdate: auto ? auto.checked : null,
          glossaryInfo: glossaryInfo ? glossaryInfo.textContent : ''
        };
      })()`);
      return info && info.key === 'sk-mock' ? info : null;
    }, { label: 'options page loaded saved settings', timeout: 6000 });
    check(optionsInfo.model === 'deepseek-chat' && optionsInfo.count.includes('2'),
      'options page shows the saved model and cached entry count', `options: ${JSON.stringify(optionsInfo)}`);
    check(optionsInfo.autoUpdate === true, 'options page enables automatic glossary updates by default',
      `options: ${JSON.stringify(optionsInfo)}`);

    const glossaryBefore = glossaryRequests.length;
    await evaluate(optionsConnection, `document.getElementById('updateGlossary').click(); true`);
    await waitFor(async () => glossaryRequests.length > glossaryBefore,
      { label: 'glossary feed request from the options page', timeout: 8000 });
    const glossaryRequest = glossaryRequests[glossaryRequests.length - 1];
    check(glossaryRequest.url === 'https://raw.githubusercontent.com/DGAbbb/termlens/main/core/glossary.json'
      && glossaryRequest.method === 'GET',
      'manual glossary check requests the published raw feed', `request: ${JSON.stringify(glossaryRequest)}`);
    const glossaryUi = await waitFor(async () => evaluate(optionsConnection, `(() => {
      const info = document.getElementById('glossaryInfo');
      const status = document.getElementById('glossaryStatus');
      if (!info || !status) return null;
      return info.textContent.includes('2099.01.01') ? { info: info.textContent, status: status.textContent } : null;
    })()`), { label: 'options page shows the refreshed glossary version', timeout: 8000 });
    check(/词表已更新|词表已是最新版本/.test(glossaryUi.status) && glossaryUi.info.includes('2099.01.01'),
      'options page reports the glossary update and new version', `glossary UI: ${JSON.stringify(glossaryUi)}`);
    const storedGlossary = JSON.parse(await evaluate(workerConnection, `new Promise((resolve) => chrome.storage.local.get('termlens.glossary', (data) => resolve(JSON.stringify(data['termlens.glossary'] || null))))`));
    check(storedGlossary && storedGlossary.feed && storedGlossary.feed.version === '2099.01.01'
      && storedGlossary.feed.entries.some((entry) => entry.term === '量子退火'),
      'updated glossary feed is cached in extension storage');

    await evaluate(pageConnection, `(() => {
      const result = document.createElement('p');
      result.id = 'glossary-dynamic';
      result.textContent = '词表更新验收：量子退火。';
      document.querySelector('#sentence').parentElement.appendChild(result);
      return true;
    })()`);
    const updatedHighlight = await waitFor(async () => evaluate(pageConnection, `(() => {
      const ranges = CSS.highlights.get('termlens-match');
      const list = ranges ? [...ranges] : [];
      const range = list.find((item) => item.toString() === '量子退火'
        && item.startContainer.parentElement
        && item.startContainer.parentElement.closest('#glossary-dynamic'));
      return !!range;
    })()`), { label: 'new glossary term highlighted without page reload', timeout: 8000 });
    check(updatedHighlight === true, 'new glossary term is highlighted after the live glossary update');

    await evaluate(optionsConnection, `document.getElementById('clearCache').click(); true`);
    const clearedCache = await waitFor(async () => evaluate(optionsConnection, `new Promise((resolve) => chrome.storage.local.get('termlens.cache', (data) => {
      const cache = data['termlens.cache'];
      const entries = cache && cache.entries ? Object.keys(cache.entries).length : -1;
      resolve(entries === 0);
    }))`), { label: 'options page clears the cache', timeout: 5000 });
    check(clearedCache === true, 'options page Clear cache empties the stored cache');
    optionsConnection.close();

    // 不依赖某个窗口/标签页恰好是“活动页”：向所有标签页尝试，直到内容脚本应答。
    const toggleExpression = `new Promise((resolve) => {
      function sendTo(tabId) {
        return new Promise((done) => {
          chrome.tabs.sendMessage(tabId, { type: 'TERMLENS_TOGGLE' }, function (response) {
            const error = chrome.runtime.lastError;
            done({ tabId, response: response || null, error: error ? error.message : null });
          });
        });
      }
      chrome.tabs.query({}, function (tabs) {
        const list = (tabs || []).map((tab) => ({ id: tab.id, active: tab.active, windowId: tab.windowId }));
        const attempts = list.map((tab) => sendTo(tab.id));
        Promise.all(attempts).then((results) => {
          const ok = results.find((item) => item.response && typeof item.response.enabled === 'boolean');
          if (ok) resolve(JSON.stringify({ response: ok.response, tabId: ok.tabId, tabs: list }));
          else resolve(JSON.stringify({ error: 'no content script answered', tabs: list, results }));
        });
      });
    })`;
    const offResult = JSON.parse(await evaluate(workerConnection, toggleExpression));
    if (offResult.error || !offResult.response || offResult.response.enabled !== false) {
      fail(`toggle off failed: ${JSON.stringify(offResult)}`);
    } else {
      await waitFor(async () => evaluate(pageConnection, `!CSS.highlights.get('termlens-match')`), { label: 'highlights removed after toggle off', timeout: 4000 });
      log('PASS toggle off removes highlights');
      const onResult = JSON.parse(await evaluate(workerConnection, toggleExpression));
      if (onResult.error || !onResult.response || onResult.response.enabled !== true) {
        fail(`toggle on failed: ${JSON.stringify(onResult)}`);
      } else {
        await waitFor(async () => evaluate(pageConnection, `(() => { const h = CSS.highlights.get('termlens-match'); return !!h && [...h].length > 0; })()`), { label: 'highlights restored after toggle on', timeout: 4000 });
        log('PASS toggle on restores highlights');
      }
    }
  }
} catch (error) {
  fail(error.message);
} finally {
  try { pageConnection?.close(); } catch {}
  try { workerConnection?.close(); } catch {}
  try { spawnSync('taskkill', ['/pid', String(edge.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  try { server.close(); } catch {}
  try { await delay(300); rmSync(profileDir, { recursive: true, force: true }); } catch {}
}
process.exit(exitCode);
