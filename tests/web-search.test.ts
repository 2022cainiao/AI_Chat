import assert from 'node:assert/strict';
import test from 'node:test';

import { countTokens } from 'gpt-tokenizer';
import { assertWebSearchAvailable, buildDelegatedSearchQuery, buildWebSearchBody, getRelayResponsesUrl, getWebSearchEndpoint, packDelegatedSearch, parseWebSearchResult, readWebSearchResponse, rejectsRequiredToolChoice, summarizeWebSources } from '../src/lib/web-search';
import type { ChatMessage, WebCitation } from '../src/types';

test('sends prior user questions only when delegated search needs follow-up context', () => {
  const history: ChatMessage[] = [
    { id: '1', role: 'user', content: 'NBA今日战绩 search-secret', status: 'complete' },
    { id: '2', role: 'assistant', content: '共八场', status: 'complete' },
  ];
  for (const question of ['是不是少了', '开拓者呢？']) {
    const query = buildDelegatedSearchQuery([...history, { id: '3', role: 'user', content: question, status: 'complete' }], ['search-secret']);
    assert.deepEqual(query, { question, recentUserQuestions: ['NBA今日战绩 [已隐藏]'] });
  }
  const newQuestion = '上海明天天气怎么样呢？';
  assert.deepEqual(buildDelegatedSearchQuery([...history, { id: '4', role: 'user', content: newQuestion, status: 'complete' }], []), { question: newQuestion });
});

test('verification follows only the target topic, including nested quotes, and respects offline instructions', () => {
  const history: ChatMessage[] = [
    { id: 'private', role: 'user', content: '我的私人信息', status: 'complete' },
    { id: 'root', role: 'user', content: 'NBA今日战绩', status: 'complete' },
    { id: 'reply', role: 'assistant', content: '共八场', status: 'complete' },
    { id: 'follow', role: 'user', content: '是不是少了', status: 'complete' },
    { id: 'target', role: 'assistant', content: '需要再查', status: 'complete' },
    { id: 'other', role: 'user', content: '天气', status: 'complete' },
    { id: 'check', role: 'user', content: '核对比分', status: 'complete', verification: true, replyToId: 'target' },
  ];
  for (const text of ['是不是少了', '开拓者呢？']) {
    history[3].content = text;
    const query = buildDelegatedSearchQuery(history, []);
    assert.match(query.question, /NBA今日战绩/);
    assert.ok(query.question.includes(text));
    assert.equal(query.quotedAssistant, '需要再查');
    assert.doesNotMatch(JSON.stringify(query), /私人|天气/);
  }
  history[3].replyToId = 'reply';
  history.splice(3, 0, { id: 'unrelated', role: 'user', status: 'complete', content: '其他隐私' });
  const nested = buildDelegatedSearchQuery(history, []);
  assert.match(nested.question, /NBA今日战绩/);
  assert.doesNotMatch(JSON.stringify(nested), /隐私/);
  history[1].content = '请不要联网，NBA今日战绩';
  assert.throws(() => buildDelegatedSearchQuery(history, []), /关闭联网/);
});

test('keeps sources beyond five with their associated claims in delegated evidence', () => {
  const lines = Array.from({ length: 13 }, (_, index) => `第 ${index + 1} 场赛果。`);
  let end = 0;
  const citations = lines.map((line, index) => {
    const citation = { url: `https://example.org/game/${index + 1}`, title: `第 ${index + 1} 场`, end: end + line.length };
    end = citation.end + 1;
    return citation;
  });
  const content = lines.join('\n');
  const packed = packDelegatedSearch(content, { status: 'searched', citations }, [], 2400);
  assert.equal(packed.citations.length, 13);
  assert.match(packed.evidence, /第 13 场赛果。 〔来源 13〕/u);
  assert.throws(() => packDelegatedSearch(content, { status: 'searched', citations: [] }, [], 2400), /没有返回带网页来源/);
});

