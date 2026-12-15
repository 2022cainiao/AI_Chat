import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { PENDING_CREATION_KEY, recoverPendingCreation, snapshotForSave, startReplyAutosave, writeActiveConversation } from '../src/lib/history-autosave';
import { androidHistoryStore } from '../src/lib/android-history';
import { conversationKey, createHistoryWriteQueue, HISTORY_INDEX_KEY, normalizeInterruptedMessages, parseStoredConversation, readOrMigrateHistory } from '../src/lib/history-records';
import { deleteConversationRecords } from '../src/lib/history-delete';
import { prepareContext } from '../src/lib/context';
import { readWebSearchResponse } from '../src/lib/web-search';
import type { ChatHistory, Conversation } from '../src/types';
import { DEFAULT_SETTINGS } from '../src/types';

const summary = { id: 'chat-1', title: '问题', updatedAt: 1, messageCount: 2 };
const history: ChatHistory = { version: 2, activeId: summary.id, conversations: [summary] };
const conversation: Conversation = {
  id: summary.id, title: summary.title, updatedAt: summary.updatedAt,
  messages: [
    { id: 'q', role: 'user', content: '问题', status: 'complete' },
    { id: 'a', role: 'assistant', content: '已收到的部分', status: 'streaming' },
  ],
};

function memoryStore() {
  const data = new Map<string, string>();
  return {
    data,
    async getItem(key: string) { return data.get(key) ?? null; },
    async getAllKeys() { return [...data.keys()]; },
    async multiGet(keys: string[]): Promise<[string, string | null][]> {
      return keys.map((key) => [key, data.get(key) ?? null]);
    },
    async setItem(key: string, value: string) { data.set(key, value); },
    async removeItem(key: string) { data.delete(key); },
    async multiRemove(keys: string[]) { for (const key of keys) data.delete(key); },
    async multiSet(entries: [string, string][]) {
      for (const [key, value] of entries) data.set(key, value);
    },
  };
}

test('splits large Android conversations atomically and reads old, shortened and deleted records', async () => {
  const store = memoryStore();
  const key = conversationKey('会话:1');
  const otherKey = conversationKey('会话:1:0');
  const large = '字'.repeat(384 * 1024 - 1) + '🌙' + '文'.repeat(390 * 1024);
  const wrapped = androidHistoryStore(store);
  await store.setItem(key, 'old');
  assert.equal(await wrapped.getItem(key), 'old');
  await wrapped.multiSet([[key, large], [HISTORY_INDEX_KEY, 'new index'], [otherKey, 'separate']]);
  for (const value of store.data.values()) {
    assert.equal(Buffer.from(value).toString('utf8'), value);
    assert.ok(Buffer.byteLength(value) < 2 * 1024 * 1024);
  }
  const restarted = androidHistoryStore(store);
  assert.equal(await restarted.getItem(key), large);
  const failed = androidHistoryStore({ ...store, async multiSet() { throw new Error('storage full'); } });
  await assert.rejects(failed.multiSet([[key, large + '!'], [HISTORY_INDEX_KEY, 'failed']]), /storage full/);
  assert.equal(await restarted.getItem(key), large);
  assert.equal(await restarted.getItem(HISTORY_INDEX_KEY), 'new index');
  await restarted.setItem(key, 'short');
  assert.equal(await restarted.getItem(key), 'short');
  assert.equal(store.data.size, 3);
  await restarted.setItem(key, large);
  store.data.delete(`${key}:1`);
  await assert.rejects(restarted.getItem(key), /分段缺失/);
  await androidHistoryStore(store).multiRemove([key]);
  assert.deepEqual([...store.data.keys()].sort(), [HISTORY_INDEX_KEY, otherKey].sort());
});

