/* Host 端：为 DSH Web 客户端提供同源 DeepSeek 转发路由。
 * 浏览器端把用户 API Key 随请求发来，宿主只负责代为请求（避免浏览器跨域限制），不落盘。
 * 词表命中仍由客户端先走本地解释，不会进入本路由。
 */
const ROUTE_PATH = '/termlens/explain';
const MAX_BODY_BYTES = 64 * 1024;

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
}
