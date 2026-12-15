import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessage } from '../src/types';
import { countTokens } from 'gpt-tokenizer';
import { usableInputBudget } from '../src/lib/context';
import { makeExaQuery } from '../src/lib/exa-search';
import { MAX_EXA_SEARCHES, researchWithExa } from '../src/lib/exa-research';
import type { ExaProgress } from '../src/lib/exa-research';
import { resolveReplySearch } from '../src/lib/search-intent';
import { verificationQuery } from '../src/lib/web-search';

const key = 'mock-exa-secret';
const question = '那什么时候生效？';
const old = '查甲市新版交通规定，限定 2026 年，' + key;
const target = { title: '甲市交通管理部门公告', url: 'https://example.org/notice', highlights: ['甲市交通规定于 12 月 15 日施行。'] };
const wrong = { title: '旧交通规定的生效日期', url: 'https://example.org/other', highlights: ['旧交通规定于 12 月 10 日施行。'] };

function turn(content: string, role: ChatMessage['role'] = 'user'): ChatMessage {
  return { id: content, role, content, status: 'complete' };
}

function mockResearch(answers: unknown[], batches: unknown[][], current = question) {
  const calls: string[] = [];
  const queries: string[] = [];
  const inputs: unknown[] = [];
  const instructions: string[] = [];
  const controller = new AbortController();
  const now = new Date(2026, 11, 3);
  const options: Parameters<typeof researchWithExa>[0] = {
    signal: controller.signal, apiKey: key, apiKeys: [key], now,
    plan: { ...makeExaQuery(current, [key], undefined, now), tokenBudget: 900 },
    messages: [turn(old), turn('已经查到乙市规定', 'assistant'), turn(current)],
    async decide(instruction, input) {
      calls.push('model');
      instructions.push(instruction);
      inputs.push(input);
      return JSON.stringify(answers.shift());
    },
    async reserve() { calls.push('reserve'); },
    async fetchSearch(_url, request) {
      calls.push('search');
      queries.push(JSON.parse(String(request.body)).query);
      return Response.json({ results: batches.shift() });
    },
  };
  return { calls, queries, inputs, instructions, options, controller };
}

test('uses recent user context, then selects relevant evidence and counts one search when evidence is sufficient', async () => {
  const run = mockResearch([{ query: '甲市 2026 年新版交通规定生效时间' }, { sources: [2], focus: '' }], [[wrong, target]]);
  const response = await researchWithExa(run.options);
  assert.deepEqual(run.calls, ['model', 'reserve', 'search', 'model']);
  assert.match(run.queries[0], /甲市.*2026.*生效/);
  assert.doesNotMatch(JSON.stringify(run.inputs[0]), /mock-exa-secret/);
  assert.doesNotMatch(JSON.stringify((run.inputs[0] as { recentUserQuestions: string[] }).recentUserQuestions), /已经查到乙市/);
  assert.match(run.instructions[0], /assistant 内容只帮助识别.*不得覆盖用户条件/);
  assert.doesNotMatch(run.queries[0], /mock-exa-secret/);
  assert.ok('citations' in response);
  assert.deepEqual(response.citations, [{ url: target.url, title: `[1] ${target.title}` }]);
});

test('verification of a short follow-up keeps the original scope in Exa planning and excludes unrelated history', async () => {
  const messages: ChatMessage[] = [
    turn('私人信息'), turn('NBA今日战绩'), turn('八场', 'assistant'), turn('开拓者呢？'),
    turn('有一场', 'assistant'), turn('改聊天气'), { ...turn('核实比赛日期'), verification: true, replyToId: '有一场' },
  ];
  const run = mockResearch([{ clarify: true }], [], verificationQuery(messages, [key]));
  run.options.messages = messages;
  await researchWithExa(run.options);
  const intent = run.inputs[0] as { question: string; recentUserQuestions: string[] };
  assert.match(intent.question, /NBA今日战绩/);
  assert.deepEqual(intent.recentUserQuestions, ['NBA今日战绩', '开拓者呢？']);
  assert.doesNotMatch(JSON.stringify(intent), /私人信息|天气/);
  assert.deepEqual(run.calls, ['model']);
});

test('resolves an implicit causal follow-up using the completed answer as an unverified event reference', async () => {
  const current = '为什么输了这么多？';
  const previous = '开拓者打灰熊最近的一场比赛是不是打输了？';
  const answer = `开拓者在 2026 年 12 月 2 日以 88:102 输给灰熊。来源 [1]。${key}`;
  const report = { ...target, title: '开拓者对灰熊比赛回顾', highlights: ['开拓者三分命中率低，灰熊获得更多二次进攻得分。'] };
  const run = mockResearch([
    { query: '2026 年 12 月 2 日 开拓者 灰熊 88:102 失利原因 核实比分', usesContext: true },
    { sources: [1] },
  ], [[report]], current);
  run.options.messages = [turn(previous), turn(answer, 'assistant'), turn(current)];
  const response = await researchWithExa({ ...run.options, optionalSearch: true });
  assert.ok('citations' in response);
  assert.match(run.queries[0], /开拓者.*灰熊.*88:102/);
  assert.match(run.queries[0], /为什么输了这么多/);
  const intent = run.inputs[0] as { recentUserQuestions: string[]; recentConversation: { user: string; assistant?: string }[] };
  assert.deepEqual(intent.recentUserQuestions, []);
  assert.deepEqual(intent.recentConversation, [{ user: previous, assistant: answer.replace(key, '[已隐藏]') }]);
  assert.doesNotMatch(JSON.stringify(run.inputs), /mock-exa-secret/);
  assert.deepEqual(run.calls, ['model', 'reserve', 'search', 'model']);
});

