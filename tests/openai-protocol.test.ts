import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildChatCompletionsUrl,
  buildModelsUrl,
  createEventStreamParser,
  parseModelDetails,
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

test('parses SSE events split across arbitrary CRLF boundaries and flushes the final event', () => {
  const received: string[] = [];
  const parser = createEventStreamParser((value) => received.push(value));
  parser.push('data: first\r');
  parser.push('\n\r\ndata: second\n\n');
  parser.push('data: last');
  parser.finish();
  assert.deepEqual(received, ['first', 'second', 'last']);
});
