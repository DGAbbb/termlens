import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const engine = require('../core/engine.js');
const feed = JSON.parse(readFileSync(fileURLToPath(new URL('../core/glossary.json', import.meta.url)), 'utf8'));
const glossary = Array.isArray(feed) ? feed : feed.entries;
const lens = engine.createTermLens(glossary);

const SENTENCE = 'Python、PyTorch、数据处理、模型微调与部署、Git/Linux/Docker，这些是大厂 AI 岗位的通用底座。';
const FAQ_TERMS = ['Python', 'PyTorch', '数据处理', '模型微调', '部署', 'Git', 'Linux', 'Docker'];

test('glossary shape: unique entries, required terms, usable one-liners', () => {
  assert.equal(feed.schemaVersion, 1);
  assert.ok(typeof feed.version === 'string' && feed.version.length > 0, 'feed version must be present');
  assert.ok(!Number.isNaN(Date.parse(feed.updatedAt)), 'feed updatedAt must be a date');
  assert.ok(glossary.length >= 350, `expected >=350 entries, got ${glossary.length}`);
  assert.ok(new Set(glossary.map((entry) => entry.category)).size >= 10, 'glossary must span at least 10 domains');
  assert.ok(glossary.filter((entry) => entry.detail).length >= 150, 'many entries must carry deeper detail');
  assert.ok(glossary.filter((entry) => entry.example).length >= 60, 'many entries must carry examples');
  assert.ok(glossary.filter((entry) => entry.volatile).length >= 40, 'fast-moving entries must be marked volatile');
  const stats = lens.stats();
  assert.equal(stats.entries, glossary.length);
  assert.ok(stats.surfaces >= stats.entries);

  for (const term of FAQ_TERMS) {
    const entry = glossary.find((item) => item.term === term);
    assert.ok(entry, `missing required term: ${term}`);
    assert.ok(typeof entry.definition === 'string' && entry.definition.length >= 6, `short definition for ${term}`);
    assert.ok(entry.definition.length <= 140, `definition too long for ${term}`);
    assert.ok(entry.category, `missing category for ${term}`);
  }

  for (const entry of glossary) {
    assert.ok(entry.id && entry.term && entry.definition, 'entry fields must be present');
    assert.ok(entry.definition.length <= 140, `definition too long: ${entry.id}`);
  }
});

test('example sentence highlights Python, PyTorch, 数据处理, 模型微调, 部署, Git/Linux/Docker', () => {
  const hits = lens.scan(SENTENCE);
  const terms = hits.map((hit) => hit.term);
  for (const expected of FAQ_TERMS) {
    assert.ok(terms.includes(expected), `expected highlight for ${expected}, got ${terms.join(', ')}`);
  }
  assert.ok(terms.includes('模型微调'));
  assert.ok(terms.includes('部署'));
  const fineTune = hits.find((hit) => hit.term === '模型微调');
  const deploy = hits.find((hit) => hit.term === '部署');
  assert.ok(fineTune.end <= deploy.start, '模型微调 and 部署 must be separate, non-overlapping matches');

  let previousEnd = -1;
  for (const hit of hits) {
    const source = SENTENCE.slice(hit.start, hit.end);
    assert.equal(source, hit.term, 'offsets must slice to the matched term');
    assert.ok(hit.start >= previousEnd, 'matches must not overlap');
    previousEnd = hit.end;
    assert.ok(hit.start >= 0 && hit.end <= SENTENCE.length);
    const entry = lens.getEntry(hit.entryId);
    assert.ok(entry, `entry ${hit.entryId} must resolve`);
  }
});

test('matches are case-insensitive and respect ASCII word boundaries', () => {
  const custom = engine.createTermLens([
    { id: 'go', term: 'Go', definition: 'Go 语言' },
    { id: 'golang', term: 'Golang', definition: 'Go 的别称' },
    { id: 'python', term: 'Python', definition: 'Python 语言' }
  ]);
  const terms = custom.scan('Go Golang ago PYTHON python3 myPython').map((hit) => hit.term);
  assert.deepEqual(terms, ['Go', 'Golang', 'PYTHON']);
});

test('longest surface wins at the same start position', () => {
  const custom = engine.createTermLens([
    { id: 'ml', term: '机器学习', definition: '机器学习' },
    { id: 'study', term: '学习', definition: '学习' },
    { id: 'git', term: 'Git', definition: 'Git' },
    { id: 'github', term: 'GitHub', definition: 'GitHub' }
  ]);
  const terms = custom.scan('机器学习让学习变容易；GitHub 与 Git').map((hit) => hit.term);
  assert.deepEqual(terms, ['机器学习', '学习', 'GitHub', 'Git']);
});

test('Chinese terms match without word boundaries and aliases resolve to the same entry', () => {
  const custom = engine.createTermLens([
    { id: 'data-processing', term: '数据处理', aliases: ['数据预处理'], definition: '数据处理释义' }
  ]);
  const hits = custom.scan('数据处理流程与数据预处理阶段');
  assert.deepEqual(hits.map((hit) => hit.term), ['数据处理', '数据预处理']);
  assert.ok(hits.every((hit) => hit.entryId === 'data-processing'));
});

test('lookup resolves terms and aliases ignoring ASCII case', () => {
  assert.equal(lens.lookup('Python').id, 'python');
  assert.equal(lens.lookup('python').id, 'python');
  assert.equal(lens.lookup('  PYTHON  ').id, 'python');
  assert.equal(lens.lookup('数据预处理').id, 'data-preprocessing');
  assert.equal(lens.lookup('一个不存在的术语'), null);
  assert.equal(lens.lookup(''), null);
});

test('explain returns local glossary entries and never fabricates unknown terms', () => {
  const pythonHit = lens.scan('Python 3').find((hit) => hit.term === 'Python');
  const explained = lens.explain(pythonHit.entryId, 'Python');
  assert.equal(explained.title, 'Python');
  assert.equal(explained.source, 'glossary');
  assert.ok(explained.oneLiner.length >= 6);
  assert.ok(explained.category);
  assert.ok(typeof explained.detail === 'string' && explained.detail.length > 10, 'explain must expose richer detail');
  const moe = lens.lookup('MoE');
  assert.ok(moe, 'new AI alias MoE must resolve');
  const moeExplained = lens.explain(moe.id, 'MoE');
  assert.ok(moeExplained.detail.length > 10);
  assert.equal(moeExplained.volatile, true);

  const unknown = lens.explain('does-not-exist', 'TermLensUnseen');
  assert.equal(unknown.source, 'none');
  assert.equal(unknown.title, 'TermLensUnseen');
  assert.match(unknown.oneLiner, /未收录/);
});

test('glossary feed validation accepts the bundled feed and rejects malformed feeds', () => {
  const checked = engine.validateGlossaryFeed(feed);
  assert.equal(checked.ok, true);
  assert.ok(checked.feed && Array.isArray(checked.feed.entries));
  assert.equal(engine.validateGlossaryFeed({ ...feed, schemaVersion: 2 }).ok, false);
  assert.equal(engine.validateGlossaryFeed({ ...feed, entries: [] }).ok, false);
  assert.equal(engine.validateGlossaryFeed({ schemaVersion: 1, version: 'x', updatedAt: 'not-a-date', entries: glossary }).ok, false);
});

test('the engine is offline: no network APIs are referenced', () => {
  const source = readFileSync(fileURLToPath(new URL('../core/engine.js', import.meta.url)), 'utf8');
  assert.doesNotMatch(source, /\b(fetch|XMLHttpRequest|WebSocket|sendBeacon)\b/);
});
