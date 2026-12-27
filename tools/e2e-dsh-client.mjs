/**
 * DSH 客户端插件的离线验收：不启动 DSH GUI，不改动任何正在运行的 DSH 页面。
 * 用本机 Edge（Chromium）无头模式打开 test-page/dsh-harness.html（模拟 DSH 聊天 DOM），
 * 加载构建产物 dsh-termlens/client.js，通过最小宿主桩（模块加载器、ctx、React 钩子）
 * 验证：自动高亮、跳过代码/输入/可编辑/忽略区域、点击术语出卡片、Esc/关闭按钮/点空白关闭、
 * 开关往返、动态消息补扫、dispose 清理。
 * 用法：node tools/e2e-dsh-client.mjs        （可用 EDGE_PATH 指定浏览器路径）
 * 说明：这是离线逻辑验收，不验证 DSH 真实界面样式与槽位渲染；真实 DSH 视觉验证仍需人工。
 */
import http from 'node:http';
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const clientPath = path.join(root, 'dsh-termlens', 'client.js');
const harnessPath = path.join(root, 'test-page', 'dsh-harness.html');
const edgePath = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const bundledFeed = JSON.parse(readFileSync(path.join(root, 'core', 'glossary.json'), 'utf8'));
const updatedFeed = {
  ...bundledFeed,
  version: '2099.01.01',
  updatedAt: new Date().toISOString(),
  entries: bundledFeed.entries.concat([{
    id: 'test-feed-entry',
    term: '量子退火',
    aliases: [],
    category: '交叉学科',
    definition: '离线验收用的新词条。',
    detail: '用于验证宿主词表更新后，高亮与本地解释能立即生效。',
    example: '测试用的量子退火示例句子。',
    volatile: true
  }])
};

if (typeof WebSocket !== 'function') {
  console.error('FAIL: this Node version has no global WebSocket; Node 22+ is required for the CDP client.');
  process.exit(1);
}
if (!existsSync(edgePath)) {
  console.error(`FAIL: Edge executable not found at ${edgePath} (set EDGE_PATH to override).`);
  process.exit(1);
}
if (!existsSync(clientPath) || !existsSync(harnessPath)) {
  console.error('FAIL: missing dsh-termlens/client.js or test-page/dsh-harness.html; run node tools/build.mjs first.');
  process.exit(1);
}

const hostCalls = [];
const glossaryCalls = [];
let glossaryUpdateServed = false;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'POST' && url.pathname === '/termlens/explain') {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { body = {}; }
      hostCalls.push(body);
      const text = typeof body.text === 'string' ? body.text : '';
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, explanation: '模拟 AI 解释：' + text }));
    });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/termlens/glossary') {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { body = {}; }
      glossaryCalls.push(body);
      const isCheck = body.action === 'check';
      const updated = isCheck && !glossaryUpdateServed;
      if (updated) glossaryUpdateServed = true;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, updated, feed: updatedFeed, checkedAt: Date.now() }));
    });
    return;
  }
  if (url.pathname === '/' || url.pathname === '/dsh-harness.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(harnessPath));
    return;
  }
  if (url.pathname === '/client.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(clientPath));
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
const appUrl = `http://127.0.0.1:${appPort}/dsh-harness.html`;

const profileDir = mkdtempSync(path.join(tmpdir(), 'termlens-dsh-harness-'));
const edge = spawn(edgePath, [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--remote-debugging-port=0',
  `--user-data-dir=${profileDir}`,
  '--window-size=1280,900',
  appUrl,
], { stdio: 'ignore' });

let exitCode = 0;
const log = (message) => console.log(message);
const fail = (message) => { console.error(`FAIL: ${message}`); exitCode = 1; };
const check = (condition, okMessage, badMessage) => {
  if (condition) { log(`PASS ${okMessage}`); return true; }
  fail(badMessage || okMessage);
  return false;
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
        }
      });
      ws.addEventListener('close', () => {
        for (const { rej } of pending.values()) rej(new Error('CDP socket closed'));
        pending.clear();
      });
      resolve({ ws, send, close: () => ws.close() });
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

const readHighlights = `(() => {
  const registry = CSS.highlights && CSS.highlights.get('termlens-dsh');
  const ranges = registry ? [...registry] : [];
  return ranges.map((range) => {
    const parent = range.startContainer.parentElement;
    const root = parent ? parent.closest('[data-text-interaction-source]') : null;
    const forbidden = parent ? parent.closest('pre, code, input, textarea, [contenteditable], [data-termlens-ignore], #outside-scope, #flow-2') : null;
    return { text: range.toString(), rootId: root ? root.id : null, forbidden: !!forbidden };
  });
})()`;

const readCard = (localeKey) => `(() => {
  const h = window.__TERMLENS_HARNESS;
  const tree = h.render('shell.overlay/termlens-card', '${localeKey}');
  if (!tree) return null;
  const root = h.findAll(tree, 'div').find((node) => node.props['data-termlens-card'] !== undefined);
  return {
    text: h.text(tree),
    title: root ? root.props['aria-label'] : null,
    style: root ? root.props.style : null,
    styleText: h.findAll(tree, 'style').map((node) => h.text(node)).join('\\n')
  };
})()`;

