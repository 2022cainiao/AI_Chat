import assert from 'node:assert/strict';
import test from 'node:test';

import { makeExaQuery, parseExaResults, requestExaSearch } from '../src/lib/exa-search';

const exaKey = 'exa-test-secret';
const modelKey = 'model-test-secret';
const keys = [exaKey, modelKey];
const result = {
  title: '版本公告', url: 'https://example.org/patch', publishedDate: '2026-12-02T00:00:00Z',
  highlights: ['活动于 12 月 3 日开始。'],
};

test('uses only the current search text and removes saved keys before sending it', () => {
  assert.equal(makeExaQuery(`  最新公告 ${modelKey} ${exaKey}  `, keys), '最新公告 [已隐藏] [已隐藏]');
  assert.throws(() => makeExaQuery(exaKey, keys), /需要文字问题/);
  assert.throws(() => makeExaQuery('长'.repeat(2001), keys), /过长/);
});

test('sends one Lite request with excerpts and keeps the Exa Key in the auth header', async () => {
  const calls: string[] = [];
  const output = await requestExaSearch(async (url, init) => {
    calls.push(url);
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(new Headers(init.headers).get('x-api-key'), exaKey);
    assert.deepEqual(JSON.parse(String(init.body)), {
      query: '最新版本公告', type: 'lite', numResults: 5, contents: { highlights: true },
    });
    return Response.json({ results: [result] });
  }, { query: '最新版本公告', apiKey: exaKey, apiKeys: keys, signal: new AbortController().signal });
  assert.deepEqual(calls, ['https://api.exa.ai/search']);
  assert.deepEqual(output.citations, [{ url: result.url, title: '[1] 版本公告' }]);
  assert.match(output.evidence, /2026-12-02.*活动于 12 月 3 日开始/);
});

test('filters untrusted links and duplicate results and limits excerpts', () => {
  const parsed = parseExaResults({ results: [
    null, { ...result, url: 'javascript:alert(1)' },
    { ...result, url: 'https://name:password@example.org/' },
    { ...result, url: `https://example.org/?key=${exaKey}` },
    { ...result, title: modelKey, highlights: [`${exaKey} ${'字'.repeat(800)}`] },
    result,
    ...Array.from({ length: 8 }, (_, index) => ({ ...result, url: `https://example.org/${index}` })),
  ] }, keys);
  assert.equal(parsed.citations.length, 5);
  assert.equal(parsed.citations[0].title, '[1] [已隐藏]');
  assert.doesNotMatch(parsed.evidence, /exa-test-secret|model-test-secret|字{401}/);
  assert.throws(() => parseExaResults({ results: [{ ...result, highlights: [] }] }, keys), /没有找到可用/);
  assert.throws(() => parseExaResults({}, keys), /无法读取/);
});

test('reports an exhausted Exa balance without retrying or exposing the response error', async () => {
  let calls = 0;
  const controller = new AbortController();
  const options = { query: '今日消息', apiKey: exaKey, apiKeys: keys, signal: controller.signal };
  const fetchSearch = async () => {
    calls++;
    return Response.json({ error: exaKey }, { status: 402 });
  };
  await assert.rejects(requestExaSearch(fetchSearch, options), { message: 'Exa 账户额度不足，请查看 Exa 账单或改用普通回复。' });
  assert.equal(calls, 1);
  controller.abort();
  await assert.rejects(requestExaSearch(fetchSearch, options), { name: 'AbortError' });
  assert.equal(calls, 1);
});
