import assert from 'node:assert/strict';
import test from 'node:test';

import { conversationKey, createHistoryWriteQueue, HISTORY_INDEX_KEY, readOrMigrateHistory } from '../src/lib/history-records';
import { recoverPendingRename, writeConversationTitle } from '../src/lib/history-rename';
import { normalizeHistoryQuery, searchHistoryMessages } from '../src/lib/history-search';
import type { ChatHistory, Conversation } from '../src/types';

const conversation: Conversation = {
  id: 'budget', title: '预算', updatedAt: 1,
  messages: [{ id: '1', content: '附件 ＡＢＣ－１２３', role: 'user', status: 'complete' }],
};
const history: ChatHistory = {
  version: 2, activeId: conversation.id,
  conversations: [{ id: conversation.id, title: conversation.title, updatedAt: 1, messageCount: 1, backupSource: { digest: 'digest', index: 0 } }],
};
const key = conversationKey(conversation.id);
const marker = 'ai-chat.history.rename.v1';

function setupStore() {
  const data = new Map([[key, JSON.stringify(conversation)], [HISTORY_INDEX_KEY, JSON.stringify(history)]]);
  let failKey: string | undefined;
  const store = {
    async getItem(key: string) { return data.get(key) ?? null; },
    async setItem(key: string, value: string) {
      data.set(key, value);
      if (key === failKey) {
        failKey = undefined;
        throw new Error('模拟存储写入失败');
      }
    },
    async removeItem(key: string) { data.delete(key); },
  };
  return { store, data, failNextWrite(key: string) { failKey = key; } };
}

test('matches message text without case or width differences and reports unavailable conversations', async () => {
  assert.equal(normalizeHistoryQuery('  ＡＢＣ－１２３ '), 'abc-123');
  const summaries = [...history.conversations, { id: 'missing', title: '其他对话', updatedAt: 2, messageCount: 2 }];
  const load = async (id: string) => id === conversation.id ? conversation : null;
  const result = await searchHistoryMessages(summaries, 'abc-123', load, new AbortController().signal);
  assert.deepEqual([...result.ids], [conversation.id]);
  assert.equal(result.unreadable, 1);
});

test('stops reading conversations when the search is cancelled', async () => {
  const controller = new AbortController();
  let reads = 0;
  const pending = searchHistoryMessages([...history.conversations, ...history.conversations], '附件', async () => {
    reads++;
    controller.abort();
    return conversation;
  }, controller.signal);
  await assert.rejects(pending, /取消/);
  assert.equal(reads, 1);
});

test('writes the title to both records without changing conversation content or sort date', async () => {
  const { data, store } = setupStore();
  const result = await writeConversationTitle(store, history, conversation.id, '  年度预算  ');
  assert.deepEqual(JSON.parse(data.get(key)!), { ...conversation, title: '年度预算' });
  assert.deepEqual(result.conversations[0], { ...history.conversations[0], title: '年度预算' });
  assert.deepEqual(JSON.parse(data.get(HISTORY_INDEX_KEY)!), result);
  assert.equal(data.has(marker), false);
});

test('preserves the old title after a write failure and reconciles interrupted renames', async () => {
  const { data, store, failNextWrite } = setupStore();
  for (const failure of [key, HISTORY_INDEX_KEY]) {
    failNextWrite(failure);
    await assert.rejects(writeConversationTitle(store, history, conversation.id, '新标题'), /保存失败/);
    assert.equal(JSON.parse(data.get(key)!).title, conversation.title);
    assert.equal(data.get(HISTORY_INDEX_KEY), JSON.stringify(history));
    assert.equal(data.has(marker), false);
  }

  data.set(marker, conversation.id);
  data.set(key, JSON.stringify({ ...conversation, title: '尚未写入索引' }));
  await recoverPendingRename(store, history);
  assert.equal(JSON.parse(data.get(key)!).title, conversation.title);
  assert.equal(data.has(marker), false);

  data.set(key, '{broken');
  await assert.rejects(writeConversationTitle(store, history, conversation.id, '新标题'));
  assert.equal(data.get(key), '{broken');
});

test('keeps legacy data readable after interrupted migration and retries without duplicates', async () => {
  const { data, store, failNextWrite } = setupStore();
  data.clear();
  const legacyKey = 'ai-chat.history.v1';
  const lastReply = { id: '2', content: '已收到的部分', role: 'assistant', status: 'streaming' };
  const legacy = JSON.stringify({ version: 1, activeId: conversation.id, conversations: [
    { ...conversation, messages: [...conversation.messages, lastReply] },
  ] });
  data.set(legacyKey, legacy);
  for (const failure of [key, HISTORY_INDEX_KEY]) {
    failNextWrite(failure);
    await assert.rejects(readOrMigrateHistory(store), /模拟存储写入失败/);
    assert.equal(data.get(legacyKey), legacy);
    assert.equal(data.has(HISTORY_INDEX_KEY), false);
  }
  data.set('ai-chat.history.migration.v1', '1');
  data.set(HISTORY_INDEX_KEY, '{interrupted');
  const migrated = await readOrMigrateHistory(store);
  assert.equal(migrated.activeId, conversation.id);
  assert.equal(migrated.conversations.length, 1);
  assert.equal(migrated.conversations[0].messageCount, 2);
  assert.equal(JSON.parse(data.get(key)!).messages[1].status, 'cancelled');
  assert.equal(JSON.parse(data.get(key)!).messages[1].content, lastReply.content);
  assert.deepEqual(await readOrMigrateHistory(store), migrated);
  assert.equal(data.has(legacyKey), false);
});

test('preserves malformed or unsupported indexes instead of falling back to empty or legacy history', async () => {
  const { data, store } = setupStore();
  for (const invalid of ['', '{broken', '{"version":9}', JSON.stringify({ ...history, activeId: 'unknown' })]) {
    data.set(HISTORY_INDEX_KEY, invalid);
    const original = new Map(data);
    await assert.rejects(readOrMigrateHistory(store));
    assert.deepEqual(data, original);
  }
});

test('serializes consecutive writes and allows new writes after a failed write', async () => {
  const enqueue = createHistoryWriteQueue();
  const order: string[] = [];
  const first = enqueue(async () => {
    order.push('first body');
    await Promise.resolve();
    order.push('first index');
    throw new Error('index write failed');
  });
  const second = enqueue(async () => { order.push('second body'); order.push('second index'); });
  await assert.rejects(first, /write failed/);
  await second;
  assert.deepEqual(order, ['first body', 'first index', 'second body', 'second index']);
});