test('prioritizes positioned sources and marks claims when every source at a position is omitted', () => {
  const lines = Array.from({ length: 20 }, (_, index) => `第 ${index + 1} 场赛果。`);
  let end = 0;
  const citations: WebCitation[] = Array.from({ length: 16 }, (_, index) => ({
    url: `https://example.org/unpositioned/${index + 1}`,
    title: `未定位来源 ${index + 1}`,
  }));
  for (const [index, line] of lines.entries()) {
    const url = `https://example.org/game/${index + 1}`;
    citations.push({ url, title: `第 ${index + 1} 场`, end: end + line.length });
    if (index === 0) citations.push({ url: 'https://example.org/game/1-alternate', title: '第一场备用来源', end: end + line.length });
    end += line.length + 1;
  }

  const packed = packDelegatedSearch(lines.join('\n'), { status: 'searched', citations }, [], 2400, {
    complete: true, expected: 20, listed: 20,
  });
  assert.equal(packed.citations.length, 16);
  assert.ok(packed.citations.every(({ url }) => !url.includes('/unpositioned/')));
  assert.ok(packed.citations.some(({ url }) => url.endsWith('/game/1')));
  assert.match(packed.evidence, /第 1 场赛果。 〔来源 \d+〕/u);
  assert.match(packed.evidence, /第 16 场赛果。 〔来源 \d+〕/u);
  assert.match(packed.evidence, /第 17 场赛果。 〔来源未附〕/u);
  assert.match(packed.evidence, /第 20 场赛果。 〔来源未附〕/u);
  assert.match(packed.evidence, /"truncated":true/u);
  assert.equal(packed.coverage, 'partial');
  assert.ok(countTokens(packed.evidence) <= 2400);
});

test('keeps a positioned source when a tight evidence budget removes unpositioned sources', () => {
  const unpositionedUrl = `https://example.org/unpositioned/${'source-0000/'.repeat(100)}`;
  const positionedUrl = `https://example.org/positioned/${'source-0001/'.repeat(100)}`;
  const budget = countTokens(positionedUrl) + 300;
  const content = '摘要。' + '资料'.repeat(1000);
  const packed = packDelegatedSearch(content, { status: 'searched', citations: [
    { url: unpositionedUrl, title: '未定位来源' },
    { url: positionedUrl, title: '正文来源', end: 3 },
  ] }, [], budget, { complete: true, expected: 1, listed: 1 });

  assert.deepEqual(packed.citations.map(({ url }) => url), [positionedUrl]);
  assert.match(packed.evidence, /摘要。 〔来源 1〕/u);
  assert.match(packed.evidence, /"truncated":true/u);
  assert.equal(packed.coverage, 'partial');
  assert.ok(countTokens(packed.evidence) <= budget);
});

test('marks a position truncated when safety filtering removes all its sources', () => {
  const content = '第一项。\n第二项。';
  const packed = packDelegatedSearch(content, { status: 'searched', citations: [
    { url: 'https://example.org/first', title: '第一项', end: '第一项。'.length },
    { url: 'https://example.org/private?token=search-secret', title: '私有来源', end: content.length },
  ] }, ['search-secret'], 1000, { complete: true, expected: 2, listed: 2 });

  assert.match(packed.evidence, /第二项。 〔来源未附〕/u);
  assert.match(packed.evidence, /"truncated":true/u);
  assert.equal(packed.coverage, 'partial');
  assert.doesNotMatch(packed.evidence, /search-secret|私有来源/u);
});

test('packs delegated search with safe, numbered citations and an input limit', () => {
  const result = packDelegatedSearch('来源详情 search-secret。' + '资料'.repeat(1600), {
    status: 'searched', channel: 'deepseek', citations: [
      { url: 'https://example.com/report', title: '报告', end: 3 },
      { url: 'https://example.com/report?utm_source=search', title: '报告副本' },
      { url: 'https://example.com/private?token=search-secret', title: '私有链接' },
    ],
  }, ['search-secret'], 200);
  assert.equal(result.channel, 'deepseek');
  assert.deepEqual(result.citations, [{ url: 'https://example.com/report', title: '[1] 报告' }]);
  assert.match(result.evidence, /example\.com\/report/);
  assert.doesNotMatch(result.evidence, /search-secret|私有链接/);
  assert.ok(countTokens(result.evidence) <= 200);
});

