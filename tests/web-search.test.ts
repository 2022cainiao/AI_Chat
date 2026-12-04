import assert from 'node:assert/strict';
import test from 'node:test';

import { assertWebSearchAvailable, buildWebSearchBody, getRelayResponsesUrl, getWebSearchEndpoint, parseWebSearchResult, readWebSearchResponse, shouldRetryWithoutSearchToolChoice } from '../src/lib/web-search';
import { DEFAULT_SETTINGS } from '../src/types';
import { resolveReplySearch } from '../src/lib/search-intent';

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
      url: expected, tool: 'web_search', requireSearch: true, relay: true,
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

test('sends the relay model with web_search and requires evidence of a completed search', async () => {
  const relay = { ...openAI, baseUrl: 'https://relay.example/v1', model: 'relay-model', relayWebSearch: true };
  const endpoint = assertWebSearchAvailable(relay, []);
  const body = buildWebSearchBody(relay, endpoint, [{ role: 'user', content: '找今天的公告' }], '', false);
  assert.equal(body.model, 'relay-model');
  assert.deepEqual(body.tools, [{ type: 'web_search' }]);
  assert.ok('tool_choice' in body);
  assert.equal(body.tool_choice, 'required');
  assert.ok('max_tool_calls' in body && 'max_output_tokens' in body);
  assert.equal(body.max_tool_calls, 3);
  assert.equal(body.max_output_tokens, relay.outputBudgetTokens);
  assert.doesNotMatch(JSON.stringify(body), /test-key|apiKey/);

  const results: ReturnType<typeof parseWebSearchResult>[] = [];
  const options = {
    apiKey: relay.apiKey, requireSearch: endpoint.requireSearch, signal: new AbortController().signal,
    onDelta: () => undefined, onResult: (value: ReturnType<typeof parseWebSearchResult>) => { results.push(value); },
  };
  await readWebSearchResponse(Response.json(result), options);
  assert.equal(results[0].webSearch.status, 'searched');
  assert.equal(results[0].webSearch.citations?.[0].url, 'https://example.org/source');
  await assert.rejects(readWebSearchResponse(Response.json({ ...result, output: result.output.slice(1) }), options), /服务商未确认本次网页搜索已完成/);
  assert.equal(results[1].webSearch.status, 'failed');
  await assert.rejects(readWebSearchResponse(Response.json({ choices: [{ message: { content: answer } }] }), options), /Responses/);
  await assert.rejects(readWebSearchResponse(new Response('<html>'), options), /Responses/);
});

test('requires a search on Hi-Code domestic without adding the optional Responses fields', () => {
  const relay = { ...openAI, model: 'gpt-6.1-sol', baseUrl: 'https://api-cn.hi-code.cc/v1', relayWebSearch: true };
  const endpoint = assertWebSearchAvailable(relay, []);
  assert.equal(endpoint.url, 'https://api-cn.hi-code.cc/v1/responses');
  assert.equal(endpoint.requireSearch, true);
  const messages = [{ role: 'user' as const, content: '查今天的公告' }];
  const body = buildWebSearchBody(relay, endpoint, messages, '提问设备时间为 2026-12-04 10:14（UTC+08:00）。', true);
  assert.deepEqual(Object.keys(body).sort(), ['input', 'instructions', 'model', 'store', 'stream', 'tool_choice', 'tools']);
  assert.equal(body.model, relay.model);
  assert.deepEqual(body.input, messages);
  assert.deepEqual(body.tools, [{ type: 'web_search' }]);
  assert.ok('tool_choice' in body);
  assert.equal(body.tool_choice, 'required');
  assert.match(body.instructions, /2026-12-04 10:14（UTC\+08:00）/);
  assert.match(body.instructions, /按提问设备的时区换算为具体日期再检索/);
  assert.ok('store' in body);
  assert.equal(body.store, false);
  assert.equal(body.stream, true);

  const differentHost = { ...relay, baseUrl: 'https://api-cn.hi-code.cc.example/v1' };
  assert.ok('max_tool_calls' in buildWebSearchBody(differentHost, assertWebSearchAvailable(differentHost, []), messages, '', true));
  assert.equal(getWebSearchEndpoint({ ...relay, relayWebSearch: false }), undefined);
});

test('allows the Hi-Code compatibility retry only for a rejected tool_choice field', () => {
  const hiCode = assertWebSearchAvailable({ ...openAI, baseUrl: 'https://api-cn.hi-code.cc/v1', relayWebSearch: true }, []);
  assert.equal(shouldRetryWithoutSearchToolChoice(hiCode, 400, { param: 'tool_choice' }), true);
  assert.equal(shouldRetryWithoutSearchToolChoice(hiCode, 422, { message: 'Unsupported parameter: tool_choice' }), true);
  assert.equal(shouldRetryWithoutSearchToolChoice(hiCode, 400, { param: 'model', message: 'invalid model' }), false);
  assert.equal(shouldRetryWithoutSearchToolChoice(hiCode, 401, { message: 'invalid tool_choice' }), false);
  assert.equal(shouldRetryWithoutSearchToolChoice(hiCode, 200, undefined), false);
  assert.equal(shouldRetryWithoutSearchToolChoice(assertWebSearchAvailable(openAI, []), 400, { param: 'tool_choice' }), false);
});

