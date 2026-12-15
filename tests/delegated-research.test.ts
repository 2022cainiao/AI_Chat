import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessage, WebSearch } from '../src/types';
import { researchWithDelegate } from '../src/lib/delegated-research';

const message = (content: string): ChatMessage => ({ id: content, role: 'user', content, status: 'complete' });
const base = { messages: [message('NBA今日战绩')], apiKeys: [], budget: 2400, signal: new AbortController().signal };

function report(matches: string[], missing = '无', anchored = true) {
  const overview = '总览：当天官方记分板';
  const content = [overview, '总数：2', ...matches.map((match, index) => `${index + 1}. ${match}`), `缺项：${missing}`].join('\n');
  const webSearch: WebSearch = { status: 'searched', channel: 'deepseek', citations: [
    { title: '记分板', url: 'https://example.org/schedule', end: anchored ? overview.length : content.length },
  ] };
  return { content, webSearch };
}

test('checks a specific earlier reply, carrying the original scope and excluding unrelated later messages', async () => {
  const messages: ChatMessage[] = [message('NBA今日战绩'), { id: 'target', role: 'assistant', content: '遗漏例子 key-secret', status: 'complete' },
    message('后来聊了天气'), { ...message('开拓者的比赛呢'), replyToId: 'target', verification: true }];
  const queries: string[] = [];
  const result = await researchWithDelegate({ ...base, messages, apiKeys: ['key-secret'], async search({ query, followUp }) {
    queries.push(query);
    return followUp ? report(['第一场', '开拓者比赛']) : report(['第一场'], '漏了一场');
  } });
  assert.equal(result.status, 'searched');
  assert.equal(queries.length, 2);
  for (const query of queries) {
    assert.match(query, /NBA今日战绩/);
    assert.match(query, /开拓者的比赛呢/);
    assert.match(query, /遗漏例子/);
    assert.doesNotMatch(query, /key-secret|天气/);
  }
});

test('stops after one search for a single lookup or a structurally complete list', async () => {
  for (const question of ['开拓者上一场比分', 'NBA今日战绩']) {
    let calls = 0;
    const result = await researchWithDelegate({ ...base, messages: [message(question)], async search() {
      calls++;
      return report(['尼克斯 114:103 黄蜂', '独行侠 129:95 开拓者']);
    } });
    assert.equal(calls, 1);
    assert.equal(result.status, 'searched');
    assert.equal(result.coverage, undefined);
  }
});

test('checks full-list game-result phrasing and leaves a single-game lookup as one search', async () => {
  for (const question of ['NBA今日全部比赛比分', '所有场次', '每场比赛比分']) {
    let calls = 0;
    const result = await researchWithDelegate({ ...base, messages: [message(question)], async search({ followUp }) {
      calls++;
      return followUp ? undefined : report(['尼克斯 114:103 黄蜂'], '缺少其他场次');
    } });
    assert.equal(calls, 2);
    assert.equal(result.status, 'searched');
    assert.equal(result.coverage, 'partial');
  }

  let singleGameCalls = 0;
  const singleGame = await researchWithDelegate({ ...base, messages: [message('开拓者上一场比分')], async search() {
    singleGameCalls++;
    return report(['独行侠 129:95 开拓者']);
  } });
  assert.equal(singleGameCalls, 1);
  assert.equal(singleGame.status, 'searched');
  assert.equal(singleGame.coverage, undefined);
});

test('checks the missing game once and carries the scope into a short follow-up', async () => {
  let time = 0;
  const calls: { missing?: string; timeoutMs: number }[] = [];
  const result = await researchWithDelegate({ ...base, messages: [...base.messages, message('是不是少了')], now: () => time,
    async search({ query, timeoutMs, followUp }) {
      const { recentUserQuestions, missing } = JSON.parse(query);
      assert.deepEqual(recentUserQuestions, ['NBA今日战绩']);
      calls.push({ missing, timeoutMs });
      time += 18_000;
      return followUp ? report(['尼克斯 114:103 黄蜂', '独行侠 129:95 开拓者']) : report(['尼克斯 114:103 黄蜂'], '独行侠与开拓者的赛果');
    },
  });
  assert.deepEqual(calls, [{ missing: undefined, timeoutMs: 45_000 }, { missing: '独行侠与开拓者的赛果', timeoutMs: 27_000 }]);
  assert.equal(result.status, 'searched');
  assert.equal(result.coverage, undefined);
  assert.match(result.evidence, /独行侠 129:95 开拓者/u);
});

test('marks an unanchored or duplicate list as partial and keeps earlier evidence if a supplement fails', async () => {
  for (const first of [report(['甲队胜乙队', '甲队胜乙队']), report(['甲队胜乙队', '丙队胜丁队'], '无', false)]) {
    let calls = 0;
    const result = await researchWithDelegate({ ...base, async search({ followUp }) {
      calls++;
      if (followUp) throw new Error('timeout');
      return first;
    } });
    assert.equal(calls, 2);
    assert.equal(result.status, 'searched');
    assert.equal(result.coverage, 'partial');
    assert.match(result.evidence, /甲队胜乙队/u);
  }
});

test('a smaller supplemental list cannot silently overrule a conflicting overview total', async () => {
  const first = report(['第一场'], '待查第二场');
  const second = report(['第一场']);
  second.content = second.content.replace('总数：2', '总数：1');
  const result = await researchWithDelegate({ ...base, async search({ followUp }) { return followUp ? second : first; } });
  assert.equal(result.status, 'searched');
  assert.equal(result.coverage, 'partial');
  assert.match(result.evidence, /总数：2/);
  assert.match(result.evidence, /总数：1/);
});

test('returns partial evidence without a second request when the shared budget is nearly exhausted', async () => {
  let time = 0;
  let calls = 0;
  const result = await researchWithDelegate({ ...base, now: () => time, async search() {
    calls++;
    time += 38_000;
    return report(['甲队胜乙队'], '缺少第二场');
  } });
  assert.equal(calls, 1);
  assert.equal(result.status, 'searched');
  assert.equal(result.coverage, 'partial');
});

test('keeps source positions when two partial reports are combined', async () => {
  const first = report(['甲队胜乙队'], '缺少第二场');
  const second = report(['丙队胜丁队'], '缺少第一场');
  second.webSearch.citations![0].url = 'https://example.org/second-report';
  const result = await researchWithDelegate({ ...base, async search({ followUp }) { return followUp ? second : first; } });
  assert.equal(result.status, 'searched');
  assert.equal(result.coverage, 'partial');
  assert.match(result.evidence, /总览：当天官方记分板 〔来源 1〕/u);
  assert.match(result.evidence, /总览：当天官方记分板 〔来源 2〕/u);
});

test('stops immediately when the user cancels during a follow-up', async () => {
  const controller = new AbortController();
  const pending = researchWithDelegate({ ...base, signal: controller.signal, async search({ followUp }) {
    if (!followUp) return report(['甲队胜乙队'], '缺少第二场');
    controller.abort();
    return report(['甲队胜乙队', '丙队胜丁队']);
  } });
  await assert.rejects(pending, { name: 'AbortError' });
});