test('resolves a semantic follow-up across topics and preserves a nearby bare version correction', async () => {
  const docs = { ...target, title: 'React 19 迁移说明', highlights: ['React 19 迁移说明介绍 API 的变更原因。'] };
  for (const [current, version] of [
    ['为什么要改这么多？', 18], ['为什么要改这么多？', 19], ['Why did so much change?', 18], ['Why did so much change?', 19],
  ] as const) {
    const run = mockResearch([
      { query: `React ${version} API 迁移变更原因`, usesContext: true }, { sources: [1] },
    ], [[docs]], current);
    run.options.messages = [turn('React 18 的 API 迁移说明'), turn('更正，改用 19'),
      turn('React 19 的迁移需要修改调用方式。', 'assistant'), turn(current)];
    const response = await researchWithExa({ ...run.options, optionalSearch: true });
    if (version === 18) {
      assert.deepEqual(response, { skippedSearch: true, skipReason: 'unresolved-query' });
      assert.deepEqual(run.calls, ['model']);
    } else {
      assert.ok('citations' in response);
      assert.match(run.queries[0], /React 19/);
      assert.equal(run.queries.length, 1);
    }
  }
});

test('falls through to the full conversation when optional planning cannot resolve a contextual follow-up', async () => {
  const current = '为什么输了这么多？';
  const run = mockResearch([{ clarify: true }], [], current);
  run.options.messages = [turn('刚才那场比赛结果如何？'), turn('主队以 88:102 失利。', 'assistant'), turn(current)];
  assert.deepEqual(await researchWithExa({ ...run.options, optionalSearch: true }), { skippedSearch: true, skipReason: 'unresolved-query' });
  assert.deepEqual(run.calls, ['model']);
});

test('avoids a contextual search when a nearby bare correction cannot be linked to the rewritten topic', async () => {
  const current = '为什么要改这么多？';
  const run = mockResearch([{ query: 'Python 3.12 API 迁移变更原因', usesContext: true }], [], current);
  run.options.messages = [turn('React 18 的 API 迁移说明'), turn('更正，改用 19'), turn(current)];
  assert.deepEqual(await researchWithExa({ ...run.options, optionalSearch: true }), { skippedSearch: true, skipReason: 'unresolved-query' });
  assert.deepEqual(run.calls, ['model']);
});

test('clarifies a genuinely unspecified event without history and never reserves Exa usage', async () => {
  const current = '为什么输了这么多？';
  const run = mockResearch([{ clarify: true }], [], current);
  run.options.messages = [turn(current)];
  const response = await researchWithExa({ ...run.options, optionalSearch: true });
  assert.ok('clarification' in response);
  assert.deepEqual(run.calls, ['model']);
});

test('bounds planner history by the input budget and excludes incomplete assistant answers', async () => {
  const current = '为什么会这样？';
  const run = mockResearch([{ clarify: true }], [], current);
  run.options.messages = [turn('更早且无关的会话'), turn('旧回答', 'assistant'),
    ...Array.from({ length: 3 }, (_, index) => [turn(`${index} 查询对象 ${'甲'.repeat(400)}`),
      turn(`${'乙'.repeat(990)}${key}${'丙'.repeat(1000)}`, 'assistant')]).flat(),
    { ...turn('尚未完成的回答', 'assistant'), status: 'cancelled' }, turn(current)];
  const response = await researchWithExa({ ...run.options, optionalSearch: true, inputBudgetTokens: 2000 });
  assert.deepEqual(response, { skippedSearch: true, skipReason: 'unresolved-query' });
  assert.ok(countTokens(run.instructions[0]) + countTokens(JSON.stringify(run.inputs[0])) + 24 <= usableInputBudget(2000));
  assert.match(JSON.stringify(run.inputs[0]), /2 查询对象/);
  assert.doesNotMatch(JSON.stringify(run.inputs[0]), /更早且无关|尚未完成|mock-exa-secret/);
  assert.deepEqual(run.calls, ['model']);
});

test('sends a self-contained terminology question directly to Exa and still reviews the evidence', async () => {
  const current = 'TypeScript 是什么？';
  const docs = { ...target, title: 'What is TypeScript?', highlights: ['TypeScript is JavaScript with syntax for types.'] };
  const run = mockResearch([{ sources: [1] }], [[docs]], current);
  const response = await researchWithExa(run.options);
  assert.deepEqual(run.calls, ['reserve', 'search', 'model']);
  assert.equal(run.queries[0], current);
  assert.ok('citations' in response);
  assert.equal(response.citations[0].url, docs.url);
});

test('lets the planner skip optional Exa requests without reserving quota', async () => {
  const run = mockResearch([{ skipSearch: true }], [], '给我举个类比，解释这段代码的作用');
  assert.deepEqual(await researchWithExa({ ...run.options, optionalSearch: true }), { skippedSearch: true, skipReason: 'not-needed' });
  assert.deepEqual(run.calls, ['model']);
});