test('groups tracking variants while keeping different articles and navigation routes from the same host', () => {
  const sources = summarizeWebSources([
    { url: 'https://apnews.com/article/one?utm_source=search#top', title: 'apnews.com', end: 3 },
    { url: 'https://apnews.com/article/one?fbclid=abc#details', title: 'Article one', end: 6 },
    { url: 'https://apnews.com/article/two', title: 'apnews.com' },
    { url: 'https://apnews.com/find?id=10&utm_medium=search', title: '' },
    { url: 'https://apnews.com/find?id=20', title: '' },
    { url: 'https://apnews.com/app#/one', title: '' },
    { url: 'https://apnews.com/app#/two', title: '' },
    { url: 'https://apnews.com/test?id=%', title: '' },
  ]);

  assert.deepEqual(sources.map(({ path }) => path), ['article/one', 'article/two', 'find?id=10', 'find?id=20', 'app#/one', 'app#/two', 'test?id=%']);
  assert.equal(sources[0].title, 'Article one');
  assert.equal(sources[0].url, 'https://apnews.com/article/one?fbclid=abc#details');
});
import { DEFAULT_SETTINGS } from '../src/types';
import { resolveReplySearch, SEARCH_COVERAGE_GUIDANCE, searchRetryFailure } from '../src/lib/search-intent';

const openAI = { ...DEFAULT_SETTINGS, model: 'gpt-5.4', apiKey: 'test-key' };
const deepSeek = { ...DEFAULT_SETTINGS, provider: 'deepseek' as const, baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash' };
const answer = '🔎 已查阅官方资料。';
const result = {
  status: 'completed',
  output: [
    { type: 'web_search_call', status: 'completed' },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer, annotations: [
      { type: 'url_citation', title: '官方资料', url: 'https://example.org/source', end_index: [...answer].length },
    ] }] },
  ],
};

test('routes search to supported official service endpoints by default', () => {
  assert.equal(getWebSearchEndpoint(openAI)?.url, 'https://api.openai.com/v1/responses');
  assert.equal(getWebSearchEndpoint({ ...openAI, baseUrl: 'https://api.openai.com/v1/chat/completions' })?.tool, 'web_search');
  assert.equal(getWebSearchEndpoint(deepSeek)?.url, 'https://api.deepseek.com/responses');
  assert.equal(getWebSearchEndpoint(deepSeek)?.tool, 'deepseek_web_search');
  assert.equal(getWebSearchEndpoint({ ...deepSeek, model: 'deepseek-v4-pro' })?.tool, 'web_search');
  for (const baseUrl of ['https://relay.example/v1', 'https://api.openai.com.example/v1', 'https://api.openai.com/v1?token=x', 'http://api.openai.com/v1']) {
    assert.equal(getWebSearchEndpoint({ ...openAI, baseUrl }), undefined);
  }
  assert.equal(getWebSearchEndpoint({ ...deepSeek, model: 'other-model' }), undefined);
  assert.throws(() => assertWebSearchAvailable({ ...deepSeek, model: 'deepseek-v4-pro' }, [{ role: 'user', image: {} }]), /图片/);
});

