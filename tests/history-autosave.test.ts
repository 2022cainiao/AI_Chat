import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { PENDING_CREATION_KEY, recoverPendingCreation, startReplyAutosave, writeActiveConversation } from '../src/lib/history-autosave';
import { conversationKey, createHistoryWriteQueue, HISTORY_INDEX_KEY, normalizeInterruptedMessages, parseStoredConversation, readOrMigrateHistory } from '../src/lib/history-records';
import { deleteConversationRecords } from '../src/lib/history-delete';
import type { ChatHistory, Conversation } from '../src/types';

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
    async setItem(key: string, value: string) { data.set(key, value); },
    async removeItem(key: string) { data.delete(key); },
    async multiRemove(keys: string[]) { for (const key of keys) data.delete(key); },
    async multiSet(entries: [string, string][]) {
      for (const [key, value] of entries) data.set(key, value);
    },
  };
}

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