test('performs an explicitly requested Exa search even when the planner returns a skip', async () => {
  const current = '请联网查甲市新版交通规定什么时候生效';
  const run = mockResearch([{ skipSearch: true }, { sources: [1] }], [[target]], current);
  const intent = resolveReplySearch('openai', true, true, current);
  const result = await researchWithExa({ ...run.options, optionalSearch: intent === 'auto' });
  assert.equal(intent, 'required');
  assert.ok('citations' in result);
  assert.deepEqual(run.calls, ['model', 'reserve', 'search', 'model']);
  assert.match(run.queries[0], /甲市新版交通规定/);
});

test('reports an unavailable Exa plan separately from an intentional skip', async () => {
  const run = mockResearch([null], []);
  assert.deepEqual(await researchWithExa({ ...run.options, optionalSearch: true }), { skippedSearch: true, skipReason: 'planning-failed' });
  assert.deepEqual(run.calls, ['model']);
});

test('uses the original standalone real-time question if optional planning fails', async () => {
  const current = 'NBA今天有什么比赛？';
  const schedule = { ...target, title: 'NBA 今日赛程', highlights: ['NBA 12 月 3 日赛程：凯尔特人对阵老鹰。'] };
  const run = mockResearch([{ sources: [1] }], [[schedule]], current);
  const decide = run.options.decide;
  run.options.decide = (instructions, input, signal) => {
    if (run.calls.length) return decide(instructions, input, signal);
    run.calls.push('model');
    return Promise.reject(new Error('查询规划超时'));
  };
  run.options.messages = [turn(current)];
  const response = await researchWithExa({ ...run.options, optionalSearch: true });
  assert.ok('citations' in response);
  assert.equal(run.queries[0], `${current}\n提问日期：2026-12-03。`);
  assert.deepEqual(run.calls, ['model', 'reserve', 'search', 'model']);
});

test('honors a successful skip decision for a standalone real-time question', async () => {
  const current = 'NBA今天有什么比赛？';
  const run = mockResearch([{ skipSearch: true }], [], current);
  run.options.messages = [turn(current)];
  assert.deepEqual(await researchWithExa({ ...run.options, optionalSearch: true }), { skippedSearch: true, skipReason: 'not-needed' });
  assert.deepEqual(run.calls, ['model']);
});

test('an optional Exa request that needs sources reserves quota only when searching', async () => {
  const run = mockResearch([{ query: '甲市新版交通规定生效日期' }, { sources: [1] }], [[target]], '甲市新版交通规定什么时候开始执行？');
  const result = await researchWithExa({ ...run.options, optionalSearch: true });
  assert.ok('citations' in result);
  assert.deepEqual(run.calls, ['model', 'reserve', 'search', 'model']);
});

test('keeps planning for versioned, time-sensitive or ambiguous questions', async () => {
  for (const current of ['React 19 的 use API 怎么用？', 'TypeScript 最新版本是什么？', 'what is latest?', '`TypeScript 怎么用？']) {
    const run = mockResearch([{ query: current }, { sources: [1] }], [[target]], current);
    await researchWithExa(run.options);
    assert.deepEqual(run.calls, ['model', 'reserve', 'search', 'model']);
  }
});

test('counts each search before sending and avoids retrying the same uncovered check', async () => {
  const report = { ...target, url: 'https://example.org/report', title: '甲市交通规定发布', highlights: ['甲市发布了新版交通规定。'] };
  const run = mockResearch([{ query: '甲市 2026 新版交通规定' }, { sources: [2], focus: '实施公告 生效日期', nextSearches: [{ check: 'focus', query: '甲市 2026 新版交通规定 正式实施公告 生效日期' }] },
    { sources: [2, 1], focus: '另一个问题' }], [[wrong, report], [target, report]]);
  const response = await researchWithExa(run.options);
  assert.deepEqual(run.calls, ['model', 'reserve', 'search', 'model', 'reserve', 'search', 'model']);
  assert.equal(run.queries[1], '甲市 2026 新版交通规定 正式实施公告 生效日期');
  assert.ok('citations' in response);
  assert.deepEqual(response.citations, [{ url: target.url, title: `[1] ${target.title}` }, { url: report.url, title: `[2] ${report.title}` }]);
});

test('supplements missing coverage using the same workflow across different topics', async () => {
  for (const { question, checks, supplemental, primary, secondary } of [
    {
      question: '开拓者接下来的比赛有哪些？', checks: ['开拓者近期常规赛对阵', '开拓者同期 NBA 杯对阵与待定安排'],
      supplemental: '开拓者 NBA 杯 待定比赛 对阵安排',
      primary: '开拓者常规赛安排在周五。', secondary: '开拓者 NBA 杯比赛安排在周三。',
    },
    {
      question: '下周去当地博物馆，什么时候开馆？', checks: ['博物馆平日开放时间', '出行期间的节假日开放例外'],
      supplemental: '当地博物馆 下周节假日 特殊开放时间',
      primary: '平日开放时间为 9:00 至 17:00。', secondary: '节假日期间周一照常开放。',
    },
    {
      question: '这个工具更新后在哪些环境可以用？', checks: ['新版工具的官方桌面支持', '新版工具的移动端限制'],
      supplemental: '新版工具 移动端支持条件',
      primary: '桌面版支持本次更新。', secondary: '移动端功能仍处于测试阶段。',
    },
  ]) {
    const first = { ...target, highlights: [primary] };
    const second = { ...wrong, highlights: [secondary] };
    const mainEvidence = { id: 1, quote: primary };
    const run = mockResearch([
      { query: question, checks },
      { sources: [1], coverage: [mainEvidence, null], nextSearches: [{ check: 2, query: supplemental }] },
      { sources: [1], coverage: [mainEvidence, { id: 2, quote: secondary }], focus: '' },
    ], [[first], [second]], question);
    const response = await researchWithExa({ ...run.options, optionalSearch: true });
    assert.ok('citations' in response);
    assert.deepEqual(response.citations.map(({ url }) => url), [first.url, second.url]);
    assert.deepEqual(response.unverifiedChecks, []);
    assert.doesNotMatch(run.queries[0], /核对范围/);
    assert.equal(run.queries[1].split('\n')[0], supplemental);
    assert.deepEqual(run.calls, ['model', 'reserve', 'search', 'model', 'reserve', 'search', 'model']);
  }
});

