/* Host 端：为 DSH Web 客户端提供同源 DeepSeek 转发与词表更新路由。
 * 浏览器端把用户 API Key 随请求发来，宿主只负责代为请求（避免浏览器跨域限制），不落盘。
 * 词表命中仍由客户端先走本地解释，不会进入解释路由；词表更新默认每天最多检查一次（客户端可关闭）。
 */
const ROUTE_PATH = '/termlens/explain';
const GLOSSARY_ROUTE_PATH = '/termlens/glossary';
const MAX_BODY_BYTES = 64 * 1024;
const GLOSSARY_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const GLOSSARY_TIMEOUT_MS = 15000;

let glossaryCacheLoaded = false;
let glossaryCacheFeed = null;
let glossaryCheckedAt = 0;
let glossaryUpdateInFlight = null;

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error('body too large');
      error.code = 'BODY_TOO_LARGE';
      throw error;
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function handleExplain(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' });
    return;
  }
  let payload;
  try {
    const raw = await readBody(req);
    payload = raw ? JSON.parse(raw) : {};
  } catch (error) {
    sendJson(res, 400, { ok: false, code: error && error.code === 'BODY_TOO_LARGE' ? 'BODY_TOO_LARGE' : 'BAD_REQUEST' });
    return;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    sendJson(res, 400, { ok: false, code: 'BAD_REQUEST' });
    return;
  }
  const apiKey = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
  if (!apiKey) {
    sendJson(res, 200, { ok: false, code: 'NO_KEY' });
    return;
  }
  if (apiKey.length > TermLensLLM.MAX_API_KEY) {
    sendJson(res, 200, { ok: false, code: 'BAD_REQUEST' });
    return;
  }
  const result = await TermLensLLM.requestExplanation({
    apiKey,
    model: typeof payload.model === 'string' ? payload.model : TermLensLLM.DEFAULT_MODEL,
    text: typeof payload.text === 'string' ? payload.text : '',
    context: typeof payload.context === 'string' ? payload.context : ''
  });
  sendJson(res, 200, result);
}

async function glossaryCacheFile() {
  const [os, path] = await Promise.all([import('node:os'), import('node:path')]);
  return path.join(os.tmpdir(), 'dsh-termlens-glossary.json');
}

async function loadGlossaryCache() {
  if (glossaryCacheLoaded) return { feed: glossaryCacheFeed, checkedAt: glossaryCheckedAt };
  glossaryCacheLoaded = true;
  try {
    const [fs, file] = await Promise.all([import('node:fs/promises'), glossaryCacheFile()]);
    const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
    if (parsed && parsed.feed) {
      const checked = TermLensEngine.validateGlossaryFeed(parsed.feed);
      if (checked.ok) glossaryCacheFeed = checked.feed;
    }
    if (parsed && typeof parsed.checkedAt === 'number') glossaryCheckedAt = parsed.checkedAt;
  } catch (error) {
    // 没有缓存时直接使用随插件内置的词表。
  }
  return { feed: glossaryCacheFeed, checkedAt: glossaryCheckedAt };
}

async function saveGlossaryCache(feed, checkedAt) {
  try {
    const [fs, file] = await Promise.all([import('node:fs/promises'), glossaryCacheFile()]);
    await fs.writeFile(file, JSON.stringify({ feed, checkedAt }), 'utf8');
  } catch (error) {
    // 写入缓存失败不影响本次内存中的词表使用。
  }
}

function currentGlossary() {
  const feed = glossaryCacheFeed || TermLensFeed;
  return {
    ok: true,
    feed: feed,
    source: glossaryCacheFeed ? 'cache' : 'bundled',
    checkedAt: glossaryCheckedAt,
    bundled: {
      version: TermLensFeed && typeof TermLensFeed.version === 'string' ? TermLensFeed.version : '',
      updatedAt: TermLensFeed && typeof TermLensFeed.updatedAt === 'string' ? TermLensFeed.updatedAt : ''
    }
  };
}