test('recovers deferred relay text from a checkpoint before the final event without publishing it live', async () => {
  const live: Conversation = {
    ...conversation,
    messages: [conversation.messages[0], {
      id: 'a', role: 'assistant', status: 'streaming', content: '', webSearch: { status: 'pending' },
    }],
  };
  const store = memoryStore();
  const chunks = ['已收到', '部分回复'];
  const body = chunks.map((delta) => `data: ${JSON.stringify({ type: 'response.output_text.delta', delta })}\n\n`).join('');
  const response = new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  const enqueue = createHistoryWriteQueue();
  const saves: Promise<void>[] = [];
  await assert.rejects(readWebSearchResponse(response, {
    apiKey: '', signal: new AbortController().signal, deferTextUntilFinal: true,
    onDelta: () => assert.fail('relay text must stay hidden'),
    onDeferredText(content) {
      const snapshot = snapshotForSave(live, { conversationId: live.id, reply: { ...live.messages[1], content } });
      saves.push(enqueue(() => writeActiveConversation(store, snapshot, history, { atomicBatch: true, isNew: false })));
    },
    onResult() {
      assert.equal(saves.length, chunks.length);
    },
  }), /提前中断/);
  await Promise.all(saves);
  assert.equal(live.messages[1].content, '');
  const saved = JSON.parse(store.data.get(conversationKey(live.id))!);
  const recovered = normalizeInterruptedMessages(parseStoredConversation(saved, live.id));
  assert.equal(recovered.messages.length, 2);
  const partial = recovered.messages[1];
  assert.equal(partial.content, chunks.join(''));
  assert.equal(partial.status, 'cancelled');
  assert.match(partial.error!, /未经核实.*重试/);
  assert.deepEqual(partial.webSearch, { status: 'pending', channel: 'relay' });

  const followUp = { id: 'q2', role: 'user', content: '还有吗？', status: 'complete' } as const;
  const context = prepareContext([...recovered.messages, followUp], DEFAULT_SETTINGS);
  assert.deepEqual(context.messages.map(({ id }) => id), ['q', 'q2']);
  assert.equal(context.summary.omittedMessages, 1);

  const retry: Conversation = { ...recovered, messages: [live.messages[0], { ...partial, status: 'streaming', error: undefined }] };
  const next = snapshotForSave(retry, {
    conversationId: retry.id,
    reply: { ...live.messages[1], content: '本次重试的片段', model: 'new-model' },
  });
  const secondRecovery = normalizeInterruptedMessages(parseStoredConversation(next, live.id));
  assert.equal(secondRecovery.messages[1].content, '本次重试的片段');
  assert.equal(secondRecovery.messages[1].model, 'new-model');
  assert.equal(secondRecovery.messages[1].status, 'cancelled');
  assert.equal(retry.messages[1].content, chunks.join(''));
});

test('relay checkpoints cannot overwrite another conversation, a different reply, a retry or a final answer', () => {
  const deferred = { conversationId: conversation.id, reply: { ...conversation.messages[1], content: '暂存片段' } };
  const pending: Conversation = {
    ...conversation,
    messages: [conversation.messages[0], {
      id: 'a', role: 'assistant', status: 'streaming', content: '', webSearch: { status: 'pending' },
    }],
  };
  assert.equal(snapshotForSave(pending, { ...deferred, conversationId: 'other' }), pending);
  assert.equal(snapshotForSave(pending, { ...deferred, reply: { ...deferred.reply, id: 'other' } }), pending);
  assert.equal(snapshotForSave(pending, { ...deferred, reply: { ...deferred.reply, content: '  ' } }), pending);
  for (const status of ['streaming', 'complete'] as const) {
    const retained: Conversation = {
      ...conversation,
      messages: [conversation.messages[0], {
        ...conversation.messages[1], status, webSearch: {
          status: 'searched', citations: [{ title: '原来源', url: 'https://example.org/' }],
        },
      }],
    };
    assert.equal(snapshotForSave(retained, deferred), retained);
  }
});