test('accepts direct coverage and flags unsupported claims if the Exa budget prevents a second search', async () => {
  const current = '这个展览下周开放吗？';
  const check = '下周节假日是否开放';
  const quote = '展览在节假日照常开放。';
  const source = { ...target, highlights: [quote] };
  for (const covered of [true, false]) {
    const run = mockResearch([
      { query: current, checks: [check] },
      { sources: [1], coverage: [{ id: 1, quote: covered ? quote : '节假日整个星期闭馆。' }],
        nextSearches: [{ check: 1, query: '展览 下周节假日开放安排' }] },
    ], [[source]], current);
    let requests = 0;
    run.options.reserve = async () => {
      if (++requests > 1) throw new Error('本月已达到本机 Exa 搜索上限');
    };
    const response = await researchWithExa(run.options);
    assert.ok('citations' in response);
    assert.deepEqual(response.unverifiedChecks, covered ? [] : [check]);
    assert.equal(requests, covered ? 1 : 2);
    assert.equal(run.queries.length, 1);
  }
});

test('searches unresolved checks individually by priority, even when a lookup has no new results', async () => {
  const current = '新版工具支持哪些环境？';
  const checks = ['正式支持的桌面系统', '移动设备使用限制', '离线使用限制'];
  const run = mockResearch([
    { query: current, checks },
    { sources: [1], coverage: [null, null, null], focus: '其他潜在限制',
      nextSearches: checks.map((check, index) => ({ check: index + 1, query: `新版工具 ${check}` })) },
  ], [[target], [], [], []], current);
  const progress: ExaProgress[] = [];
  run.options.onProgress = (snapshot) => progress.push(snapshot);
  const result = await researchWithExa(run.options);
  assert.ok('citations' in result);
  assert.deepEqual(run.queries.slice(1), checks.map((check) => `新版工具 ${check}`));
  assert.equal(run.queries.length, MAX_EXA_SEARCHES);
  assert.deepEqual(result.unverifiedChecks, [...checks, '其他潜在限制']);
  assert.equal(progress[0].phase, 'planning');
  assert.deepEqual(progress.filter(({ phase }) => phase === 'searching').map(({ activities }) => activities.at(-1)?.label), run.queries);
  assert.deepEqual(progress.at(-1)?.activities.map(({ status }) => status), ['done', 'done', 'done', 'done']);
  assert.equal(run.calls.filter((call) => call === 'reserve').length, MAX_EXA_SEARCHES);
});

test('reviews evidence between lookups and skips a second check resolved by the same source', async () => {
  const current = '新版工具支持哪些环境？';
  const checks = ['正式支持的桌面系统', '移动设备使用限制', '离线使用限制'];
  const desktop = { ...target, title: '新版工具桌面版公告', highlights: ['桌面版支持 Windows 与 macOS。'] };
  const guide = { ...wrong, title: '新版工具移动端和离线指南', highlights: ['移动设备可以使用，离线模式将在后续版本开放。'] };
  const run = mockResearch([
    { query: current, checks },
    { sources: [1], coverage: [{ id: 1, quote: desktop.highlights[0] }, null, null],
      nextSearches: [{ check: 2, query: '新版工具 移动设备使用限制' }, { check: 3, query: '新版工具 离线使用限制' }] },
    { sources: [1, 2], coverage: [{ id: 1, quote: desktop.highlights[0] },
      { id: 2, quote: '移动设备可以使用' }, { id: 2, quote: '离线模式将在后续版本开放' }] },
  ], [[desktop], [guide]], current);
  const result = await researchWithExa(run.options);
  assert.ok('citations' in result);
  assert.deepEqual(result.unverifiedChecks, []);
  assert.deepEqual(run.queries.slice(1), ['新版工具 移动设备使用限制']);
  assert.deepEqual(result.citations.map(({ url }) => url), [desktop.url, guide.url]);
});

test('skips repeated queries and searches for the next distinct gap without reserving duplicate usage', async () => {
  const current = '新版工具支持哪些环境？';
  const checks = ['桌面版支持范围', '移动端支持条件', '离线模式限制'];
  const run = mockResearch([
    { query: current, checks },
    { sources: [1], coverage: [null, null, null], nextSearches: [
      { check: 1, query: '新版工具支持哪些环境?' },
      { check: 2, query: '新版工具 移动端支持条件' },
      { check: 3, query: '新版工具　移动端支持条件！' },
    ] },
  ], [[target], []], current);
  const result = await researchWithExa(run.options);
  assert.ok('citations' in result);
  assert.deepEqual(run.queries, [current, '新版工具 移动端支持条件']);
  assert.equal(run.calls.filter((call) => call === 'reserve').length, 2);
  assert.deepEqual(result.unverifiedChecks, checks);
});