test('routes OpenAI by query intent and leaves native DeepSeek search to the model', () => {
  for (const question of ['什么是闭包？', '帮我翻译这句话：请联网查今天的 NBA 战况。']) {
    assert.equal(resolveReplySearch('openai', false, true, question), 'off');
    assert.equal(resolveReplySearch('deepseek', false, true, question), 'auto');
  }
  for (const question of ['今天的 NBA 战况', 'NBA 今天打得怎么样？', '请联网查这条消息', 'TypeScript 最新版本是什么？']) {
    assert.equal(resolveReplySearch('openai', false, true, question), 'required');
    assert.equal(resolveReplySearch('deepseek', false, true, question), 'auto');
    assert.equal(resolveReplySearch('deepseek', true, true, question), 'auto');
  }
  assert.equal(resolveReplySearch('openai', false, true, '故宫需要预约吗？'), 'auto');
  assert.equal(resolveReplySearch('openai', false, true, '故宫开放时间是什么？'), 'auto');
  assert.equal(resolveReplySearch('openai', false, true, '那这个是什么？'), 'auto');
  assert.equal(resolveReplySearch('openai', false, false, '今天的 NBA 战况'), 'off');
  assert.equal(resolveReplySearch('deepseek', false, true, '请不要联网，解释这段代码'), 'off');
  assert.equal(resolveReplySearch('openai', false, true, '', true), 'required');
  assert.equal(resolveReplySearch('deepseek', false, true, '', true), 'auto');
  assert.equal(resolveReplySearch('deepseek', true, true, '', true), 'required');
});

test('makes OpenAI and Hi-Code tools optional for automatic queries without changing the DeepSeek protocol', () => {
  for (const config of [openAI, { ...openAI, relayWebSearch: true, baseUrl: 'https://api-cn.hi-code.cc/v1' }, deepSeek]) {
    const body = buildWebSearchBody(config, assertWebSearchAvailable(config, []), [{ role: 'user', content: '故宫需要预约吗？' }], '', true, false);
    assert.equal('tool_choice' in body, false);
    assert.deepEqual(body.tools, [{ type: config.provider === 'deepseek' ? 'deepseek_web_search' : 'web_search' }]);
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
  assert.ok('tool_choice' in openAIBody);
  assert.equal(openAIBody.tool_choice, 'required');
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

test('streams partial Chinese text and applies final citations using Unicode offsets', async () => {
  let text = '';
  const finals: ReturnType<typeof parseWebSearchResult>[] = [];
  await readWebSearchResponse(streamedEvents([
    { type: 'response.reasoning_text.delta', delta: 'internal' },
    { type: 'response.output_text.delta', delta: '🔎 已查阅' },
    { type: 'response.completed', response: result },
  ]), {
    apiKey: '', requireSearch: true, signal: new AbortController().signal,
    onDelta: (delta) => { text += delta; }, onResult: (final) => { finals.push(final); },
  });
  assert.equal(text, '🔎 已查阅');
  assert.deepEqual(finals, [{ content: answer, webSearch: { status: 'searched', citations: [
    { title: '官方资料', url: 'https://example.org/source', end: answer.length },
  ] } }]);
});

test('recognizes a completed search event when the relay final output only carries the cited answer', async () => {
  const finals: ReturnType<typeof parseWebSearchResult>[] = [];
  const options = {
    apiKey: '', requireSearch: true, signal: new AbortController().signal,
    onDelta: () => undefined, onResult: (final: ReturnType<typeof parseWebSearchResult>) => { finals.push(final); },
  };
  const final = { ...result, output: result.output.slice(1) };
  await readWebSearchResponse(streamedEvents([
    { type: 'response.output_text.delta', delta: '正在整理' },
    { type: 'response.web_search_call.completed', item_id: 'search-1' },
    { type: 'response.completed', response: final },
  ]), options);
  assert.equal(finals[0].webSearch.status, 'searched');
  assert.equal(finals[0].webSearch.citations?.[0].url, 'https://example.org/source');
  await assert.rejects(readWebSearchResponse(streamedEvents([
    { type: 'response.web_search_call.in_progress', item_id: 'search-1' },
    { type: 'response.completed', response: final },
  ]), options), /服务商未确认本次网页搜索已完成/);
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
    apiKey: '', requireSearch: true, signal: new AbortController().signal,
    onDelta: (delta: string) => { deltas.push(delta); },
    onResult: ({ content }: ReturnType<typeof parseWebSearchResult>) => { finals.push(content); },
  };
  await assert.rejects(readWebSearchResponse(streamedEvents([{ type: 'response.output_text.delta', delta: '部分文字' }]), options), /提前中断/);
  assert.deepEqual(deltas, ['部分文字']);
  await assert.rejects(readWebSearchResponse(Response.json({ ...result, status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }), options), /长度上限/);
  assert.deepEqual(finals, [answer]);

  const skipped = { ...result, output: result.output.slice(1) };
  await assert.rejects(readWebSearchResponse(Response.json(skipped), options), /服务商未确认本次网页搜索已完成/);
  await readWebSearchResponse(Response.json(skipped), { ...options, requireSearch: false });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(readWebSearchResponse(Response.json(result), { ...options, signal: controller.signal }), { name: 'AbortError' });
});
