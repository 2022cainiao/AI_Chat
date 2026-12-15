import assert from 'node:assert/strict';
import test from 'node:test';

import { deleteConversationRecords, recoverPendingDeletion } from '../src/lib/history-delete';
import { draftStorageKey } from '../src/lib/chat-drafts';
import type { ChatDraftStore } from '../src/lib/chat-drafts';
import { conversationKey, createHistoryWriteQueue, HISTORY_INDEX_KEY, readOrMigrateHistory } from '../src/lib/history-records';
import { recoverPendingRename, writeConversationTitle } from '../src/lib/history-rename';
import { normalizeHistoryQuery, searchHistoryMessages } from '../src/lib/history-search';
import type { ChatHistory, Conversation, ImageAttachment } from '../src/types';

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
    async multiRemove(keys: string[]) { for (const key of keys) data.delete(key); },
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

test('returns one result per message, latest first, with a snippet from the matching attachment', async () => {
  const original = conversation.messages[0];
  const messages = [
    original,
    { ...original, id: '2', content: '', file: { name: 'ABC-123.csv', text: 'abc-123' } },
    { ...original, id: '3', content: '总结', file: { name: 'notes.md', text: '段落'.repeat(40) + '\nＡＢＣ－１２３\n结尾' } },
  ];
  const result = await searchHistoryMessages(history.conversations, ' AbC-123 ', async () => ({ ...conversation, messages }), new AbortController().signal);
  const match = result.matches.get(conversation.id);
  assert.deepEqual(match?.messageIds, ['3', '2', '1']);
  assert.match(match!.snippet, /^….* ABC-123 结尾$/);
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

const deletionMarker = 'ai-chat.history.delete.v1';

function setupDeletion() {
  const { store, data, failNextWrite } = setupStore();
  const shared: ImageAttachment = { id: 'shared', uri: 'file:///shared.jpg', width: 20, height: 20, mimeType: 'image/jpeg' };
  const exclusive = { ...shared, id: 'exclusive', uri: 'file:///exclusive.jpg' };
  const active = { ...conversation, messages: [{ ...conversation.messages[0], image: exclusive }] };
  const second = { ...conversation, id: 'second', messages: [{ ...conversation.messages[0], image: exclusive }] };
  const kept = { ...conversation, id: 'kept', messages: [{ ...conversation.messages[0], image: shared }] };
  const sharedMessage = { ...conversation.messages[0], id: 'shared-message', image: shared };
  const fixture: ChatHistory = {
    ...history,
    conversations: [
      { ...history.conversations[0], messageCount: 2 },
      { id: second.id, title: second.title, updatedAt: second.updatedAt, messageCount: 1 },
      { id: kept.id, title: kept.title, updatedAt: kept.updatedAt, messageCount: 1 },
    ],
  };
  data.set(key, JSON.stringify({ ...active, messages: [...active.messages, sharedMessage] }));
  data.set(conversationKey(second.id), JSON.stringify(second));
  data.set(conversationKey(kept.id), JSON.stringify(kept));
  data.set(HISTORY_INDEX_KEY, JSON.stringify(fixture));
  const reads: string[] = [];
  const removedImages: string[] = [];
  const load = async (id: string) => {
    reads.push(id);
    const raw = await store.getItem(conversationKey(id));
    return raw === null ? null : JSON.parse(raw) as Conversation;
  };
  const removeImage = async (image: ImageAttachment) => { removedImages.push(image.uri); };
  const selected = new Set([active.id, second.id]);
  return { store, data, failNextWrite, fixture, active, second, kept, exclusive, reads, removedImages, load, removeImage, selected };
}

test('deletes the selected batch, clears the active ID and keeps shared images', async () => {
  const { store, data, fixture, active, second, kept, exclusive, reads, removedImages, load, removeImage, selected } = setupDeletion();
  const unsavedImage = { ...exclusive, id: 'unsaved', uri: 'file:///unsaved.jpg' };
  const unsavedActive = { ...active, messages: [{ ...active.messages[0], image: unsavedImage }] };
  const result = await deleteConversationRecords(store, fixture, selected, load, removeImage, unsavedActive);

  assert.equal(result.cleanupPending, false);
  assert.equal(result.history.activeId, null);
  assert.deepEqual(result.history.conversations, [fixture.conversations[2]]);
  assert.deepEqual(JSON.parse(data.get(HISTORY_INDEX_KEY)!), result.history);
  assert.equal(data.has(key), false);
  assert.equal(data.has(conversationKey(second.id)), false);
  assert.equal(data.has(conversationKey(kept.id)), true);
  assert.equal(data.has(deletionMarker), false);
  assert.deepEqual(reads, [active.id, second.id, kept.id]);
  assert.deepEqual(removedImages, [unsavedImage.uri, exclusive.uri]);
});

test('removes only the selected drafts and protects references in second photos and other drafts', async () => {
  const { store, data, fixture, active, kept, exclusive, removedImages, load, removeImage, selected } = setupDeletion();
  const other = { ...exclusive, id: 'other', uri: 'file:///other.jpg' };
  const unused = { ...exclusive, id: 'unused', uri: 'file:///unused.jpg' };
  const drafts: ChatDraftStore = new Map([
    [active.id, { text: '', image: other, additionalImages: [unused] }],
    [null, { text: '', image: other }],
    [kept.id, { text: 'keep' }],
  ]);
  for (const [id, draft] of drafts) data.set(draftStorageKey(id), JSON.stringify(draft));
  data.set(conversationKey(kept.id), JSON.stringify({
    ...kept, messages: [{ ...kept.messages[0], additionalImages: [exclusive] }],
  }));
  const result = await deleteConversationRecords(store, fixture, selected, load, removeImage, active, drafts);
  assert.equal(result.cleanupPending, false);
  assert.equal(data.has(draftStorageKey(active.id)), false);
  assert.equal(data.has(draftStorageKey(null)), true);
  assert.equal(data.has(draftStorageKey(kept.id)), true);
  assert.deepEqual(removedImages, [unused.uri]);
});

test('keeps all records and images if publishing the deletion fails', async () => {
  const { store, data, failNextWrite, fixture, reads, removedImages, load, removeImage, selected } = setupDeletion();
  const original = new Map(data);
  failNextWrite(HISTORY_INDEX_KEY);
  await assert.rejects(deleteConversationRecords(store, fixture, selected, load, removeImage), /删除失败/);
  assert.deepEqual(data, original);
  assert.deepEqual(reads, []);
  assert.deepEqual(removedImages, []);
});

test('retries unfinished body cleanup without deleting conversations that are still indexed', async () => {
  const { store, data, fixture, active, second, load, removeImage, selected } = setupDeletion();
  data.set(deletionMarker, JSON.stringify([...selected]));
  await recoverPendingDeletion(store, fixture);
  assert.equal(data.has(key), true);
  assert.equal(data.has(conversationKey(second.id)), true);
  assert.equal(data.has(deletionMarker), false);

  const failingStore = { ...store, async multiRemove(keys: string[]) {
    await store.removeItem(keys[0]);
    throw new Error('正文清理中断');
  } };
  const result = await deleteConversationRecords(failingStore, fixture, selected, load, removeImage);
  assert.equal(result.cleanupPending, true);
  assert.equal(result.history.activeId, null);
  assert.equal(data.has(conversationKey(active.id)), false);
  assert.equal(data.has(conversationKey(second.id)), true);
  assert.equal(data.has(deletionMarker), true);

  await recoverPendingDeletion(store, await readOrMigrateHistory(store));
  assert.equal(data.has(conversationKey(second.id)), false);
  assert.equal(data.has(deletionMarker), false);
});

test('retains candidate images when a remaining conversation cannot be read', async () => {
  const { store, data, fixture, kept, active, second, exclusive, reads, removedImages, load, removeImage } = setupDeletion();
  const unverifiedImage = { ...exclusive, id: 'unverified', uri: 'file:///unverified.jpg' };
  data.set(conversationKey(second.id), JSON.stringify({ ...second, messages: [{ ...second.messages[0], image: unverifiedImage }] }));
  data.delete(conversationKey(kept.id));
  const result = await deleteConversationRecords(store, fixture, new Set([second.id]), load, removeImage);
  assert.equal(result.cleanupPending, true);
  assert.equal(result.history.activeId, active.id);
  assert.deepEqual(reads, [second.id, active.id, kept.id]);
  assert.deepEqual(removedImages, []);
});