test('skips a focused query that changes the requested version and searches a valid remaining gap', async () => {
  const current = '`React` 19 移动端支持和离线限制';
  const checks = ['移动端支持', '离线限制'];
  const run = mockResearch([
    { query: current, checks },
    { sources: [1], coverage: [null, null], nextSearches: [
      { check: 1, query: 'React 18 移动端 文档' },
      { check: 2, query: 'React 19 离线限制 原始文档' },
    ] },
  ], [[target], []], current);
  const result = await researchWithExa(run.options);
  assert.ok('citations' in result);
  assert.deepEqual(run.queries, [current, 'React 19 离线限制 原始文档']);
  assert.deepEqual(result.unverifiedChecks, checks);
});

test('allows a query about one numeric check to omit numbers from other checks', async () => {
  const current = '某游戏服装 +3 和 +5 分别有什么强化收益？';
  const query = '某游戏服装 +5 强化收益 技能说明';
  const run = mockResearch([
    { query: current, checks: ['服装 +3 强化收益', '服装 +5 强化收益'] },
    { sources: [1], coverage: [null, null], nextSearches: [{ check: 2, query }] },
  ], [[target], []], current);
  const result = await researchWithExa(run.options);
  assert.ok('citations' in result);
  assert.deepEqual(run.queries, [current, query]);
});

test('requires retrieved quote coverage before clearing a gap discovered during review', async () => {
  const current = '新版工具支持哪些环境？';
  const gap = '新版工具离线环境支持范围';
  const primary = { ...target, highlights: ['新版工具支持 Windows 和 macOS。'] };
  const secondary = { ...wrong, highlights: ['新版工具的离线使用尚未提供。'] };
  for (const covered of [true, false]) {
    const run = mockResearch([
      { query: current },
      { sources: [1], focus: gap, nextSearches: [{ check: 'focus', query: gap }] },
      { sources: [1, 2], coverage: covered ? [{ id: 2, quote: secondary.highlights[0] }] : [], focus: '' },
    ], [[primary], [secondary]], current);
    const result = await researchWithExa(run.options);
    assert.ok('citations' in result);
    assert.deepEqual((run.inputs[2] as { checks: string[] }).checks, [gap]);
    assert.deepEqual(result.unverifiedChecks, covered ? [] : [gap]);
  }
});

test('ignores a reviewer focus that conflicts with the requested platform', async () => {
  const current = '查某工具 PS5 版本支持范围，排除 PC 版';
  const source = { ...target, title: '某工具 PS5 支持范围', highlights: ['某工具支持 PS5。'] };
  const run = mockResearch([
    { query: current }, { sources: [1], focus: 'PC 版支持范围' },
  ], [[source]], current);
  const result = await researchWithExa(run.options);
  assert.ok('citations' in result);
  assert.equal(run.queries.length, 1);
  assert.deepEqual(result.unverifiedChecks, []);
});

test('reports a gap discovered during review beyond the original checks', async () => {
  const current = '新版工具适用哪些环境？';
  const check = '桌面系统支持范围';
  const gap = '离线环境是否也能使用';
  const quote = 'Windows 和 macOS 均支持。';
  const run = mockResearch([
    { query: current, checks: [check] },
    { sources: [1], coverage: [{ id: 1, quote }], focus: gap,
      nextSearches: [{ check: 'focus', query: '新版工具 离线环境使用条件' }] },
  ], [[{ ...target, highlights: [quote] }], []], current);
  const response = await researchWithExa({ ...run.options, optionalSearch: true });
  assert.ok('citations' in response);
  assert.equal(run.queries[1], '新版工具 离线环境使用条件');
  assert.deepEqual(response.unverifiedChecks, [gap]);
});

test('preserves the original query if the rewrite drops an explicit version', async () => {
  const current = '`TypeScript` 6.0 decorators 怎么用？';
  const run = mockResearch([{ query: 'TypeScript decorators' }, { sources: [1] }], [[target]], current);
  await researchWithExa(run.options);
  assert.equal(run.queries[0], current);
});

test('does not accept a rewrite that widens a version or changes a numeric rate', async () => {
  for (const [current, rewritten] of [
    ['查 TypeScript 6.0 的 decorators', 'TypeScript 16.0 decorators'],
    ['甲市的 7.5% 费率什么时候生效？', '甲市 17.5% 费率生效时间'],
    ['甲市的 7.5% 费率什么时候生效？', '甲市 7.5 费率生效时间'],
  ]) {
    const run = mockResearch([{ query: rewritten }, { sources: [1] }], [[target]], current);
    await researchWithExa(run.options);
    assert.equal(run.queries[0], current);
  }
});