test('routes opted-in relay search to Responses on the same origin and API path', () => {
  const relay = { ...openAI, relayWebSearch: true };
  for (const baseUrl of ['https://relay.example:8443/api/v1', 'https://relay.example:8443/api/v1/chat/completions/']) {
    const expected = 'https://relay.example:8443/api/v1/responses';
    assert.equal(getRelayResponsesUrl(baseUrl), expected);
    assert.deepEqual(getWebSearchEndpoint({ ...relay, baseUrl }), {
      url: expected, tool: 'web_search', relay: true,
    });
  }
  assert.equal(getRelayResponsesUrl('https://192.0.2.1'), 'https://192.0.2.1/v1/responses');
  assert.equal(getWebSearchEndpoint(relay)?.relay, false);
  assert.equal(getWebSearchEndpoint({ ...deepSeek, relayWebSearch: true, baseUrl: 'https://relay.example/v1' }), undefined);
  for (const baseUrl of ['http://relay.example/v1', 'https://relay.example/v1?token=x', 'https://user:secret@relay.example/v1', 'https://api.openai.com/custom']) {
    assert.equal(getWebSearchEndpoint({ ...relay, baseUrl }), undefined);
  }
  assert.throws(() => assertWebSearchAvailable({ ...openAI, baseUrl: 'https://relay.example/v1' }, []), /中转站联网搜索/);
});

test('sends the relay model with optional web_search and accepts a completed answer without a search', async () => {
  const relay = { ...openAI, baseUrl: 'https://relay.example/v1', model: 'relay-model', relayWebSearch: true };
  const endpoint = assertWebSearchAvailable(relay, []);
  const body = buildWebSearchBody(relay, endpoint, [{ role: 'user', content: '找今天的公告' }], '', false);
  assert.equal(body.model, 'relay-model');
  assert.deepEqual(body.tools, [{ type: 'web_search' }]);
  assert.equal('tool_choice' in body, false);
  assert.ok('max_tool_calls' in body && 'max_output_tokens' in body);
  assert.equal(body.max_tool_calls, 3);
  assert.equal(body.max_output_tokens, relay.outputBudgetTokens);
  assert.doesNotMatch(JSON.stringify(body), /test-key|apiKey/);

  const results: ReturnType<typeof parseWebSearchResult>[] = [];
  const options = {
    apiKey: relay.apiKey, signal: new AbortController().signal,
    onDelta: () => undefined, onResult: (value: ReturnType<typeof parseWebSearchResult>) => { results.push(value); },
  };
  await readWebSearchResponse(Response.json(result), options);
  assert.equal(results[0].webSearch.status, 'searched');
  assert.equal(results[0].webSearch.citations?.[0].url, 'https://example.org/source');
  const plainAnswer = '闭包让函数保留对外层变量的访问。';
  await readWebSearchResponse(Response.json({ status: 'completed', output: [
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: plainAnswer }] },
  ] }), options);
  assert.deepEqual(results[1], { content: plainAnswer, webSearch: { status: 'skipped', citations: [] } });
  await assert.rejects(readWebSearchResponse(Response.json({ choices: [{ message: { content: answer } }] }), options), /Responses/);
  await assert.rejects(readWebSearchResponse(new Response('<html>'), options), /Responses/);
});

