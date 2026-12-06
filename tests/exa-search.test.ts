import assert from 'node:assert/strict';
import test from 'node:test';
import { countTokens } from 'gpt-tokenizer';

import { buildExaEvidence, exaEvidenceBudget, makeExaQuery, readExaCandidates, requestExaSearch } from '../src/lib/exa-search';
import { prepareContext, usableInputBudget } from '../src/lib/context';
import type { ChatMessage } from '../src/types';

const exaKey = 'exa-test-secret';
const modelKey = 'model-test-secret';
const keys = [exaKey, modelKey];
const result = {
  title: '版本公告', url: 'https://example.org/patch', publishedDate: '2026-12-02T00:00:00Z',
  highlights: ['活动于 12 月 3 日开始。'],
};

function parseExaResults(payload: unknown, question: string, apiKeys: readonly string[], tokenBudget?: number) {
  return buildExaEvidence(readExaCandidates(payload, apiKeys), question, tokenBudget);
}

test('uses only the current search text and removes saved keys before sending it', () => {
  assert.equal(makeExaQuery(`  版本公告 ${modelKey} ${exaKey}  `, keys).query, '版本公告 [已隐藏] [已隐藏]');
  assert.throws(() => makeExaQuery(exaKey, keys), /需要文字问题/);
  assert.throws(() => makeExaQuery('长'.repeat(2001), keys), /过长/);
});

test('adds source and date hints without changing explicit question constraints', () => {
  const now = new Date(2026, 11, 3, 8);
  const question = '今天是否宣布加税？限定 2025 年已实施的政策';
  const plan = makeExaQuery(question, keys, 'news', now);
  assert.equal(plan.question, question);
  const { query } = plan;
  assert.ok(query.startsWith(`${question}\n`));
  assert.match(query, /官方公告.*提问日期：2026-12-03/s);
  assert.match(makeExaQuery('最新公告', keys, undefined, now).query, /2026-12-03/);
  assert.doesNotMatch(makeExaQuery('TypeScript 6.0 的 API', keys, 'code', now).query, /2026-12-03/);
  const longQuestion = '字'.repeat(2000);
  assert.equal(makeExaQuery(longQuestion, keys, 'news', now).query, longQuestion);
});

test('sends one Lite request with excerpts and keeps the Exa Key in the auth header', async () => {
  const calls: string[] = [];
  const candidates = await requestExaSearch(async (url, init) => {
    calls.push(url);
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(new Headers(init.headers).get('x-api-key'), exaKey);
    assert.deepEqual(JSON.parse(String(init.body)), {
      query: '最新版本公告', type: 'lite', numResults: 10, contents: { highlights: { maxCharacters: 1200 } },
    });
    return Response.json({ results: [result] });
  }, { query: '最新版本公告', apiKey: exaKey, apiKeys: keys, signal: new AbortController().signal });
  const output = buildExaEvidence(candidates, '最新版本公告');
  assert.deepEqual(calls, ['https://api.exa.ai/search']);
  assert.deepEqual(output.citations, [{ url: result.url, title: '[1] 版本公告' }]);
  assert.match(output.evidence, /^\n\n---\n以下为 AI Chat 自动检索的网页摘录/);
  assert.match(output.evidence, /2026-12-02.*活动于 12 月 3 日开始/);
});

test('filters untrusted links and duplicate results and limits excerpts', () => {
  const parsed = parseExaResults({ results: [
    null, { ...result, url: 'javascript:alert(1)' },
    { ...result, url: 'https://name:password@example.org/' },
    { ...result, url: `https://example.org/?key=${exaKey}` },
    { ...result, title: modelKey, highlights: [`${exaKey} ${'字'.repeat(800)}`] },
    result,
    ...Array.from({ length: 6 }, (_, index) => ({ ...result, url: `https://example.org/${index}`, highlights: [`补充资料 ${index}`] })),
  ] }, '最新公告', keys);
  assert.equal(parsed.citations.length, 5);
  assert.equal(parsed.citations[0].title, '[1] [已隐藏]');
  assert.doesNotMatch(parsed.evidence, /exa-test-secret|model-test-secret|字{1201}/);
  assert.throws(() => parseExaResults({ results: [{ ...result, highlights: [] }] }, '最新公告', keys), /没有找到可用/);
  assert.throws(() => parseExaResults({}, '最新公告', keys), /无法读取/);
});