async function fetchGlossaryFromNetwork() {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), GLOSSARY_TIMEOUT_MS) : 0;
  try {
    const response = await fetch(TermLensEngine.GLOSSARY_FEED_URL, {
      cache: 'no-store',
      signal: controller ? controller.signal : undefined
    });
    if (!response.ok) return { ok: false, code: 'GLOSSARY_UPSTREAM', status: response.status };
    let data;
    try {
      data = await response.json();
    } catch (error) {
      return { ok: false, code: 'GLOSSARY_BAD_SCHEMA' };
    }
    const checked = TermLensEngine.validateGlossaryFeed(data);
    if (!checked.ok) return { ok: false, code: 'GLOSSARY_BAD_SCHEMA' };
    return { ok: true, feed: checked.feed };
  } catch (error) {
    const aborted = error && (error.name === 'AbortError' || error.name === 'TimeoutError');
    return { ok: false, code: aborted ? 'GLOSSARY_TIMEOUT' : 'GLOSSARY_NETWORK' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function maybeUpdateGlossary(force, autoUpdate) {
  if (!force && autoUpdate === false) {
    await loadGlossaryCache();
    return { ok: true, skipped: true, code: 'AUTO_DISABLED', feed: glossaryCacheFeed || TermLensFeed, checkedAt: glossaryCheckedAt };
  }
  await loadGlossaryCache();
  const now = Date.now();
  if (!force && glossaryCheckedAt && now - glossaryCheckedAt < GLOSSARY_CHECK_INTERVAL_MS) {
    return { ok: true, skipped: true, feed: glossaryCacheFeed || TermLensFeed, checkedAt: glossaryCheckedAt };
  }
  if (glossaryUpdateInFlight) return glossaryUpdateInFlight;
  glossaryUpdateInFlight = (async function () {
    const result = await fetchGlossaryFromNetwork();
    if (result.ok) {
      glossaryCacheFeed = result.feed;
      glossaryCheckedAt = now;
      await saveGlossaryCache(glossaryCacheFeed, glossaryCheckedAt);
      return { ok: true, updated: true, feed: result.feed, checkedAt: glossaryCheckedAt };
    }
    // Do not advance checkedAt on a failed fetch: the release CDN or a transient
    // network error should be retried on the next automatic check instead of
    // being suppressed for 24 hours.
    return Object.assign({ feed: glossaryCacheFeed || TermLensFeed, checkedAt: glossaryCheckedAt }, result);
  })();
  try {
    return await glossaryUpdateInFlight;
  } finally {
    glossaryUpdateInFlight = null;
  }
}

async function handleGlossary(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' });
    return;
  }
  let payload;
  try {
    const raw = await readBody(req);
    payload = raw ? JSON.parse(raw) : {};
  } catch (error) {
    sendJson(res, 400, { ok: false, code: error && error.code === 'BODY_TOO_LARGE' ? 'BODY_TOO_LARGE' : 'BAD_REQUEST' });
    return;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    sendJson(res, 400, { ok: false, code: 'BAD_REQUEST' });
    return;
  }
  if (payload.action === 'check') {
    const result = await maybeUpdateGlossary(payload.force === true, payload.autoUpdate !== false);
    sendJson(res, 200, result);
    return;
  }
  await loadGlossaryCache();
  sendJson(res, 200, currentGlossary());
}

export function apply(ctx) {
  const webServer = ctx.get('webServer');
  if (!webServer) return;
  ctx.effect(function () {
    return webServer.register({
      kind: 'exact',
      path: ROUTE_PATH,
      handler: handleExplain
    });
  }, 'dsh-termlens: explain route');
  ctx.effect(function () {
    return webServer.register({
      kind: 'exact',
      path: GLOSSARY_ROUTE_PATH,
      handler: handleGlossary
    });
  }, 'dsh-termlens: glossary route');
}
