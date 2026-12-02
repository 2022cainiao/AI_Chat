import assert from 'node:assert/strict';
import test from 'node:test';

import { assertWebSearchAvailable, buildWebSearchBody, getWebSearchEndpoint, parseWebSearchResult, readWebSearchResponse } from '../src/lib/web-search';
import { DEFAULT_SETTINGS } from '../src/types';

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

test('routes search only to supported official service endpoints', () => {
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
  await assert.rejects(readWebSearchResponse(Response.json(skipped), options), /未完成网页搜索/);
  await readWebSearchResponse(Response.json(skipped), { ...options, requireSearch: false });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(readWebSearchResponse(Response.json(result), { ...options, signal: controller.signal }), { name: 'AbortError' });
});