test('deduplicates syndicated passages and makes room for independent sources from the ten candidates', () => {
  const others = Array.from({ length: 6 }, (_, index) => ({
    ...result, url: `https://example.org/${index}`, highlights: [`相关技术补充 ${index}`],
  }));
  const independent = { ...result, url: 'https://authority.example/notice', highlights: ['官方发布的实际生效时间。'] };
  const repeat = { ...result, url: 'https://repost.example/story' };
  const parsed = parseExaResults({ results: [result, repeat, ...others, independent] }, '最新公告', keys);
  assert.deepEqual(parsed.citations.slice(0, 3).map(({ url }) => url), [result.url, independent.url, others[0].url]);
  assert.equal(parsed.citations.length, 5);
  assert.doesNotMatch(parsed.evidence, /repost\.example/);
});

test('keeps destination matches ahead of generic travel results and rejects an unrelated batch', () => {
  const unrelated = { ...result, url: 'https://city.example/peking', title: '北京南站地铁换乘', highlights: ['北京南站的地铁换乘路线。'] };
  const target = { ...result, url: 'https://city.example/shanghai', title: '上海虹桥站地铁换乘', highlights: ['上海虹桥站有多条地铁换乘路线。'] };
  const question = '上海虹桥站怎么换乘地铁？';
  assert.deepEqual(parseExaResults({ results: [unrelated, target] }, question, keys).citations.map(({ url }) => url), [target.url]);
  assert.throws(() => parseExaResults({ results: [unrelated] }, question, keys), /足够相关/);
  assert.throws(() => parseExaResults({ results: [unrelated] }, '杭州西湖雷峰塔本周开放吗？', keys), /足够相关/);
});

test('prefers the named tool and exact requested version over a higher-ranked older tutorial', () => {
  const sources = [
    { ...result, url: 'https://guide.example/old', title: 'TypeScript 5.9 的 decorators', highlights: ['TypeScript 5.9 decorators 教程。'] },
    { ...result, url: 'https://docs.example/current', title: 'TypeScript 6.0 decorators', highlights: ['TypeScript 6.0 decorators 使用说明。'] },
  ];
  const parsed = parseExaResults({ results: sources }, '`TypeScript` 6.0 的 decorators 怎么用？', keys);
  assert.deepEqual(parsed.citations.map(({ url }) => url), [sources[1].url]);
  const comparison = parseExaResults({ results: sources }, '`TypeScript` v5.9 和 v6.0 的 decorators 有什么变化？', keys);
  assert.equal(comparison.citations.length, 2);
});

test('keeps distinct reports for decimal rates in a news query', () => {
  const sources = [
    { ...result, url: 'https://news.example/proposal', title: '关税拟加征 7.5%', highlights: ['加征关税幅度为 7.5 个百分点。'] },
    { ...result, url: 'https://news.example/total', title: '关税最高 40.5%', highlights: ['关税合计最高 40.5%。'] },
  ];
  assert.equal(parseExaResults({ results: sources }, '关税 7.5% 是什么意思？', keys).citations.length, 2);
});

test('filters explicit console and mobile platform conflicts without rejecting a generic platform title', () => {
  const entries = [
    ['https://guide.example/ps4', '某游戏 PS4 攻略'],
    ['https://guide.example/ps5', '某游戏 PS5 攻略'],
    ['https://guide.example/ps', '某游戏 PlayStation 攻略'],
    ['https://guide.example/ios', '某游戏 iOS 攻略'],
    ['https://guide.example/android', '某游戏 Android 攻略'],
  ].map(([url, title]) => ({ ...result, url, title, highlights: [title] }));
  const consoleSources = readExaCandidates({ results: entries }, keys, '查某游戏 PS5 攻略');
  assert.deepEqual(consoleSources.map(({ url }) => url), [entries[1].url, entries[2].url]);
  const mobileSources = readExaCandidates({ results: entries }, keys, '查某游戏 iOS 攻略');
  assert.deepEqual(mobileSources.map(({ url }) => url), [entries[2].url, entries[3].url]);
});

test('extracts the requested city independently of leading search instructions', () => {
  const entries = ['甲市', '乙市'].map((city, index) => ({
    ...result, url: `https://example.org/notice/${index}`, title: `${city}交通规定`, highlights: [`${city}新版交通规定生效日期。`],
  }));
  for (const prefix of ['', '请联网查', '帮我上网查询一下：', '联网 帮我 搜索 ']) {
    const sources = readExaCandidates({ results: entries }, keys, `${prefix}甲市新版交通规定什么时候生效`);
    assert.deepEqual(sources.map(({ url }) => url), [entries[0].url]);
  }
});

test('keeps different decimal figures available for comparison outside a versioned search', () => {
  const entries = [
    { ...result, title: '汇率 7.25', url: 'https://example.org/rate', highlights: ['汇率 7.25'] },
    { ...result, title: '汇率 7.35', url: 'https://example.org/other-rate', highlights: ['汇率 7.35'] },
  ];
  assert.equal(readExaCandidates({ results: entries }, keys, '汇率达到 7.25 是真的吗？').length, 2);
});

