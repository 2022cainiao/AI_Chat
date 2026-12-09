import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildChatCompletionsUrl,
  buildModelsUrl,
  createEventStreamParser,
  fetchModelResponse,
  parseModelDetails,
  readAvailableModels,
} from '../src/lib/openai-protocol';

test('builds endpoint URLs from root, versioned, and complete endpoints', () => {
  assert.equal(buildChatCompletionsUrl('https://example.com'), 'https://example.com/v1/chat/completions');
  assert.equal(buildChatCompletionsUrl('https://example.com/api/v1/'), 'https://example.com/api/v1/chat/completions');
  assert.equal(buildChatCompletionsUrl('https://example.com/v1/chat/completions'), 'https://example.com/v1/chat/completions');
  assert.equal(buildModelsUrl('https://example.com/v1'), 'https://example.com/v1/models');
});

test('rejects credentials, query strings, and unsupported URL schemes', () => {
  assert.throws(() => buildChatCompletionsUrl('https://user:secret@example.com/v1'), /API 基础地址/);
  assert.throws(() => buildChatCompletionsUrl('https://example.com/v1?key=secret'), /API 基础地址/);
  assert.throws(() => buildChatCompletionsUrl('file:///tmp/api'), /需要以/);
});

const modelEndpoint = 'https://relay.example/v1/chat/completions';
const androidDnsError = new TypeError('fetch failed: java.net.UnknownHostException: Unable to resolve host "relay.example"');

test('retries the same model request once after an Android DNS failure', async () => {
  const init = { method: 'POST', body: '{"model":"example"}', signal: new AbortController().signal };
  let attempts = 0;
  const response = await fetchModelResponse(async (url, request) => {
    assert.equal(url, modelEndpoint);
    assert.deepEqual(request, { ...init, redirect: 'error' });
    if (++attempts === 1) throw androidDnsError;
    return Response.json({ choices: [] });
  }, modelEndpoint, init, true);
  assert.equal(attempts, 2);
  assert.equal(response.status, 200);
});

test('bounds repeated DNS failures and reports the configured hostname', async () => {
  let attempts = 0;
  await assert.rejects(fetchModelResponse(async () => {
    attempts++;
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo'), { code: 'EAI_AGAIN' }) });
  }, modelEndpoint, { signal: new AbortController().signal }, true), /无法解析模型服务地址（relay\.example）/);
  assert.equal(attempts, 2);
});

test('cancels a DNS retry during the wait and skips it when the signal is already aborted', async () => {
  const controller = new AbortController();
  let attempts = 0;
  const fetchRequest = async () => {
    attempts++;
    throw androidDnsError;
  };
  const request = fetchModelResponse(fetchRequest, modelEndpoint, { signal: controller.signal }, true);
  await Promise.resolve();
  controller.abort();
  await assert.rejects(request, { name: 'AbortError' });
  await assert.rejects(fetchModelResponse(fetchRequest, modelEndpoint, { signal: controller.signal }, true), { name: 'AbortError' });
  assert.equal(attempts, 1);
});

test('does not retry HTTP errors, ambiguous connection failures, or DNS failures on ordinary requests', async () => {
  const init = { signal: new AbortController().signal };
  let attempts = 0;
  const response = await fetchModelResponse(async () => { attempts++; return new Response(null, { status: 429 }); }, modelEndpoint, init, true);
  assert.equal(response.status, 429);
  await assert.rejects(fetchModelResponse(async () => { attempts++; throw new TypeError('fetch failed'); }, modelEndpoint, init, true), /fetch failed/);
  await assert.rejects(fetchModelResponse(async () => { attempts++; throw androidDnsError; }, modelEndpoint, init), /无法解析模型服务地址/);
  assert.equal(attempts, 3);
});

test('retries a temporary gateway error or connection reset once with the same request', async () => {
  for (const failure of [
    () => new Response(null, { status: 502 }),
    () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('read'), { code: 'ECONNRESET' }) }); },
  ]) {
    const init = { method: 'POST', body: '{"evidence":"cached"}', signal: new AbortController().signal };
    let attempts = 0;
    const response = await fetchModelResponse(async (url, request) => {
      assert.equal(url, modelEndpoint);
      assert.deepEqual(request, { ...init, redirect: 'error' });
      return ++attempts === 1 ? failure() : new Response(null, { status: 503 });
    }, modelEndpoint, init, true);
    assert.equal(attempts, 2);
    assert.equal(response.status, 503);
  }
});

test('passes through a server retry delay and authentication error without repeating the request', async () => {
  for (const response of [new Response(null, { status: 503, headers: { 'Retry-After': '30' } }), new Response(null, { status: 401 })]) {
    let attempts = 0;
    const result = await fetchModelResponse(async () => {
      attempts++;
      return response;
    }, modelEndpoint, { signal: new AbortController().signal }, true);
    assert.equal(result, response);
    assert.equal(attempts, 1);
  }
});

test('parses model IDs and optional context and output limits', () => {
  const models = parseModelDetails({ data: [
    { id: 'vision-large', context_length: 128000, max_output_tokens: 8192 },
    { id: 'text-small', context_window: 32000, max_completion_tokens: 2048 },
    { id: 'vision-large' },
    { id: '' },
  ] });

  assert.deepEqual(models, [
    { id: 'text-small', contextWindow: 32000, maxOutputTokens: 2048 },
    { id: 'vision-large', contextWindow: 128000, maxOutputTokens: 8192 },
  ]);
});

test('rejects an empty model list and excludes IDs containing saved credentials', () => {
  const keys = ['active-test-secret', 'inactive-test-secret'];
  assert.throws(() => readAvailableModels({ data: [] }, keys), /没有获取到可用模型/);
  assert.throws(() => readAvailableModels({ data: [{ id: keys[0] }] }, keys), /没有获取到可用模型/);
  const models = readAvailableModels({ data: [{ id: keys[1] }, { id: 'model-example' }] }, keys);
  assert.deepEqual(models.map(({ id }) => id), ['model-example']);
});

test('parses SSE events split across arbitrary CRLF boundaries and flushes the final event', () => {
  const received: string[] = [];
  const parser = createEventStreamParser((value) => received.push(value));
  parser.push('data: first\r');
  parser.push('\n\r\ndata: second\n\n');
  parser.push('data: last');
  parser.finish();
  assert.deepEqual(received, ['first', 'second', 'last']);
});