test('keeps explicit platform, region and exclusions in the query and removes conflicting candidates before review', async () => {
  const current = '查《冒险岛》，限定甲市 PS5 版本 2.4 攻略，排除 PC 版';
  const guide = { ...target, title: '甲市 MapleStory PS5 补丁 2.4', highlights: ['甲市活动适用 PS5 补丁 2.4'] };
  const pc = { ...wrong, title: '甲市 MapleStory PC 版 2.4', highlights: ['仅适用 PC 版'] };
  const earlier = { ...wrong, url: 'https://example.org/earlier', title: '甲市 MapleStory PS5 补丁 2.3', highlights: ['旧补丁内容'] };
  const otherCity = { ...wrong, url: 'https://example.org/other-city', title: '乙市 MapleStory PS5 补丁 2.4', highlights: ['乙市限定活动'] };
  const run = mockResearch([
    { query: '《冒险岛》 MapleStory PS5 2.4 攻略', checks: ['PS5 版 2.4 活动', 'PC 版活动'] },
    { sources: [1], coverage: [{ id: 1, quote: guide.highlights[0] }] },
  ], [[pc, earlier, otherCity, guide]], current);
  const response = await researchWithExa(run.options);
  assert.ok('citations' in response);
  assert.deepEqual(response.citations.map(({ url }) => url), [guide.url]);
  assert.ok(run.queries[0].startsWith(current));
  assert.match(run.queries[0], /MapleStory/);
  assert.equal(run.queries.length, 1);
  assert.doesNotMatch(run.queries[0], /PC 版活动/);
  assert.doesNotMatch(JSON.stringify(run.inputs[1]), /PC 版 2\.4|补丁 2\.3|乙市/);
});

test('finds the named older topic and rejects a rewrite using the superseded version', async () => {
  const current = 'React 的 API 写法还能用吗？';
  for (const version of [18, 19]) {
    const run = mockResearch([{ query: `React ${version} API 写法` }, { sources: [1] }], [[target]], current);
    run.options.messages = [turn('React 18 的 API 写法'), turn('更正：改用 React 19'),
      turn('地铁首班车几点'), turn('这周天气'), turn('景点预约怎么查'), turn(current)];
    const response = await researchWithExa(run.options);
    assert.match(JSON.stringify(run.inputs[0]), /改用 React 19/);
    assert.doesNotMatch(JSON.stringify(run.inputs[0]), /景点预约/);
    if (version === 18) {
      assert.ok('clarification' in response);
      assert.equal(run.queries.length, 0);
    } else {
      assert.ok('citations' in response);
      assert.match(run.queries[0], /React 19/);
    }
  }
});

test('does not constrain React Native queries to a version corrected for React', async () => {
  const current = '那 React Native 的配置怎么写？';
  const docs = { ...target, title: 'React Native 版本 0.78 配置', highlights: ['React Native 版本 0.78 的配置步骤。'] };
  const run = mockResearch([{ query: 'React Native 版本 0.78 配置' }, { sources: [1] }], [[docs]], current);
  run.options.messages = [turn('React 18 的 API 写法'), turn('更正，改用 React 19'), turn(current)];
  const response = await researchWithExa({ ...run.options, optionalSearch: true });
  assert.ok('citations' in response);
  assert.deepEqual((run.inputs[0] as { recentUserQuestions: string[] }).recentUserQuestions, []);
  assert.match(run.queries[0], /React Native 版本 0\.78/);
  assert.doesNotMatch(run.queries[0], /React 19/);
});

test('rejects the superseded version after a nearby correction that omits the library name', async () => {
  const docs = { ...target, title: 'React 19 use API', highlights: ['React 19 supports use.'] };
  for (const current of ['那 React 的写法还能用吗？', 'React 的写法还能用吗？']) {
    for (const version of [18, 19]) {
      const run = mockResearch([{ query: `React ${version} API 写法` }, { sources: [1] }], [[docs]], current);
      run.options.messages = [turn('React 18 的 API 写法'), turn('更正，改用 19'),
        turn('Python 安装步骤'), turn('更正，改用 3.12'), turn('地铁首班车几点'), turn(current)];
      const response = await researchWithExa(run.options);
      assert.match(JSON.stringify(run.inputs[0]), /更正，改用 19/);
      assert.doesNotMatch(JSON.stringify(run.inputs[0]), /3\.12/);
      if (version === 18) {
        assert.ok('clarification' in response);
        assert.equal(run.queries.length, 0);
      } else {
        assert.ok('citations' in response);
        assert.match(run.queries[0], /React 19/);
      }
    }
  }
});

test('combines complementary passages from the same page without duplicating its citation', async () => {
  const initial = { ...target, highlights: ['甲市公布新版交通规定，实施日期见公告。'] };
  const extra = { ...target, url: `${target.url}?utm_source=search#dates` };
  const run = mockResearch([{ query: '甲市新版交通规定' }, { sources: [1], focus: '施行日期', nextSearches: [{ check: 'focus', query: '甲市新版交通规定 施行日期' }] }, { sources: [1] }], [[initial], [extra]]);
  const response = await researchWithExa(run.options);
  assert.ok('citations' in response);
  assert.deepEqual(response.citations.map(({ url }) => url), [target.url]);
  assert.match(response.evidence, /12 月 15 日施行/);
  assert.match(response.evidence, /实施日期见公告/);
});

test('asks for an unknown subject without using Exa', async () => {
  const run = mockResearch([], []);
  run.options.messages = [turn(question)];
  const response = await researchWithExa(run.options);
  assert.ok('clarification' in response);
  assert.match(response.clarification, /想查的是哪一个/);
  assert.deepEqual(run.calls, []);
});