test('compares version segments when the question and source use different precision', () => {
  const entries = ['18.3', '19', '19.1', '19.2'].map((version) => ({
    ...result,
    url: `https://docs.example/react/${version}`,
    title: `React ${version} 的 use API`,
    highlights: [`React ${version} API 使用说明。`],
  }));
  const candidates = (scope: string) => readExaCandidates({ results: entries }, keys, scope).map(({ url }) => url);
  assert.deepEqual(candidates('React 19 的 use API 怎么用？'), [entries[1].url, entries[2].url, entries[3].url]);
  assert.deepEqual(candidates('React 19.1 的 use API 怎么用？'), [entries[1].url, entries[2].url]);
});

test('fits longer excerpts into the evidence budget and avoids spending quota without room for evidence', () => {
  const long = { ...result, highlights: ['简要介绍。'.repeat(82) + '重要例外是旧版仍可使用。'] };
  const parsed = parseExaResults({ results: [long] }, '最新公告', keys, 900);
  assert.match(parsed.evidence, /重要例外是旧版仍可使用/);
  const small = parseExaResults({ results: [long] }, '最新公告', keys, 192);
  assert.ok(countTokens(small.evidence) <= 192);
  assert.throws(() => exaEvidenceBudget(2000, 1800), /空间不足/);
});

test('keeps evidence under the minimum budget even when a long title does not fit', () => {
  const title = Array.from({ length: 180 }, (_, index) => String.fromCharCode(0x3400 + index)).join('');
  const excerpt = '活动于 12 月 3 日开始。';
  const sources = readExaCandidates({ results: [{ ...result, title, highlights: [excerpt] }] }, keys);
  assert.ok(countTokens(JSON.stringify(sources[0])) > 192);
  const { citations, evidence } = buildExaEvidence(sources, '活动开始时间', 192, sources);
  assert.ok(countTokens(evidence) <= 192);
  assert.match(evidence, /活动于 12 月 3 日开始/);
  assert.ok(!evidence.includes(title));
  assert.deepEqual(citations, [{ url: result.url, title: `[1] ${title}` }]);
});

test('packs retrieved supporting quotes with surrounding text when a prefix would omit them', () => {
  const quote = '重要例外是旧版仍可使用。';
  const excerpt = `${'常规说明内容。'.repeat(100)}${quote}该例外仅适用于现有用户。`;
  const sources = readExaCandidates({ results: [{ ...result, highlights: [excerpt] }] }, keys);
  const output = buildExaEvidence(sources, '旧版使用条件', 192, sources, 0, new Map([[result.url, [quote]]]));
  assert.ok(countTokens(output.evidence) <= 192);
  assert.ok(output.packedExcerpts.get(result.url)?.includes(quote));
  assert.ok(output.packedExcerpts.get(result.url)?.includes('该例外仅适用于现有用户。'));
  assert.deepEqual(output.citations, [{ url: result.url, title: '[1] 版本公告' }]);
});

test('reserves Exa evidence space around both required images and their history turn', () => {
  const image = { id: 'image', uri: 'file:///test.jpg', width: 100, height: 100, mimeType: 'image/jpeg' as const };
  const messages: ChatMessage[] = [
    { id: 'old', role: 'user', status: 'complete', content: '第一个版本', image },
    { id: 'old-answer', role: 'assistant', status: 'complete', content: '这个版本的说明。'.repeat(25) },
    { id: 'new', role: 'user', status: 'complete', content: '对比这张图和上一张截图', image: { ...image, id: 'new-image' } },
  ];
  const settings = { inputBudgetTokens: 6000, autoMemory: false };
  const context = prepareContext(messages, settings);
  const evidenceBudget = exaEvidenceBudget(settings.inputBudgetTokens, context.minimumInputTokens);
  assert.equal(context.minimumInputTokens, context.summary.estimatedTokens);
  assert.equal(evidenceBudget, usableInputBudget(settings.inputBudgetTokens) - context.minimumInputTokens - 12);
  const evidence = parseExaResults({ results: [result] }, '最新公告', keys, evidenceBudget).evidence;
  assert.deepEqual(prepareContext(messages, settings, undefined, evidence).messages, messages);

  const narrowSettings = { ...settings, inputBudgetTokens: Math.ceil((context.minimumInputTokens + 64) / 0.85) };
  const narrow = prepareContext(messages, narrowSettings);
  assert.throws(() => exaEvidenceBudget(narrowSettings.inputBudgetTokens, narrow.minimumInputTokens), /空间不足/);
});

test('reports an exhausted Exa balance without retrying or exposing the response error', async () => {
  let calls = 0;
  const controller = new AbortController();
  const options = { question: '今日消息', query: '今日消息', apiKey: exaKey, apiKeys: keys, signal: controller.signal };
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