const readReader = (localeKey) => `(() => {
  const h = window.__TERMLENS_HARNESS;
  const tree = h.render('shell.overlay/termlens-card', '${localeKey}');
  if (!tree) return null;
  const divs = h.findAll(tree, 'div');
  const overlay = divs.find((node) => node.props['data-termlens-reader'] !== undefined);
  const panel = divs.find((node) => node.props['data-termlens-reader-panel'] !== undefined);
  if (!overlay || !panel) return null;
  const scroll = divs.find((node) => node.props['data-termlens-reader-scroll'] !== undefined);
  const floating = divs.find((node) => node.props['data-termlens-floating-card'] !== undefined);
  return {
    text: h.text(panel),
    title: panel.props['aria-label'],
    style: panel.props.style,
    overlayStyle: overlay.props.style,
    scrollStyle: scroll ? scroll.props.style : null,
    floatAriaHidden: floating ? floating.props['aria-hidden'] : undefined,
    hasClose: !!h.findButton(tree, 'data-termlens-reader-close', '')
  };
})()`;

let pageConnection;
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
    const page = list.find((item) => item.type === 'page' && item.url.startsWith(appUrl));
    return page ? list : null;
  }, { label: 'harness page target' });

  const pageTarget = targets.find((item) => item.type === 'page' && item.url.startsWith(appUrl));
  pageConnection = await connect(pageTarget.webSocketDebuggerUrl);
  await pageConnection.send('Runtime.enable');
  await pageConnection.send('Page.enable');
  await waitFor(async () => evaluate(pageConnection, 'document.readyState'), { label: 'document ready' });

  const state = await waitFor(async () => {
    const value = await evaluate(pageConnection, `(() => {
      const h = window.__TERMLENS_HARNESS;
      if (!h) return null;
      if (h.error) return { error: h.error };
      if (!h.loaded) return null;
      return { inject: h.inject, slots: Object.keys(h.slots), localeKeys: Object.keys(h.locale[h.slots['conversation.input.left/termlens-toggle']?.options.locale] || {}) };
    })()`);
    return value;
  }, { label: 'plugin factory/apply' });
  if (state.error) throw new Error(`plugin factory/apply error: ${state.error}`);

  // 1. 注册与 locale。
  check(state.slots.includes('conversation.input.left/termlens-toggle'), 'registered conversation.input.left/termlens-toggle');
  check(state.slots.includes('shell.overlay/termlens-card'), 'registered shell.overlay/termlens-card');
  check(JSON.stringify(state.localeKeys.sort()) === JSON.stringify(['de', 'en', 'es', 'fr', 'ja', 'pt', 'ru', 'zh']), `registered 8 locale dictionaries (${state.localeKeys.join(', ')})`);

  // 2. 自动高亮与跳过规则。
  const highlights = await waitFor(async () => {
    const value = await evaluate(pageConnection, readHighlights);
    return value && value.length ? value : null;
  }, { label: 'CSS.highlights registered on load', timeout: 12000 });

  const expectedTerms = ['Python', 'PyTorch', '数据处理', '模型微调', '部署', 'Git', 'Linux', 'Docker', 'AI', 'Linux', 'Docker', 'Git'];
  const actualTerms = highlights.map((item) => item.text).sort();
  check(highlights.length === expectedTerms.length, `12 ranges highlighted (${highlights.length})`);
  check(JSON.stringify(actualTerms) === JSON.stringify(expectedTerms.slice().sort()), 'highlighted terms match expected set', `highlighted terms differ: ${JSON.stringify(actualTerms)}`);
  check(highlights.every((item) => !item.forbidden), 'no highlight inside code/pre/input/textarea/contenteditable/ignored/outside/second flow', 'a highlight leaked into a skipped region');
  const byRoot = highlights.reduce((acc, item) => { acc[item.rootId] = (acc[item.rootId] || 0) + 1; return acc; }, {});
  check(byRoot['reply-1'] === 9 && byRoot['reply-2'] === 2 && byRoot['nested-source'] === 1,
    `ranges grouped by source root: reply-1=${byRoot['reply-1']}, reply-2=${byRoot['reply-2']}, nested-source=${byRoot['nested-source']}`,
    `unexpected source-root grouping: ${JSON.stringify(byRoot)}`);
  check(!('flow-2' in byRoot) && !('outside-scope' in byRoot), 'second flow and text outside chat are not highlighted');

  // v0.3：插件加载后自动向宿主检查词表；首次 check 返回带新词条的版本。
  const initialGlossaryCall = await waitFor(() => glossaryCalls[0] || null, { label: 'initial glossary auto-update request', timeout: 6000 });
  check(initialGlossaryCall.action === 'check' && initialGlossaryCall.autoUpdate === true,
    'initial auto-update request uses action=check with autoUpdate=true', `glossary call: ${JSON.stringify(initialGlossaryCall)}`);

  // 3. 开关：默认开 → 关 → 开。
  const toggleInitial = await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('conversation.input.left/termlens-toggle', 'zh');
    const button = h.findButton(tree, 'data-termlens-toggle', '');
    const style = h.findAll(tree, 'style')[0];
    return { hasButton: !!button, label: h.text(tree), pressed: button && button.props['aria-pressed'], title: button && button.props.title, styleText: style ? h.text(style) : '' };
  })()`);
  check(toggleInitial.hasButton && toggleInitial.label.includes('术语高亮'), 'Toggle renders localized "术语高亮" button', `Toggle render: ${JSON.stringify(toggleInitial)}`);
  check(toggleInitial.styleText.includes('::highlight(termlens-dsh)'), 'Toggle carries the ::highlight(termlens-dsh) style rule');
  check(toggleInitial.pressed === true, 'auto-highlight is on by default');

  await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('conversation.input.left/termlens-toggle', 'zh');
    h.findButton(tree, 'data-termlens-toggle', '').props.onClick();
    return true;
  })()`);
  await waitFor(async () => {
    const count = await evaluate(pageConnection, `(() => { const registry = CSS.highlights.get('termlens-dsh'); return registry ? [...registry].length : 0; })()`);
    return count === 0;
  }, { label: 'highlights removed after toggle off', timeout: 4000 });
  const afterOff = await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('conversation.input.left/termlens-toggle', 'zh');
    const button = h.findButton(tree, 'data-termlens-toggle', '');
    return { pressed: button && button.props['aria-pressed'], title: button && button.props.title, stored: localStorage.getItem('termlens.dsh.enabled') };
  })()`);
  check(afterOff.pressed === false && afterOff.title.includes('已关闭'), 'toggle off updates button state');
  check(afterOff.stored === '0', 'toggle off persists localStorage flag');

  await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('conversation.input.left/termlens-toggle', 'zh');
    h.findButton(tree, 'data-termlens-toggle', '').props.onClick();
    return true;
  })()`);
  await waitFor(async () => {
    const count = await evaluate(pageConnection, `(() => { const registry = CSS.highlights.get('termlens-dsh'); return registry ? [...registry].length : 0; })()`);
    return count === expectedTerms.length;
  }, { label: 'highlights restored after toggle on', timeout: 4000 });
  check(true, 'toggle on restores all 12 highlights');

  // 4. 点击 Python → 原位卡片。
  const clickInfo = await evaluate(pageConnection, `(() => {
    const registry = CSS.highlights.get('termlens-dsh');
    const range = [...registry].find((item) => item.toString() === 'Python'
      && item.startContainer.parentElement.closest('[data-text-interaction-source]').id === 'reply-1');
    if (!range) return { error: 'Python range not found' };
    const rect = range.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const target = document.elementFromPoint(x, y) || document.body;
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 1, clientX: x, clientY: y }));
    return { x, y, target: target.tagName };
  })()`);
  if (clickInfo.error) throw new Error(clickInfo.error);

  const card = await waitFor(async () => evaluate(pageConnection, readCard('zh')), { label: 'explanation card after clicking Python' });
  check(card.title === 'Python', `card aria-label is "${card.title}"`, `card aria-label is "${card.title}", expected "Python"`);
  check(card.text.includes('简洁易学的通用编程语言'), 'compact card shows the short local glossary definition');
  check(card.text.includes('展开全文'), 'compact card offers an expand-to-read button');
  check(!card.text.includes('Python 是 AI 与数据领域最常用的语言之一'), 'compact card keeps deeper detail out of the floating card');
  check(card.text.includes('本地词表 · 离线解释'), 'card shows offline source footer');
  const detailButton = await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('shell.overlay/termlens-card', 'zh');
    return !!h.findButton(tree, 'data-termlens-card-detail', '');
  })()`);
  check(detailButton === true, 'local glossary card offers an AI detail button');
  check(card.style && card.style.position === 'fixed' && card.style.pointerEvents === 'auto', 'card is a fixed overlay that accepts pointer events');
  check(card.style && card.style.background === 'var(--dsw-alias-bg-layer-1, #ffffff)', 'card inline background falls back to opaque white', `card inline background: ${card.style && card.style.background}`);
  check(card.styleText.includes('[data-termlens-card]') && card.styleText.includes('background-color: #ffffff !important')
    && card.styleText.includes('body[data-ds-dark-theme] [data-termlens-card]') && card.styleText.includes('opacity: 1 !important'),
    'card carries opaque light/dark surface CSS', `card styles: ${card.styleText}`);
  const surfaceRules = await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('shell.overlay/termlens-card', 'zh');
    const style = h.findAll(tree, 'style').map((node) => h.text(node)).join('\\n');
    if (!style) return null;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(style);
      return Array.from(sheet.cssRules).map((rule) => ({
        selector: rule.selectorText,
        background: rule.style.getPropertyValue('background-color'),
        important: rule.style.getPropertyPriority('background-color'),
        opacity: rule.style.getPropertyValue('opacity')
      }));
    } catch (error) {
      return { error: String(error) };
    }
  })()`);
  const lightSurface = Array.isArray(surfaceRules) ? surfaceRules.find((rule) => rule.selector === '[data-termlens-card]') : null;
  const darkSurface = Array.isArray(surfaceRules) ? surfaceRules.find((rule) => rule.selector === 'body[data-ds-dark-theme] [data-termlens-card]') : null;
  check(lightSurface && lightSurface.background === 'rgb(255, 255, 255)' && lightSurface.important === 'important' && lightSurface.opacity === '1',
    'light card surface rule is opaque white with !important', `surface rules: ${JSON.stringify(surfaceRules)}`);
  check(darkSurface && darkSurface.background === 'rgb(31, 36, 48)',
    'dark card surface rule is opaque dark', `surface rules: ${JSON.stringify(surfaceRules)}`);

  const openedReader = await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('shell.overlay/termlens-card', 'zh');
    const button = h.findButton(tree, 'data-termlens-card-expand', '');
    if (!button) return { error: 'expand button missing' };
    button.props.onClick({ preventDefault: function () {}, stopPropagation: function () {} });
    return { ok: true };
  })()`);
  if (openedReader.error) fail(openedReader.error);
  const reader = await waitFor(async () => evaluate(pageConnection, readReader('zh')), { label: 'full reading layer after clicking expand' });
  check(reader.title === 'Python' && reader.text.includes('Python 是 AI 与数据领域最常用的语言之一'),
    'full reading layer shows deeper glossary detail');
  check(reader.style && reader.style.display === 'flex' && reader.style.flexDirection === 'column'
    && reader.style.overflow === 'hidden' && typeof reader.style.maxHeight === 'string' && reader.style.maxHeight.endsWith('px'),
    'reading panel is clamped with a max-height column layout', `reader style: ${JSON.stringify(reader.style)}`);
  check(reader.scrollStyle && reader.scrollStyle.overflowY === 'auto' && reader.scrollStyle.minHeight === 0,
    'reading body scrolls inside the clamped panel', `scroll style: ${JSON.stringify(reader.scrollStyle)}`);
  check(reader.overlayStyle && reader.overlayStyle.position === 'fixed' && reader.overlayStyle.zIndex === 1200
    && reader.overlayStyle.background === 'rgba(0, 0, 0, 0.35)',
    'reading layer renders as a fixed modal above the floating card');
  check(reader.hasClose === true && reader.floatAriaHidden === 'true',
    'reading layer has a collapse control and marks the floating card aria-hidden');

  await evaluate(pageConnection, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true`);
  await waitFor(async () => (await evaluate(pageConnection, readReader('zh'))) === null, { label: 'reading layer hidden after first Escape', timeout: 3000 });
  const cardAfterReader = await evaluate(pageConnection, readCard('zh'));
  check(cardAfterReader && cardAfterReader.title === 'Python' && cardAfterReader.text.includes('简洁易学的通用编程语言'),
    'Escape closes the reading layer first, leaving the compact card visible');

  const cardEn = await evaluate(pageConnection, readCard('en'));
  check(cardEn && cardEn.text.includes('Local glossary · offline'), 'English locale dictionary renders card source');

  // 关闭按钮（英文文案 Close）。
  await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('shell.overlay/termlens-card', 'en');
    const button = h.findButton(tree, 'aria-label', 'Close');
    if (!button) throw new Error('Close button missing');
    button.props.onClick({ preventDefault: function () {}, stopPropagation: function () {} });
    return true;
  })()`);
  await waitFor(async () => (await evaluate(pageConnection, readCard('zh'))) === null, { label: 'card hidden after Close', timeout: 3000 });
  check(true, 'Close button hides the card');

  // 5. 重开 → Esc 关闭。
  const reopen = async () => {
    await evaluate(pageConnection, `(() => {
      const range = [...CSS.highlights.get('termlens-dsh')].find((item) => item.toString() === 'Python'
        && item.startContainer.parentElement.closest('[data-text-interaction-source]').id === 'reply-1');
      if (!range) throw new Error('Python range not found after reopen');
      const rect = range.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const target = document.elementFromPoint(x, y) || document.body;
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 1, clientX: x, clientY: y }));
      return true;
    })()`);
    await waitFor(async () => (await evaluate(pageConnection, readCard('zh'))) !== null, { label: 'card re-opened', timeout: 3000 });
  };
  await reopen();
  await evaluate(pageConnection, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true`);
  await waitFor(async () => (await evaluate(pageConnection, readCard('zh'))) === null, { label: 'card hidden after Escape', timeout: 3000 });
  check(true, 'Escape closes the card');

  // 6. 重开 → 点击非术语位置关闭。
  await reopen();
  await evaluate(pageConnection, `(() => {
    const outside = document.querySelector('#outside-scope');
    const rect = outside.getBoundingClientRect();
    const x = rect.left + 6;
    const y = rect.top + rect.height / 2;
    const target = document.elementFromPoint(x, y) || outside;
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 1, clientX: x, clientY: y }));
    return true;
  })()`);
  await waitFor(async () => (await evaluate(pageConnection, readCard('zh'))) === null, { label: 'card hidden after clicking a non-term', timeout: 3000 });
  check(true, 'clicking a non-highlighted position closes the card');

  // 7. 动态插入消息 → MutationObserver 补扫。
  const beforeDynamic = await evaluate(pageConnection, `[...CSS.highlights.get('termlens-dsh')].length`);
  await evaluate(pageConnection, `(() => {
    const source = document.createElement('div');
    source.setAttribute('data-text-interaction-source', '');
    source.id = 'reply-dyn';
    const p = document.createElement('p');
    p.textContent = '动态消息里的 数据处理 和 量子退火。';
    source.appendChild(p);
    document.querySelector('#flow').appendChild(source);
    return true;
  })()`);
  const dynamic = await waitFor(async () => {
    const value = await evaluate(pageConnection, `(() => {
      const registry = CSS.highlights.get('termlens-dsh');
      if (!registry) return null;
      const ranges = [...registry];
      const replies = ranges.filter((range) => {
        const root = range.startContainer.parentElement.closest('[data-text-interaction-source]');
        return root && root.id === 'reply-dyn';
      });
      const terms = replies.map((range) => range.toString());
      if (!terms.includes('数据处理') || !terms.includes('量子退火')) return null;
      return { count: ranges.length, terms };
    })()`);
    return value;
  }, { label: 'dynamic message highlighted by MutationObserver (including host-updated feed term)', timeout: 5000 });
  check(dynamic.count === beforeDynamic + 2, `dynamic message added 2 highlights (${beforeDynamic} → ${dynamic.count}: ${dynamic.terms.join(', ')})`);
  check(dynamic.terms.includes('量子退火'), 'host-updated glossary term is highlighted without reload');

  // 7b. 打开含 example/volatile 的词条，确认全文阅读层展示完整内容。
  await evaluate(pageConnection, `(() => {
    const range = [...CSS.highlights.get('termlens-dsh')].find((item) => item.toString() === '量子退火');
    if (!range) throw new Error('量子退火 range not found');
    const rect = range.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const target = document.elementFromPoint(x, y) || document.body;
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 1, clientX: x, clientY: y }));
    return true;
  })()`);
  const dynamicCard = await waitFor(async () => {
    const value = await evaluate(pageConnection, readCard('zh'));
    return value && value.title === '量子退火' ? value : null;
  }, { label: 'host-updated term card' });
  check(dynamicCard.text.includes('离线验收用的新词条') && !dynamicCard.text.includes('测试用的量子退火示例句子'),
    'host-updated term uses compact card summary and keeps the example out of the float');
  await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('shell.overlay/termlens-card', 'zh');
    const button = h.findButton(tree, 'data-termlens-card-expand', '');
    if (!button) throw new Error('expand button missing on host-updated term card');
    button.props.onClick({ preventDefault: function () {}, stopPropagation: function () {} });
    return true;
  })()`);
  const dynamicReader = await waitFor(async () => evaluate(pageConnection, readReader('zh')), { label: 'full reader for host-updated term' });
  check(dynamicReader.text.includes('用于验证宿主词表更新后，高亮与本地解释能立即生效')
    && dynamicReader.text.includes('测试用的量子退火示例句子')
    && dynamicReader.text.includes('该领域变化较快'), 'full reading layer includes detail, example, and volatile note');
  await evaluate(pageConnection, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true`);
  await waitFor(async () => (await evaluate(pageConnection, readCard('zh'))) === null, { label: 'host-updated term card closed', timeout: 3000 });

  // 8. P1-A 选中文本解释：本地优先 → DeepSeek 宿主路由 → 缓存 → 设置 → 无 Key。
  await evaluate(pageConnection, `localStorage.setItem('termlens.dsh.settings', JSON.stringify({ apiKey: 'sk-harness', model: 'deepseek-chat' })); true`);
  const localSelection = await evaluate(pageConnection, `(() => {
    const hit = [...CSS.highlights.get('termlens-dsh')].find((range) => range.toString() === 'Python'
      && range.startContainer.parentElement.closest('[data-text-interaction-source]').id === 'reply-1');
    if (!hit) return { error: 'Python highlight range missing' };
    const range = document.createRange();
    range.setStart(hit.startContainer, hit.startOffset);
    range.setEnd(hit.endContainer, hit.endOffset);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    return { text: selection.toString() };
  })()`);
  if (localSelection.error) throw new Error(localSelection.error);
  const explainReady = await waitFor(async () => evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('conversation.input.left/termlens-toggle', 'zh');
    const button = h.findButton(tree, 'data-termlens-explain', '');
    if (!button || button.props.disabled) return null;
    return { title: button.props.title, label: h.text(tree) };
  })()`), { label: 'explain button enabled for selected text' });
  check(explainReady.label.includes('解释选中'), 'explain button is enabled after selecting text');

  await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('conversation.input.left/termlens-toggle', 'zh');
    h.findButton(tree, 'data-termlens-explain', '').props.onClick();
    return true;
  })()`);
  const localCard = await waitFor(async () => evaluate(pageConnection, readCard('zh')), { label: 'local selection card' });
  check(localCard.title === 'Python' && localCard.text.includes('本地词表 · 离线解释'), 'selected glossary term still uses local explanation', `local selection card: ${JSON.stringify(localCard)}`);
  check(hostCalls.length === 0, 'glossary selection sends no DeepSeek request', `unexpected host calls: ${JSON.stringify(hostCalls)}`);
  await evaluate(pageConnection, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true`);
  await waitFor(async () => (await evaluate(pageConnection, readCard('zh'))) === null, { label: 'local card closed', timeout: 3000 });

  // 选中词表之外的文本 → /termlens/explain → 卡片与缓存。
  await evaluate(pageConnection, `(() => {
    const target = document.querySelector('#llm-target');
    const range = document.createRange();
    range.selectNodeContents(target.firstChild);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    return { text: selection.toString() };
  })()`);
  await waitFor(async () => evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('conversation.input.left/termlens-toggle', 'zh');
    const button = h.findButton(tree, 'data-termlens-explain', '');
    return !!(button && !button.props.disabled);
  })()`), { label: 'explain enabled for non-glossary selection' });
  await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('conversation.input.left/termlens-toggle', 'zh');
    h.findButton(tree, 'data-termlens-explain', '').props.onClick();
    return true;
  })()`);
  const llmCard = await waitFor(async () => {
    const cardValue = await evaluate(pageConnection, readCard('zh'));
    return cardValue && cardValue.text.includes('模拟 AI 解释：花园里的石头很安静') ? cardValue : null;
  }, { label: 'DeepSeek explanation card' });
  check(llmCard.text.includes('DeepSeek · AI 解释'), 'AI explanation card shows DeepSeek source');
  check(llmCard.title === '花园里的石头很安静', `AI card title is selected text (${llmCard.title})`);
  check(hostCalls.length === 1, `exactly one host explain call (${hostCalls.length})`);
  check(hostCalls[0] && hostCalls[0].text === '花园里的石头很安静', 'host received selected text', `host call: ${JSON.stringify(hostCalls[0])}`);
  check(hostCalls[0] && hostCalls[0].apiKey === 'sk-harness' && hostCalls[0].model === 'deepseek-chat', 'host received key and model');
  check(hostCalls[0] && typeof hostCalls[0].context === 'string' && hostCalls[0].context.includes('普通文字'), 'host received surrounding context');
  const cachedEntries = await evaluate(pageConnection, `(() => {
    try { return Object.keys((JSON.parse(localStorage.getItem('termlens.dsh.cache') || 'null') || { entries: {} }).entries || {}).length; } catch (error) { return -1; }
  })()`);
  check(cachedEntries === 1, `explanation stored in localStorage cache (${cachedEntries})`);

  // 再次解释同一选中 → 命中缓存，不增加宿主请求。
  await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('conversation.input.left/termlens-toggle', 'zh');
    h.findButton(tree, 'data-termlens-explain', '').props.onClick();
    return true;
  })()`);
  const cacheCard = await waitFor(async () => {
    const cardValue = await evaluate(pageConnection, readCard('zh'));
    return cardValue && cardValue.text.includes('DeepSeek · 本地缓存') ? cardValue : null;
  }, { label: 'cached explanation card' });
  check(cacheCard.text.includes('模拟 AI 解释：花园里的石头很安静'), 'cached explanation text is reused');
  check(hostCalls.length === 1, 'cache hit makes no additional host call', `hostCalls=${hostCalls.length}`);

  // 设置卡：显示已保存的 Key/模型 → 清空缓存 → 保存关闭 → 清除 Key。
  await evaluate(pageConnection, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true`);
  await waitFor(async () => (await evaluate(pageConnection, readCard('zh'))) === null, { label: 'cache card closed', timeout: 3000 });
  await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('conversation.input.left/termlens-toggle', 'zh');
    h.findButton(tree, 'data-termlens-settings', '').props.onClick();
    return true;
  })()`);
  const settingsInfo = await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.expand(h.render('shell.overlay/termlens-card', 'zh'));
    if (!tree) return null;
    const input = h.findAll(tree, 'input').find((node) => node.props['data-termlens-key-input'] !== undefined);
    const select = h.findAll(tree, 'select').find((node) => node.props['data-termlens-model'] !== undefined);
    const auto = h.findAll(tree, 'input').find((node) => node.props['data-termlens-auto-update'] !== undefined);
    const card = h.findAll(tree, 'div').find((node) => node.props['data-termlens-settings-card'] !== undefined);
    return {
      text: h.text(tree),
      key: input ? input.props.value : null,
      model: select ? select.props.value : null,
      autoUpdate: auto ? auto.props.checked : null,
      cacheLabel: !!h.findButton(tree, 'data-termlens-clear-cache', ''),
      save: !!h.findButton(tree, 'data-termlens-save', ''),
      checkGlossary: !!h.findButton(tree, 'data-termlens-check-glossary', ''),
      style: card ? card.props.style : null
    };
  })()`);
  check(settingsInfo && settingsInfo.key === 'sk-harness' && settingsInfo.model === 'deepseek-chat', 'settings card shows stored key and model', `settings: ${JSON.stringify(settingsInfo)}`);
  check(settingsInfo && settingsInfo.text.includes('本地缓存') && settingsInfo.cacheLabel && settingsInfo.save, 'settings card shows cache count and action buttons');
  check(settingsInfo && settingsInfo.style && typeof settingsInfo.style.maxHeight === 'string' && settingsInfo.style.maxHeight.endsWith('px') && settingsInfo.style.overflowY === 'auto',
    'settings card clamps its height and scrolls internally', `settings card style: ${JSON.stringify(settingsInfo && settingsInfo.style)}`);
  check(settingsInfo && settingsInfo.autoUpdate === true, 'settings card defaults to daily automatic glossary checks');
  check(settingsInfo && settingsInfo.checkGlossary === true, 'settings card offers a manual glossary check button');
  check(settingsInfo && settingsInfo.text.includes('2099.01.01'), 'settings card shows the auto-updated glossary version', `settings text: ${settingsInfo && settingsInfo.text}`);

  const callsBeforeManualCheck = glossaryCalls.length;
  await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.expand(h.render('shell.overlay/termlens-card', 'zh'));
    const button = h.findButton(tree, 'data-termlens-check-glossary', '');
    if (!button) throw new Error('glossary check button missing');
    button.props.onClick();
    return true;
  })()`);
  const manualGlossaryCall = await waitFor(() => glossaryCalls.length > callsBeforeManualCheck ? glossaryCalls[glossaryCalls.length - 1] : null,
    { label: 'manual glossary check request', timeout: 4000 });
  check(manualGlossaryCall.action === 'check' && manualGlossaryCall.force === true && manualGlossaryCall.autoUpdate === true,
    'manual glossary check requests action=check with force=true', `manual check call: ${JSON.stringify(manualGlossaryCall)}`);
  const latestStatus = await waitFor(async () => evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.expand(h.render('shell.overlay/termlens-card', 'zh'));
    const text = h.text(tree);
    return text.includes('词表已是最新') ? text : null;
  })()`), { label: 'manual glossary check shows latest status', timeout: 4000 });
  check(!!latestStatus, 'manual glossary check reports the latest status');

  const clearedCache = await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.expand(h.render('shell.overlay/termlens-card', 'zh'));
    h.findButton(tree, 'data-termlens-clear-cache', '').props.onClick();
    const stored = JSON.parse(localStorage.getItem('termlens.dsh.cache') || 'null') || { entries: {} };
    return { entries: Object.keys(stored.entries || {}).length };
  })()`);
  check(clearedCache.entries === 0, 'settings card Clear cache empties the localStorage cache');

  const savedSettings = await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.expand(h.render('shell.overlay/termlens-card', 'zh'));
    const button = h.findButton(tree, 'data-termlens-save', '');
    if (!button) return { error: 'save button missing' };
    button.props.onClick();
    return {
      cardClosed: h.render('shell.overlay/termlens-card', 'zh') === null,
      settings: JSON.parse(localStorage.getItem('termlens.dsh.settings') || 'null')
    };
  })()`);
  check(savedSettings.cardClosed === true && savedSettings.settings && savedSettings.settings.apiKey === 'sk-harness', 'settings Save persists the key and closes the card', `save result: ${JSON.stringify(savedSettings)}`);

  await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('conversation.input.left/termlens-toggle', 'zh');
    h.findButton(tree, 'data-termlens-settings', '').props.onClick();
    return true;
  })()`);
  const clearedKey = await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.expand(h.render('shell.overlay/termlens-card', 'zh'));
    const button = h.findButton(tree, 'data-termlens-clear-key', '');
    if (!button) return { error: 'clear key button missing' };
    button.props.onClick();
    const settings = JSON.parse(localStorage.getItem('termlens.dsh.settings') || 'null');
    return { apiKey: settings ? settings.apiKey : null };
  })()`);
  check(clearedKey.apiKey === '', 'settings card Clear key clears the stored key', `clearedKey: ${JSON.stringify(clearedKey)}`);
  await evaluate(pageConnection, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true`);
  await waitFor(async () => (await evaluate(pageConnection, `window.__TERMLENS_HARNESS.render('shell.overlay/termlens-card', 'zh')`)) === null, { label: 'settings card closed', timeout: 3000 });

  // 无 Key 时：不发网络请求，卡片提示配置。
  await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('conversation.input.left/termlens-toggle', 'zh');
    h.findButton(tree, 'data-termlens-explain', '').props.onClick();
    return true;
  })()`);
  const noKeyCard = await waitFor(async () => {
    const cardValue = await evaluate(pageConnection, readCard('zh'));
    return cardValue && cardValue.text.includes('尚未配置 DeepSeek API Key') ? cardValue : null;
  }, { label: 'no-key explanation card' });
  check(noKeyCard.text.includes('DeepSeek · 未配置 API Key'), 'no-key card shows the missing-key source');
  check(hostCalls.length === 1, 'no-key path does not call the host route', `hostCalls=${hostCalls.length}`);
  const noKeyCardTree = await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('shell.overlay/termlens-card', 'zh');
    return !!h.findButton(tree, 'data-termlens-card-settings', '');
  })()`);
  check(noKeyCardTree === true, 'no-key card offers the configure button');
  await evaluate(pageConnection, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true`);
  await waitFor(async () => (await evaluate(pageConnection, readCard('zh'))) === null, { label: 'no-key card closed', timeout: 3000 });

  // 清空选区 → 解释按钮禁用。
  await evaluate(pageConnection, `(() => {
    window.getSelection().removeAllRanges();
    document.dispatchEvent(new Event('selectionchange'));
    return true;
  })()`);
  await waitFor(async () => evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('conversation.input.left/termlens-toggle', 'zh');
    const button = h.findButton(tree, 'data-termlens-explain', '');
    return !!(button && button.props.disabled);
  })()`), { label: 'explain button disabled after clearing selection' });
  check(true, 'explain button disables when the selection is cleared');

  // 9. 高亮词的本地卡片 → AI 详情 → 重新获取（绕过缓存）。
  await evaluate(pageConnection, `(() => {
    localStorage.setItem('termlens.dsh.settings', JSON.stringify({ apiKey: 'sk-harness', model: 'deepseek-chat', autoUpdateGlossary: true }));
    const registry = CSS.highlights.get('termlens-dsh');
    const range = [...registry].find((item) => item.toString() === 'Python'
      && item.startContainer.parentElement.closest('[data-text-interaction-source]').id === 'reply-1');
    if (!range) return { error: 'Python range not found before AI detail test' };
    const rect = range.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const target = document.elementFromPoint(x, y) || document.body;
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 1, clientX: x, clientY: y }));
    return { ok: true };
  })()`);
  const localCardForAi = await waitFor(async () => {
    const value = await evaluate(pageConnection, readCard('zh'));
    return value && value.title === 'Python' && value.text.includes('本地词表 · 离线解释') ? value : null;
  }, { label: 'local card before AI detail' });
  const hostBeforeDetail = hostCalls.length;
  await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('shell.overlay/termlens-card', 'zh');
    const button = h.findButton(tree, 'data-termlens-card-detail', '');
    if (!button) throw new Error('AI detail button missing');
    button.props.onClick({ preventDefault: function () {}, stopPropagation: function () {} });
    return true;
  })()`);
  const detailCard = await waitFor(async () => {
    const value = await evaluate(pageConnection, readCard('zh'));
    return value && value.text.includes('模拟 AI 解释：Python') && value.text.includes('DeepSeek · AI 解释') ? value : null;
  }, { label: 'AI detail explanation card', timeout: 5000 });
  check(hostCalls.length === hostBeforeDetail + 1, 'AI detail button requests a contextual explanation from the host', `hostCalls=${hostCalls.length}`);
  const detailCall = hostCalls[hostCalls.length - 1];
  check(detailCall.text === 'Python' && typeof detailCall.context === 'string' && detailCall.context.includes('Python'),
    'AI detail request carries the term and surrounding context', `detailCall=${JSON.stringify(detailCall)}`);
  const refreshVisible = await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('shell.overlay/termlens-card', 'zh');
    return !!h.findButton(tree, 'data-termlens-card-refresh', '');
  })()`);
  check(refreshVisible === true, 'AI explanation card offers a refresh button');
  const hostBeforeRefresh = hostCalls.length;
  await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('shell.overlay/termlens-card', 'zh');
    const button = h.findButton(tree, 'data-termlens-card-refresh', '');
    if (!button) throw new Error('refresh button missing');
    button.props.onClick({ preventDefault: function () {}, stopPropagation: function () {} });
    return true;
  })()`);
  const refreshedCard = await waitFor(async () => {
    const value = await evaluate(pageConnection, readCard('zh'));
    return value && value.text.includes('模拟 AI 解释：Python') && value.text.includes('DeepSeek · AI 解释') && !value.text.includes('正在解释') ? value : null;
  }, { label: 'refreshed AI explanation card', timeout: 5000 });
  check(hostCalls.length === hostBeforeRefresh + 1, 'refresh bypasses the cache and asks the host for a fresh explanation', `hostCalls=${hostCalls.length}`);
  await evaluate(pageConnection, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true`);
  await waitFor(async () => (await evaluate(pageConnection, readCard('zh'))) === null, { label: 'AI detail card closed', timeout: 3000 });

  // 9b. 窗口缩小：浮卡保持打开，按可用空间收紧高度，正文内部滚动。
  await evaluate(pageConnection, `(() => {
    const registry = CSS.highlights.get('termlens-dsh');
    const range = [...registry].find((item) => item.toString() === 'Python'
      && item.startContainer.parentElement.closest('[data-text-interaction-source]').id === 'reply-1');
    if (!range) throw new Error('Python range not found before viewport test');
    const rect = range.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const target = document.elementFromPoint(x, y) || document.body;
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 1, clientX: x, clientY: y }));
    return true;
  })()`);
  await waitFor(async () => (await evaluate(pageConnection, readCard('zh'))) !== null, { label: 'card opened before viewport resize', timeout: 3000 });
  await pageConnection.send('Emulation.setDeviceMetricsOverride', { width: 820, height: 260, deviceScaleFactor: 1, mobile: false });
  await evaluate(pageConnection, `window.dispatchEvent(new Event('resize')); true`);
  const resized = await waitFor(async () => {
    const value = await evaluate(pageConnection, readCard('zh'));
    if (!value) return null;
    const maxHeight = parseFloat(String(value.style && value.style.maxHeight || '0'));
    return maxHeight > 0 && maxHeight <= 244 ? value : null;
  }, { label: 'card adapts to short viewport', timeout: 3000 });
  const resizedFloatScroll = await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    const tree = h.render('shell.overlay/termlens-card', 'zh');
    const scroll = h.findAll(tree, 'div').find((node) => node.props['data-termlens-card-scroll'] !== undefined);
    return scroll ? scroll.props.style : null;
  })()`);
  check(resized.style && resized.style.position === 'fixed' && resized.style.overflow === 'hidden',
    'resizing keeps the card open with a clamped height', `card style: ${JSON.stringify(resized.style)}`);
  check(resizedFloatScroll && resizedFloatScroll.overflowY === 'auto' && resizedFloatScroll.minHeight === 0,
    'compact card body scrolls when the viewport is short', `scroll style: ${JSON.stringify(resizedFloatScroll)}`);
  await pageConnection.send('Emulation.clearDeviceMetricsOverride');
  await evaluate(pageConnection, `window.dispatchEvent(new Event('resize')); true`);
  await waitFor(async () => {
    const value = await evaluate(pageConnection, readCard('zh'));
    return value && parseFloat(String(value.style && value.style.maxHeight || '0')) > 244;
  }, { label: 'card expands again after restoring viewport', timeout: 3000 });
  check(true, 'restoring a tall viewport gives the floating card more height');
  await evaluate(pageConnection, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true`);
  await waitFor(async () => (await evaluate(pageConnection, readCard('zh'))) === null, { label: 'resize test card closed', timeout: 3000 });

  // 10. dispose 清理全部高亮。
  await evaluate(pageConnection, `(() => {
    const h = window.__TERMLENS_HARNESS;
    for (const effect of h.effects) {
      if (typeof effect === 'function') effect();
    }
    return true;
  })()`);
  await waitFor(async () => {
    const count = await evaluate(pageConnection, `(() => { const registry = CSS.highlights && CSS.highlights.get('termlens-dsh'); return registry ? [...registry].length : 0; })()`);
    return count === 0;
  }, { label: 'highlights removed after dispose', timeout: 3000 });
  check(true, 'dispose removes all highlights and listeners');

  log('');
  log('DSH 客户端离线验收完成（真实 DSH 界面的外观与槽位渲染仍需人工在 DSH 中确认）。');
} catch (error) {
  fail(error.message);
} finally {
  try { pageConnection?.close(); } catch {}
  try { spawnSync('taskkill', ['/pid', String(edge.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  try { server.close(); } catch {}
  try { await delay(300); rmSync(profileDir, { recursive: true, force: true }); } catch {}
}
process.exit(exitCode);