test('recovers from an unrelated first batch through a targeted supplemental search', async () => {
  const run = mockResearch([{ query: '甲市新版交通规定' }, { sources: [], focus: '甲市交通部门实施日期', nextSearches: [{ check: 'focus', query: '甲市交通部门 正式实施日期 原文' }] },
    { sources: [1] }], [[wrong], [target]]);
  const response = await researchWithExa(run.options);
  assert.ok('citations' in response);
  assert.deepEqual(response.citations.map(({ url }) => url), [target.url]);
  assert.equal(run.queries.length, 2);
});

test('keeps first-pass evidence when the supplemental request cannot reserve quota', async () => {
  const run = mockResearch([{ query: '甲市新版交通规定' }, { sources: [1], focus: '官方执法公告', nextSearches: [{ check: 'focus', query: '甲市交通规定 官方执法公告' }] }], [[target]]);
  let reservations = 0;
  run.options.reserve = async () => {
    if (++reservations > 1) throw new Error('本月已达到本机 Exa 搜索上限');
  };
  const response = await researchWithExa(run.options);
  assert.ok('citations' in response);
  assert.equal(response.citations[0].url, target.url);
  assert.equal(run.queries.length, 1);
});

test('cancelling during review prevents supplemental search and answer generation', async () => {
  const run = mockResearch([{ query: '甲市新版交通规定' }, { sources: [1], focus: '官方执法公告', nextSearches: [{ check: 'focus', query: '甲市交通规定 官方执法公告' }] }], [[target]]);
  const decide = run.options.decide;
  run.options.decide = async (instructions, input, signal) => {
    const response = await decide(instructions, input, signal);
    if (run.queries.length) run.controller.abort();
    return response;
  };
  await assert.rejects(researchWithExa(run.options), { name: 'AbortError' });
  assert.equal(run.queries.length, 1);
});

test('marks a cancelled supplemental lookup and makes no further requests', async () => {
  const current = '新版工具支持哪些环境？';
  const run = mockResearch([
    { query: current, checks: ['桌面支持范围', '移动端限制'] },
    { sources: [1], coverage: [null, null], nextSearches: [{ check: 1, query: '新版工具 桌面支持范围' }] },
  ], [[target]], current);
  const progress: ExaProgress[] = [];
  run.options.onProgress = (snapshot) => progress.push(snapshot);
  const fetchSearch = run.options.fetchSearch;
  run.options.fetchSearch = async (url, init) => {
    if (!run.queries.length) return fetchSearch(url, init);
    run.controller.abort();
    assert.equal(init.signal?.aborted, true);
    return Response.json({ results: [] });
  };
  await assert.rejects(researchWithExa(run.options), { name: 'AbortError' });
  assert.equal(run.calls.filter((call) => call === 'reserve').length, 2);
  assert.deepEqual(progress.at(-1)?.activities.map(({ status }) => status), ['done', 'stopped']);
});

test('reads a selected page by URL, reviews its newer evidence and avoids unnecessary supplemental search', async () => {
  const source = { ...target, url: `${target.url}#article`, highlights: ['甲市公布新版规定，施行日见正文。'] };
  const latest = '甲市新版交通规定第十条：自 2026 年 12 月 15 日起施行。';
  const run = mockResearch([{ query: '甲市新版交通规定' }, { sources: [2], open: [2, 1], focus: '具体生效日期' },
    { sources: [2], coverage: [{ id: 2, quote: latest }] }], [[wrong, source]]);
  const search = run.options.fetchSearch;
  run.options.fetchSearch = async (url, request) => {
    if (!url.endsWith('/contents')) return search(url, request);
    run.calls.push('contents');
    assert.equal(request.redirect, 'error');
    assert.equal(new Headers(request.headers).get('x-api-key'), key);
    assert.deepEqual(JSON.parse(String(request.body)), {
      urls: [target.url], highlights: { query: '具体生效日期', maxCharacters: 1800 },
      maxAgeHours: 0, livecrawlTimeout: 8000,
    });
    return Response.json({ results: [{ ...target, highlights: [latest] }], statuses: [{ id: target.url, status: 'success', source: 'crawled' }] });
  };
  const response = await researchWithExa(run.options);
  assert.ok('citations' in response);
  assert.deepEqual(run.calls, ['model', 'reserve', 'search', 'model', 'reserve', 'contents', 'model']);
  assert.deepEqual(response.citations.map(({ url }) => url), [source.url]);
  assert.ok(JSON.stringify(run.inputs.at(-1)).includes(latest));
  assert.ok(response.evidence.includes(latest));
  assert.equal(response.pageRead, 'fresh');
  assert.deepEqual(response.unverifiedChecks, []);
});

test('keeps cached and unavailable source status distinct, with no invented citation for another URL', async () => {
  const run = mockResearch([{ query: '甲市新版交通规定' }, { sources: [1, 2], open: [1, 2], focus: '具体生效日期' },
    { sources: [1, 2], coverage: [{ id: 1, quote: target.highlights[0] }] }], [[target, wrong]]);
  const search = run.options.fetchSearch;
  run.options.fetchSearch = async (url, request) => url.endsWith('/contents') ? Response.json({
    results: [target, { ...wrong, url: 'https://unrequested.example/' }],
    statuses: [{ id: target.url, status: 'success', source: 'cached' }, { id: wrong.url, status: 'error' }],
  }) : search(url, request);
  const response = await researchWithExa(run.options);
  assert.ok('citations' in response);
  assert.equal(response.pageRead, 'limited');
  assert.match(response.evidence, /"pageStatus":"cached"/);
  assert.match(response.evidence, /"pageStatus":"unavailable"/);
  assert.deepEqual(response.citations.map(({ url }) => url), [target.url, wrong.url]);
});

