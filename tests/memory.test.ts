import assert from 'node:assert/strict';
import test from 'node:test';

import { refreshConversationMemory } from '../src/lib/memory';
import { createProviderState } from '../src/lib/providers';
import type { ChatMessage } from '../src/types';

test('accepts memory only when it cites an exact user message from the summarized batch', async () => {
  const settings = createProviderState().profiles.openai;
  settings.autoMemory = true;
  settings.apiKey = 'test-key';
  settings.model = 'test-model';
  const messages: ChatMessage[] = Array.from({ length: 24 }, (_, index) => ({
    id: `user-${index}`,
    role: 'user',
    content: index === 0 ? 'I prefer concise answers.' : `Unrelated note number ${index}.`,
    status: 'complete',
  }));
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