test('keeps the earlier Hi-Code domestic request fields and the newer coverage guidance', () => {
  const relay = { ...openAI, model: 'gpt-6.1-sol', baseUrl: 'https://api-cn.hi-code.cc/v1', relayWebSearch: true };
  const endpoint = assertWebSearchAvailable(relay, []);
  assert.equal(endpoint.url, 'https://api-cn.hi-code.cc/v1/responses');
  const messages = [{ role: 'user' as const, content: '查今天的公告' }];
  const body = buildWebSearchBody(relay, endpoint, messages, '提问设备时间为 2026-12-04 10:14（UTC+08:00）。', true);
  assert.deepEqual(Object.keys(body).sort(), ['input', 'instructions', 'model', 'store', 'stream', 'tools']);
  assert.equal(body.model, relay.model);
  assert.deepEqual(body.input, messages);
  assert.deepEqual(body.tools, [{ type: 'web_search' }]);
  assert.equal(body.instructions, [
    '提问设备时间为 2026-12-04 10:14（UTC+08:00）。',
    '按需使用网页搜索。问题需要最新信息、核实来源或外部资料时搜索并引用可靠网页。常识、概念解释和文字改写可直接回答。',
    '除非用户明确指定其他日期或时区，把「今天」「昨天」等相对日期按提问设备的时区换算为具体日期再检索。查询比赛比分时，标明日期、时区及来源提供的更新时间，区分已结束和进行中的比赛。',
    SEARCH_COVERAGE_GUIDANCE,
  ].join('\n\n'));
  assert.ok('store' in body);
  assert.equal(body.store, false);
  assert.equal(body.stream, true);
  const intent = resolveReplySearch('openai', false, true, '今天 NBA 的战况怎么样？');
  const required = buildWebSearchBody(relay, endpoint, messages, '', true, intent === 'required');
  assert.deepEqual(Object.keys(required).sort(), ['input', 'instructions', 'model', 'store', 'stream', 'tool_choice', 'tools']);
  assert.equal(required.tool_choice, 'required');
  assert.match(required.instructions, /^请使用网页搜索工具核实用户当前问题/);

  const differentHost = { ...relay, baseUrl: 'https://api-cn.hi-code.cc.example/v1' };
  assert.ok('max_tool_calls' in buildWebSearchBody(differentHost, assertWebSearchAvailable(differentHost, []), messages, '', true));
  assert.equal(getWebSearchEndpoint({ ...relay, relayWebSearch: false }), undefined);
});

test('routes OpenAI native search by question intent', () => {
  assert.equal(resolveReplySearch('openai', false, true, '今天 NBA 的战况怎么样？'), 'required');
  assert.equal(resolveReplySearch('openai', false, true, '现在还能预约吗？帮我联网查一下'), 'required');
  assert.equal(resolveReplySearch('openai', false, true, 'Please search the web for sources'), 'required');
  assert.equal(resolveReplySearch('openai', false, true, '什么是闭包？'), 'off');
  assert.equal(resolveReplySearch('openai', false, true, '翻译这句话：今天的 NBA 比分'), 'off');
  assert.equal(resolveReplySearch('openai', false, true, '帮我比较两个方案'), 'auto');
  assert.equal(resolveReplySearch('openai', false, false, '今天 NBA 的战况怎么样？'), 'off');
  assert.equal(resolveReplySearch('openai', false, true, '请不要联网，告诉我最新的比分'), 'off');
});

test('leaves ordinary Exa searches to the model and honors explicit search requests', () => {
  for (const question of ['什么是闭包？', '今天的 NBA 战况', '为什么输了这么多？']) {
    assert.equal(resolveReplySearch('deepseek', false, true, question), 'auto');
    assert.equal(resolveReplySearch('openai', true, true, question), 'auto');
    assert.equal(resolveReplySearch('deepseek', true, true, question), 'auto');
  }
  assert.equal(resolveReplySearch('openai', true, true, '请联网查开拓者下一场比赛'), 'required');
  assert.equal(resolveReplySearch('deepseek', true, true, 'Please search the web for the official schedule'), 'required');
  assert.equal(resolveReplySearch('openai', true, true, '翻译这句话：请联网查比分'), 'auto');
  assert.equal(resolveReplySearch('openai', true, false, '请联网查开拓者下一场比赛'), 'off');
  assert.equal(resolveReplySearch('deepseek', false, true, '请联网查这条消息'), 'auto');
  assert.equal(resolveReplySearch('deepseek', false, true, '请不要联网，解释这段代码'), 'off');
  assert.equal(resolveReplySearch('openai', true, true, '请不要联网，解释这段代码'), 'off');
  assert.equal(resolveReplySearch('openai', false, true, '', true), 'required');
  assert.equal(resolveReplySearch('deepseek', false, true, '', true), 'auto');
  assert.equal(resolveReplySearch('deepseek', true, true, '', true), 'required');
  assert.equal(resolveReplySearch('openai', true, false, '', true), 'off');
});