test('can search for a missing fact after reading pages and caps both actions', async () => {
  const run = mockResearch([{ query: '甲市新版交通规定' }, { sources: [1], open: [1], focus: '生效日期' },
    { sources: [1], coverage: [{ id: 1, quote: target.highlights[0] }], open: [1], focus: '过渡期豁免',
      nextSearches: [{ check: 'focus', query: '甲市交通规定 过渡期豁免' }] },
    { sources: [1, 2], coverage: [{ id: 1, quote: target.highlights[0] }, null], open: [2], focus: '更新公告' }], [[target], [wrong]]);
  const search = run.options.fetchSearch;
  run.options.fetchSearch = async (url, request) => {
    if (!url.endsWith('/contents')) return search(url, request);
    run.calls.push('contents');
    return Response.json({ results: [target], statuses: [{ id: target.url, status: 'success', source: 'crawled' }] });
  };
  const response = await researchWithExa(run.options);
  assert.ok('citations' in response);
  assert.deepEqual(run.calls.filter((call) => call !== 'model'), ['reserve', 'search', 'reserve', 'contents', 'reserve', 'search']);
  assert.match(run.queries[1], /过渡期豁免/);
  assert.equal(response.pageRead, 'fresh');
});

test('does not reserve or read credential-bearing or local page URLs and keeps search evidence', async () => {
  const sources = [{ ...target, url: 'https://example.org/?access_token=private' }, { ...wrong, url: 'http://10.0.0.7/other' }];
  const run = mockResearch([{ query: '甲市新版交通规定' }, { sources: [1, 2], open: [1, 2], focus: '具体生效日期' }], [sources]);
  const response = await researchWithExa(run.options);
  assert.ok('citations' in response);
  assert.equal(response.pageRead, 'unavailable');
  assert.deepEqual(run.calls, ['model', 'reserve', 'search', 'model']);
});

test('keeps search evidence if the page request cannot reserve usage', async () => {
  const run = mockResearch([{ query: '甲市新版交通规定' }, { sources: [1], open: [1], focus: '具体生效日期' }], [[target]]);
  let reserved = false;
  run.options.reserve = async () => {
    if (reserved) throw new Error('本月已达到本机 Exa 用量上限');
    reserved = true;
  };
  const response = await researchWithExa(run.options);
  assert.ok('citations' in response);
  assert.equal(response.pageRead, 'unavailable');
  assert.equal(response.citations[0].url, target.url);
  assert.equal(run.queries.length, 1);
});

test('looks for the same missing fact elsewhere if the selected page cannot be read', async () => {
  const initial = { ...target, url: 'https://example.org/announcement', highlights: ['甲市发布新版规定，实施日另行通知。'] };
  const focus = '正式生效日期';
  const run = mockResearch([{ query: '甲市新版交通规定' }, { sources: [1], open: [1], focus, nextSearches: [{ check: 'focus', query: '甲市交通规定 正式生效日期' }] },
    { sources: [2] }], [[initial], [target]]);
  const fetchSearch = run.options.fetchSearch;
  run.options.fetchSearch = async (url, request) => url.endsWith('/contents') ? Response.json({}, { status: 503 }) : fetchSearch(url, request);
  const response = await researchWithExa(run.options);
  assert.ok('citations' in response);
  assert.deepEqual(response.citations.map(({ url }) => url), [target.url]);
  assert.equal(run.queries[1], '甲市交通规定 正式生效日期');
});

test('narrows the search to primary sources when the missing fact already appears in the query', async () => {
  const current = '甲市新版交通规定的正式生效日期';
  const initial = { ...target, url: 'https://example.org/draft', highlights: ['甲市发布征求意见稿，实施日另行通知。'] };
  const run = mockResearch([{ query: current }, { sources: [1], focus: '正式生效日期',
    nextSearches: [{ check: 'focus', query: '甲市新版交通规定 正式生效日期 原始公告' }] }, { sources: [2] }], [[initial], [target]], current);
  const response = await researchWithExa(run.options);
  assert.ok('citations' in response);
  assert.deepEqual(response.citations.map(({ url }) => url), [target.url]);
  assert.equal(run.queries[1], '甲市新版交通规定 正式生效日期 原始公告');
  assert.equal(run.calls.filter((call) => call === 'reserve').length, 2);
});

test('stopping during a page read cancels the whole research operation', async () => {
  const run = mockResearch([{ query: '甲市新版交通规定' }, { sources: [1], open: [1], focus: '具体生效日期' }], [[target]]);
  const search = run.options.fetchSearch;
  run.options.fetchSearch = async (url, request) => {
    if (!url.endsWith('/contents')) return search(url, request);
    run.controller.abort();
    assert.equal(request.signal?.aborted, true);
    return Response.json({ results: [target] });
  };
  await assert.rejects(researchWithExa(run.options), { name: 'AbortError' });
});
