import assert from 'node:assert/strict';
import test from 'node:test';

import { refreshConversationMemory } from '../src/lib/memory';
import { createProviderState } from '../src/lib/providers';
import { redactSecrets } from '../src/lib/redact-secrets';
import type { ChatMessage, ConversationMemory } from '../src/types';

function memoryMessages(): ChatMessage[] {
  return Array.from({ length: 24 }, (_, index) => ({
    id: `user-${index}`, role: 'user', content: `Unrelated note number ${index}.`, status: 'complete',
  }));
}

test('records missing usage once for a successful memory response with invalid JSON', async (context) => {
  const settings = { ...createProviderState().profiles.openai, autoMemory: true };
  context.mock.method(globalThis, 'fetch', async () => new Response('invalid JSON'));
  const reports: unknown[] = [];
  await assert.rejects(refreshConversationMemory(settings, memoryMessages(), undefined,
    new AbortController().signal, (usage) => reports.push(usage)));
  assert.deepEqual(reports, [undefined]);
});

test('accepts memory only when it cites an exact user message from the summarized batch', async () => {
  const settings = createProviderState().profiles.openai;
  settings.autoMemory = true;
  settings.apiKey = 'test-key';
  settings.model = 'test-model';
  const messages = memoryMessages();
  messages[0].content = 'I prefer concise answers.';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body));
    const request = JSON.parse(body.messages[1].content);
    const source = JSON.parse(request.newMessages.split('\n')[0]);
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ facts: [
        { kind: 'preference', text: 'The user prefers concise answers.', sourceIds: [source.id], quote: 'I prefer concise answers.' },
        { kind: 'fact', text: 'Unsupported claim.', sourceIds: [source.id], quote: 'The user lives on Mars.' },
      ] }) } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  try {
    const memory = await refreshConversationMemory(settings, messages, undefined, new AbortController().signal);
    assert.equal(memory?.facts.length, 1);
    assert.equal(memory?.facts[0].quote, 'I prefer concise answers.');
    assert.equal(memory?.summarizedThrough, 'user-11');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('resumes a partially summarized message from its saved offset after a failed request', async (context) => {
  const settings = { ...createProviderState().profiles.openai, autoMemory: true };
  const messages = memoryMessages();
  const ending = '更正：只支持离线使用。';
  messages[0].content = `${'这是较早的项目说明。'.repeat(1000)}sk-example-12345678900\n${ending}`;
  const segments: string[] = [];
  let failedSegment = '';
  let shouldFail = false;
  context.mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const request = JSON.parse(body.messages[1].content);
    const source = JSON.parse(request.newMessages.split('\n')[0]);
    assert.equal(source.id, messages[0].id);
    assert.doesNotMatch(source.text, /sk-example/);
    if (shouldFail) {
      failedSegment = source.text;
      return new Response(null, { status: 503 });
    }
    segments.push(source.text);
    const facts = source.text.includes(ending) ? [{ kind: 'decision', text: ending, quote: ending, sourceIds: [source.id] }] : [];
    return Response.json({ choices: [{ message: { content: JSON.stringify({ facts }) } }] });
  });

  const signal = new AbortController().signal;
  const initial = await refreshConversationMemory(settings, messages, undefined, signal);
  assert.equal(initial?.summarizedThrough, null);
  assert.deepEqual(initial?.partialMessage, { messageId: 'user-0', offset: segments[0].length });
  // Use the persisted representation for the retry and every later segment.
  let saved: ConversationMemory | undefined = JSON.parse(JSON.stringify(initial));
  shouldFail = true;
  await assert.rejects(refreshConversationMemory(settings, messages, saved, signal), /HTTP 503/);
  shouldFail = false;
  for (let attempt = 0; saved?.partialMessage && attempt < 8; attempt += 1) {
    saved = await refreshConversationMemory(settings, messages, saved, signal);
  }
  assert.equal(segments[1], failedSegment);
  const reconstructed = segments.reduce((previous, segment) => {
    const overlap = previous.slice(-600);
    assert.ok(segment.startsWith(overlap));
    return previous + segment.slice(overlap.length);
  }, '');
  assert.equal(reconstructed, redactSecrets(messages[0].content));
  assert.equal(saved?.partialMessage, undefined);
  assert.equal(saved?.facts[0].quote, ending);
  assert.ok(saved?.summarizedThrough);
});

test('keeps a quote across the split and deduplicates a fact from the overlap', async (context) => {
  const settings = { ...createProviderState().profiles.openai, autoMemory: true };
  const messages = memoryMessages();
  const duplicate = '仅供离线演示';
  const limit = '单次上限为 200 元，每月仅一次';
  const messageId = messages[0].id;
  messages[0].content = `${'前置说明。'.repeat(200)}${duplicate}。${limit}。`;
  const offset = messages[0].content.indexOf('元');
  const existing: ConversationMemory = {
    facts: [{ id: 'demo', kind: 'decision', text: duplicate, quote: duplicate, sourceIds: [messageId] }],
    summarizedThrough: null, updatedAt: 1, partialMessage: { messageId, offset },
  };
  context.mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const request = JSON.parse(body.messages[1].content);
    const source = JSON.parse(request.newMessages.split('\n')[0]);
    assert.ok(source.text.includes(limit));
    return Response.json({ choices: [{ message: { content: JSON.stringify({ facts: [
      { kind: 'decision', text: duplicate, quote: duplicate, sourceIds: [messageId] },
      { kind: 'fact', text: limit, quote: limit, sourceIds: [messageId] },
    ] }) } }] });
  });
  const updated = await refreshConversationMemory(settings, messages, existing, new AbortController().signal);
  assert.deepEqual(updated?.facts.map(({ quote }) => quote), [duplicate, limit]);
  assert.equal(updated?.facts[0].id, 'demo');
  assert.equal(updated?.partialMessage, undefined);
});

for (const cause of ['cancel', 'timeout'] as const) {
  test(`keeps ${cause} active while reading the memory response body`, { timeout: 2000 }, async (context) => {
    const settings = { ...createProviderState().profiles.openai, autoMemory: true };
    const controller = new AbortController();
    if (cause === 'timeout') context.mock.timers.enable({ apis: ['setTimeout'] });
    const { promise: reading, resolve: startReading } = Promise.withResolvers<AbortSignal>();
    context.mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
      const signal = init?.signal;
      assert.ok(signal);
      const response = new Response();
      response.json = () => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        startReading(signal);
      });
      return response;
    });
    const update = refreshConversationMemory(settings, memoryMessages(), undefined, controller.signal);
    const signal = await reading;
    if (cause === 'timeout') context.mock.timers.tick(30_000);
    else controller.abort();
    assert.equal(signal.aborted, true);
    await assert.rejects(update, { name: 'AbortError' });
  });
}