test('only permits a compatibility retry when the relay explicitly rejects the tool choice field', () => {
  assert.equal(rejectsRequiredToolChoice(400, { param: 'tool_choice' }), true);
  assert.equal(rejectsRequiredToolChoice(422, { message: 'Unsupported parameter: tool_choice' }), true);
  assert.equal(rejectsRequiredToolChoice(429, { param: 'tool_choice' }), false);
  assert.equal(rejectsRequiredToolChoice(400, { message: 'Invalid model' }), false);
});

test('requires a confirmed search before replacing an earlier reply on a search retry', () => {
  assert.equal(searchRetryFailure({ status: 'searched' }), undefined);
  assert.match(searchRetryFailure({ status: 'skipped' }) ?? '', /没有调用/);
  for (const search of [undefined, { status: 'pending' }, { status: 'failed' }] as const) {
    assert.match(searchRetryFailure(search) ?? '', /未确认/);
  }
});

test('uses provider-specific tools and preserves text and image input', () => {
  const input = [
    { role: 'assistant' as const, content: '' },
    { role: 'user' as const, content: [
      { type: 'text' as const, text: '查这张图里的出处' },
      { type: 'image_url' as const, image_url: { url: 'data:image/jpeg;base64,AA==' } },
    ] },
  ];
  const openAIBody = buildWebSearchBody(openAI, assertWebSearchAvailable(openAI, []), input, '会话记忆', true);
  assert.deepEqual(openAIBody.input, [{ role: 'user', content: [
    { type: 'input_text', text: '查这张图里的出处' },
    { type: 'input_image', image_url: 'data:image/jpeg;base64,AA==', detail: 'auto' },
  ] }]);
  assert.match(openAIBody.instructions, /^会话记忆/);
  assert.equal('tool_choice' in openAIBody, false);
  assert.ok('store' in openAIBody);
  assert.equal(openAIBody.store, false);
  assert.doesNotMatch(JSON.stringify(openAIBody), /test-key|apiKey/);
  const deepSeekBody = buildWebSearchBody(deepSeek, assertWebSearchAvailable(deepSeek, []), input, '', true);
  assert.deepEqual(deepSeekBody.tools, [{ type: 'deepseek_web_search' }]);
  assert.ok('reasoning' in deepSeekBody);
  assert.deepEqual(deepSeekBody.reasoning, { effort: 'none' });
  assert.equal('tool_choice' in deepSeekBody, false);
});

function streamedEvents(events: unknown[]): Response {
  const bytes = new TextEncoder().encode(events.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join(''));
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += 3) controller.enqueue(bytes.slice(offset, offset + 3));
      controller.close();
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
}

test('retains the answer but reports failure if an explicit search returns without a completed tool call', async () => {
  const finals: ReturnType<typeof parseWebSearchResult>[] = [];
  const options = {
    apiKey: '', requireSearch: true, signal: new AbortController().signal,
    onDelta: () => undefined, onResult: (final: ReturnType<typeof parseWebSearchResult>) => { finals.push(final); },
  };
  await assert.rejects(readWebSearchResponse(streamedEvents([
    { type: 'response.completed', response: {
      status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '暂未核实。' }] }],
    } },
  ]), options), /服务商未确认本次网页搜索已完成/);
  assert.deepEqual(finals[0], { content: '暂未核实。', webSearch: { status: 'failed', citations: [] } });
  await readWebSearchResponse(Response.json(result), options);
  assert.equal(finals[1].webSearch.status, 'searched');
});

test('streams partial Chinese text and applies final citations using Unicode offsets', async () => {
  let text = '';
  const finals: ReturnType<typeof parseWebSearchResult>[] = [];
  await readWebSearchResponse(streamedEvents([
    { type: 'response.reasoning_text.delta', delta: 'internal' },
    { type: 'response.output_text.delta', delta: '🔎 已查阅' },
    { type: 'response.completed', response: result },
  ]), {
    apiKey: '', signal: new AbortController().signal,
    onDelta: (delta) => { text += delta; },
    onDeferredText: () => assert.fail('Ordinary streams must not report deferred text'),
    onResult: (final) => { finals.push(final); },
  });
  assert.equal(text, '🔎 已查阅');
  assert.deepEqual(finals, [{ content: answer, webSearch: { status: 'searched', citations: [
    { title: '官方资料', url: 'https://example.org/source', end: answer.length },
  ] } }]);
});

