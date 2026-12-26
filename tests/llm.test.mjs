import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const LLM = require('../core/llm.js');

test('lookupCandidates trims surrounding whitespace and edge punctuation', () => {
  assert.deepEqual(LLM.lookupCandidates('  Python。'), ['Python。', 'Python']);
  assert.deepEqual(LLM.lookupCandidates('模型微调'), ['模型微调']);
  assert.deepEqual(LLM.lookupCandidates('“部署”'), ['“部署”', '部署']);
  assert.deepEqual(LLM.lookupCandidates('   '), []);
});

test('validateInput enforces text presence and length limits', () => {
  assert.deepEqual(LLM.validateInput({ text: '   ' }), { ok: false, code: 'NO_TEXT' });
  assert.deepEqual(LLM.validateInput({ text: 'x'.repeat(LLM.MAX_TEXT + 1) }), { ok: false, code: 'TEXT_TOO_LONG' });
  const valid = LLM.validateInput({ text: ' 选中文本 ', context: ' 上下文 '.repeat(400) });
  assert.equal(valid.ok, true);
  assert.equal(valid.text, '选中文本');
  assert.ok(valid.context.length <= LLM.MAX_CONTEXT);
});

test('request body targets DeepSeek chat completions with sanitized model and context', () => {
  const body = LLM.buildRequestBody({ model: 'not-a-model', text: ' Python ', context: ' 训练 ' });
  assert.equal(body.model, LLM.DEFAULT_MODEL);
  assert.equal(body.stream, false);
  assert.equal(body.messages.length, 2);
  assert.equal(body.messages[0].role, 'system');
  assert.match(body.messages[1].content, /Python/);
  assert.match(body.messages[1].content, /训练/);
});

test('requestExplanation POSTs JSON and returns the assistant content', async () => {
  const calls = [];
  const result = await LLM.requestExplanation({
    apiKey: 'sk-test',
    model: 'deepseek-reasoner',
    text: '梯度下降',
    context: '优化器会沿着负梯度方向迭代。',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ choices: [{ message: { content: '  一种迭代优化方法。  ' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.explanation, '一种迭代优化方法。');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.deepseek.com/chat/completions');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-test');
  const sent = JSON.parse(calls[0].init.body);
  assert.equal(sent.model, 'deepseek-reasoner');
});

test('requestExplanation does not call fetch without a key and maps failures', async () => {
  let called = 0;
  const noKey = await LLM.requestExplanation({
    text: '术语',
    fetchImpl: async () => { called += 1; return new Response('{}'); }
  });
  assert.deepEqual(noKey, { ok: false, code: 'NO_KEY' });
  assert.equal(called, 0);

  const unauthorized = await LLM.requestExplanation({
    apiKey: 'sk-bad',
    text: '术语',
    fetchImpl: async () => new Response('', { status: 401 })
  });
  assert.deepEqual(unauthorized, { ok: false, code: 'UNAUTHORIZED', status: 401 });

  const empty = await LLM.requestExplanation({
    apiKey: 'sk-test',
    text: '术语',
    fetchImpl: async () => new Response(JSON.stringify({ choices: [] }), { status: 200 })
  });
  assert.deepEqual(empty, { ok: false, code: 'BAD_RESPONSE', status: 200 });

  const network = await LLM.requestExplanation({
    apiKey: 'sk-test',
    text: '术语',
    fetchImpl: async () => { throw new Error('offline'); }
  });
  assert.deepEqual(network, { ok: false, code: 'NETWORK' });
});

test('cache keeps entries, expires TTL, and evicts the oldest beyond the limit', () => {
  const t0 = 1_000_000;
  const key = LLM.cacheKey('deepseek-chat', ' 梯度下降 ', ' 上下文 ');
  assert.equal(key, LLM.cacheKey('deepseek-chat', '梯度下降', '上下文'));
  let store = LLM.cachePut(null, key, '解释', t0);
  assert.equal(LLM.cacheGet(store, key, t0 + 10), '解释');
  assert.equal(LLM.cacheGet(store, key, t0 + LLM.CACHE_TTL_MS + 1), null);

  let aged = { entries: {} };
  for (let i = 0; i < LLM.CACHE_LIMIT + 5; i += 1) {
    aged = LLM.cachePut(aged, 'k' + i, '解释' + i, t0 + i);
  }
  assert.equal(LLM.cacheSize(aged), LLM.CACHE_LIMIT);
  assert.equal(aged.entries.k0, undefined);
  assert.ok(aged.entries['k' + (LLM.CACHE_LIMIT + 4)]);
});