test('saves the question immediately, checkpoints continuous output and flushes completion', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const saved: string[] = [];
  let text = '';
  const finish = startReplyAutosave(async () => { saved.push(text); }, assert.fail);
  await Promise.resolve();
  for (let i = 0; i < 102; i++) {
    text += '字';
    t.mock.timers.tick(50);
    await Promise.resolve();
  }
  finish();
  await Promise.resolve();
  t.mock.timers.tick(10_000);
  assert.deepEqual(saved, ['', '字'.repeat(100), '字'.repeat(102)]);
});

test('a slow failed checkpoint cannot rearm the timer or block the final queued save', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const enqueue = createHistoryWriteQueue();
  let failWrite!: (error: Error) => void;
  const slow = new Promise<void>((_, reject) => { failWrite = reject; });
  let errors = 0;
  let attempts = 0;
  const save = () => enqueue(async () => {
    attempts++;
    if (attempts === 2) await slow;
  });
  const finish = startReplyAutosave(save, () => { errors++; });
  await enqueue(async () => {});
  t.mock.timers.tick(5_000);
  await setImmediate();
  assert.equal(attempts, 2);
  t.mock.timers.tick(15_000);
  finish();
  failWrite(new Error('storage full'));
  await enqueue(async () => {});
  t.mock.timers.tick(15_000);
  await enqueue(async () => {});
  assert.equal(errors, 1);
  assert.equal(attempts, 3);
});

test('the batch contains the index and a recoverable interrupted conversation together', async () => {
  const batches: [string, string][][] = [];
  const store = memoryStore();
  await writeActiveConversation({
    ...store,
    async multiSet(entries) {
      batches.push(entries);
      await store.multiSet(entries);
    },
    async setItem() { assert.fail('unexpected separate write'); },
  }, conversation, history, { atomicBatch: true, isNew: true });
  assert.equal(batches.length, 1);
  const index = await readOrMigrateHistory(store);
  assert.deepEqual(index, history);
  assert.ok(index.activeId);
  const body = JSON.parse(store.data.get(conversationKey(index.activeId))!);
  const recovered = normalizeInterruptedMessages(parseStoredConversation(body, index.activeId));
  assert.equal(recovered.messages[0].content, '问题');
  assert.equal(recovered.messages[1].content, '已收到的部分');
  assert.equal(recovered.messages[1].status, 'cancelled');
});

test('a failed body write on a non-atomic store never publishes an index entry', async () => {
  const store = memoryStore();
  await assert.rejects(writeActiveConversation({
    ...store,
    async multiSet() { assert.fail('unexpected batch'); },
    async setItem(key, value) {
      if (key === conversationKey(conversation.id)) throw new Error('storage full');
      await store.setItem(key, value);
    },
  }, conversation, history, { atomicBatch: false, isNew: true }), /storage full/);
  assert.deepEqual([...store.data.keys()], [PENDING_CREATION_KEY]);
  const recovered = await recoverPendingCreation(store, await readOrMigrateHistory(store));
  assert.deepEqual(recovered.conversations, []);
  assert.equal(store.data.size, 0);
});

test('recovers a new body after an interrupted index write exactly once and respects deletion', async () => {
  for (const deleted of [false, true]) {
    const store = memoryStore();
    await assert.rejects(writeActiveConversation({
      ...store,
      async setItem(key, value) {
        if (key === HISTORY_INDEX_KEY) throw new Error('interrupted');
        await store.setItem(key, value);
      },
    }, conversation, history, { atomicBatch: false, isNew: true }), /interrupted/);
    if (deleted) {
      await deleteConversationRecords(store, history, new Set([conversation.id]), async () => conversation, async () => {});
    }
    const recovered = await recoverPendingCreation(store, await readOrMigrateHistory(store));
    assert.deepEqual(recovered, deleted ? { version: 2, activeId: null, conversations: [] } : history);
    assert.equal(store.data.has(PENDING_CREATION_KEY), false);
    assert.deepEqual(await recoverPendingCreation(store, await readOrMigrateHistory(store)), recovered);
  }
});