test('captures Responses usage once for JSON and for the terminal streaming event', async () => {
  const usage = { input_tokens: 19, output_tokens: 11 };
  const final = { ...result, usage };
  const reports: unknown[] = [];
  for (const response of [Response.json(final), streamedEvents([{ type: 'response.completed', response: final }])]) {
    await readWebSearchResponse(response, {
      apiKey: '', signal: new AbortController().signal, onDelta() {}, onResult() {},
      onUsage(value) { reports.push(value); },
    });
  }
  assert.deepEqual(reports, [usage, usage]);
});

test('recognizes a completed search event when the relay final output only carries the cited answer', async () => {
  const finals: ReturnType<typeof parseWebSearchResult>[] = [];
  const progress: boolean[] = [];
  const options = {
    apiKey: '', signal: new AbortController().signal,
    onSearchProgress: (active: boolean) => { progress.push(active); },
    onDelta: () => undefined, onResult: (final: ReturnType<typeof parseWebSearchResult>) => { finals.push(final); },
  };
  const final = { ...result, output: result.output.slice(1) };
  await readWebSearchResponse(streamedEvents([
    { type: 'response.output_text.delta', delta: '正在整理' },
    { type: 'response.web_search_call.searching', item_id: 'search-1' },
    { type: 'response.web_search_call.completed', item_id: 'search-1' },
    { type: 'response.completed', response: final },
  ]), options);
  assert.deepEqual(progress, [true, false]);
  assert.equal(finals[0].webSearch.status, 'searched');
  assert.equal(finals[0].webSearch.citations?.[0].url, 'https://example.org/source');
  await assert.rejects(readWebSearchResponse(streamedEvents([
    { type: 'response.web_search_call.in_progress', item_id: 'search-1' },
    { type: 'response.completed', response: final },
  ]), options), /服务商未确认本次网页搜索已完成/);
  assert.equal(finals[1].webSearch.status, 'failed');
});

test('reports cumulative relay snapshots before receiving the final answer', async () => {
  const snapshots: string[] = [];
  const expectedSnapshots = ['暂时无法核实。', '暂时无法核实。正在整理。'];
  const finals: ReturnType<typeof parseWebSearchResult>[] = [];
  const encoder = new TextEncoder();
  const events = [
    { type: 'response.output_text.delta', delta: '暂时无法核实。' },
    { type: 'response.web_search_call.searching', item_id: 'search-1' },
    { type: 'response.reasoning_text.delta', delta: 'internal' },
    { type: 'response.output_text.delta', delta: '' },
    { type: 'response.output_text.delta', delta: 123 },
    { type: 'response.refusal.delta', delta: '正在整理。' },
    { type: 'response.web_search_call.completed', item_id: 'search-1' },
    { type: 'response.completed', response: { ...result, output: result.output.slice(1) } },
  ].values();
  const response = new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      const { done, value: event } = events.next();
      if (done) {
        controller.close();
        return;
      }
      if (event.type === 'response.completed') {
        assert.deepEqual(snapshots, expectedSnapshots);
        assert.equal(finals.length, 0);
      }
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\r\n\r\n`));
    },
  }, { highWaterMark: 0 }), { headers: { 'content-type': 'text/event-stream' } });

  await readWebSearchResponse(response, {
    apiKey: '', deferTextUntilFinal: true, signal: new AbortController().signal,
    onDelta: () => assert.fail('The relay answer must wait for the final response'),
    onDeferredText: (content) => { snapshots.push(content); },
    onResult: (final) => { finals.push(final); },
  });
  assert.deepEqual(snapshots, expectedSnapshots);
  assert.equal(finals.length, 1);
  assert.equal(finals[0].content, answer);
  assert.equal(finals[0].webSearch.status, 'searched');
  assert.equal(finals[0].webSearch.citations?.[0].url, 'https://example.org/source');
});

test('does not mark a second unfinished search complete because the first search succeeded', async () => {
  const finals: ReturnType<typeof parseWebSearchResult>[] = [];
  const options = {
    apiKey: '', deferTextUntilFinal: true, signal: new AbortController().signal,
    onDelta: () => undefined, onResult: (final: ReturnType<typeof parseWebSearchResult>) => { finals.push(final); },
  };
  await assert.rejects(readWebSearchResponse(streamedEvents([
    { type: 'response.web_search_call.completed', item_id: 'search-1' },
    { type: 'response.web_search_call.searching', item_id: 'search-2' },
    { type: 'response.completed', response: result },
  ]), options), /未确认本次网页搜索已完成/);
  await assert.rejects(readWebSearchResponse(Response.json({ ...result, output: [
    ...result.output, { type: 'web_search_call', id: 'search-2', status: 'failed' },
  ] }), options), /未确认本次网页搜索已完成/);
  assert.deepEqual(finals.map(({ webSearch }) => webSearch.status), ['failed', 'failed']);
  await readWebSearchResponse(streamedEvents([
    { type: 'response.web_search_call.searching', output_index: 0 },
    { type: 'response.completed', response: result },
  ]), options);
  assert.equal(finals[2].webSearch.status, 'searched');
});

test('preserves buffered relay text when the stream ends without a final response', async () => {
  const snapshots: string[] = [];
  const finals: ReturnType<typeof parseWebSearchResult>[] = [];
  await assert.rejects(readWebSearchResponse(streamedEvents([
    { type: 'response.web_search_call.searching', item_id: 'search-1' },
    { type: 'response.output_text.delta', delta: '部分' },
    { type: 'response.output_text.delta', delta: '文字' },
  ]), {
    apiKey: '', deferTextUntilFinal: true, signal: new AbortController().signal,
    onDelta: () => assert.fail('Partial text must only be published after closure'),
    onDeferredText: (content) => { snapshots.push(content); },
    onResult: (final) => { finals.push(final); },
  }), /提前中断/);
  assert.deepEqual(snapshots, ['部分', '部分文字']);
  assert.deepEqual(finals, [{ content: '部分文字', webSearch: { status: 'failed' } }]);
});

test('labels skipped or failed searches and rejects unsafe citation URLs', () => {
  const message = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer, annotations: [
    { type: 'url_citation', url: 'https://user:secret@example.org/private' },
    { type: 'url_citation', url: 'javascript:alert(1)' },
    { type: 'url_citation', url: 'https://example.org/?key=test-key' },
  ] }] };
  assert.deepEqual(parseWebSearchResult({ output: [message] }, 'test-key').webSearch, { status: 'skipped', citations: [] });
  assert.equal(parseWebSearchResult({ output: [{ type: 'web_search_call', status: 'failed' }, message] }).webSearch.status, 'failed');
});

test('reports premature closure and incomplete status while retaining received text', async () => {
  const deltas: string[] = [];
  const finals: string[] = [];
  const options = {
    apiKey: '', signal: new AbortController().signal,
    onDelta: (delta: string) => { deltas.push(delta); },
    onResult: ({ content }: ReturnType<typeof parseWebSearchResult>) => { finals.push(content); },
  };
  await assert.rejects(readWebSearchResponse(streamedEvents([{ type: 'response.output_text.delta', delta: '部分文字' }]), options), /提前中断/);
  assert.deepEqual(deltas, ['部分文字']);
  await assert.rejects(readWebSearchResponse(Response.json({ ...result, status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }), options), /长度上限/);
  assert.deepEqual(finals, [answer]);

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(readWebSearchResponse(Response.json(result), { ...options, signal: controller.signal }), { name: 'AbortError' });
});
