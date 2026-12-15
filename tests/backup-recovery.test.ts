import assert from 'node:assert/strict';
import test from 'node:test';

import { BackupRecoveryError, recoverPendingBackup, writeRestoredBackup } from '../src/lib/backup-recovery';
import { conversationKey, HISTORY_INDEX_KEY } from '../src/lib/history-records';
import { draftStorageKey } from '../src/lib/chat-drafts';
import type { BackupImportItem } from '../src/lib/backup-format';
import type { ChatHistory } from '../src/types';

const PENDING_KEY = 'ai-chat.backup.pending.v1';
const BATCH = 'backup-batch';
const original = { id: 'original', title: '原对话', updatedAt: 1, messages: [] };
const history: ChatHistory = {
  version: 2, activeId: original.id,
  conversations: [{ id: original.id, title: original.title, updatedAt: 1, messageCount: 0 }],
};
const items: BackupImportItem[] = ['first', 'second'].map((id, index) => ({
  id, read: async () => ({ id, title: id, updatedAt: 2, messages: [] }), source: { digest: 'digest', index },
}));

function fixture() {
  const data = new Map([[HISTORY_INDEX_KEY, JSON.stringify(history)], [conversationKey(original.id), JSON.stringify(original)]]);
  const images = new Set<string>();
  const failedWrites = new Map<string, number>();
  const unreadable = new Set<string>();
  const store = {
    async getItem(key: string) {
      if (unreadable.has(key)) throw new Error('entry exceeds read window');
      return data.get(key) ?? null;
    },
    async setItem(key: string, value: string) {
      data.set(key, value);
      const failures = failedWrites.get(key) ?? 0;
      if (failures > 0) {
        failedWrites.set(key, failures - 1);
        throw new Error('storage full');
      }
    },
    async removeItem(key: string) { data.delete(key); },
    async multiRemove(keys: string[]) { for (const key of keys) data.delete(key); },
  };
  let failImage = '';
  async function prepare(conversation: { id: string }, batchId: string) {
    images.add(`${batchId}/${conversation.id}`);
    if (conversation.id === failImage) throw new Error('image write failed');
  }
  async function cleanup(batchId: string) {
    for (const path of images) {
      if (path.startsWith(`${batchId}/`)) images.delete(path);
    }
  }
  return { data, images, failedWrites, unreadable, store, prepare, cleanup, failImage(id: string) { failImage = id; } };
}

test('finishes pending deletion before reusing a backed-up conversation ID', async () => {
  const { data, store, prepare, cleanup } = fixture();
  data.set('ai-chat.history.delete.v1', JSON.stringify(['first', original.id]));
  data.set(draftStorageKey('first'), 'deleted draft');
  data.set(draftStorageKey(original.id), 'untouched');
  await writeRestoredBackup(store, history, items, BATCH, prepare, cleanup);
  assert.equal(data.has(draftStorageKey('first')), false);
  assert.equal(data.get(draftStorageKey(original.id)), 'untouched');
  assert.equal(data.has(conversationKey('first')), true);
});

test('cleans up partial image and conversation writes without changing existing history', async () => {
  const { data, images, failedWrites, store, prepare, cleanup, failImage } = fixture();
  const verifyRollback = () => {
    assert.equal(data.get(HISTORY_INDEX_KEY), JSON.stringify(history));
    assert.equal(data.get(conversationKey(original.id)), JSON.stringify(original));
    assert.equal(data.size, 2);
    assert.deepEqual([...images], []);
  };

  failImage('second');
  await assert.rejects(writeRestoredBackup(store, history, items, BATCH, prepare, cleanup), /image write failed/);
  verifyRollback();

  failImage('');
  failedWrites.set(conversationKey('second'), 1);
  await assert.rejects(writeRestoredBackup(store, history, items, BATCH, prepare, cleanup), /存储空间/);
  verifyRollback();

  failedWrites.set(HISTORY_INDEX_KEY, 1);
  await assert.rejects(writeRestoredBackup(store, history, items, BATCH, prepare, cleanup), /存储空间/);
  verifyRollback();

  const restored = await writeRestoredBackup(store, history, items, BATCH, prepare, cleanup);
  assert.deepEqual(restored.conversations.map((item) => item.id), ['first', 'second', 'original']);
  assert.deepEqual(restored.conversations[0].backupSource, items[0].source);
  assert.equal(restored.activeId, original.id);
  assert.equal(data.has(PENDING_KEY), false);
});

test('rolls back a conversation that was written but cannot be read back', async () => {
  const { data, images, unreadable, store, prepare, cleanup } = fixture();
  unreadable.add(conversationKey('second'));
  await assert.rejects(writeRestoredBackup(store, history, items, BATCH, prepare, cleanup), /单段对话大小/);
  assert.equal(data.get(HISTORY_INDEX_KEY), JSON.stringify(history));
  assert.equal(data.size, 2);
  assert.equal(images.size, 0);
});

test('retries interrupted cleanup on restart and keeps batches already published', async () => {
  const { data, images, store, prepare, cleanup } = fixture();
  const marker = JSON.stringify({ batchId: BATCH, ids: ['first', 'second'] });
  data.set(PENDING_KEY, marker);
  const first = await items[0].read();
  data.set(conversationKey('first'), JSON.stringify(first));
  await prepare(first, BATCH);
  await prepare(original, 'another-batch');

  await assert.rejects(recoverPendingBackup(store, history, async () => { throw new Error('transient cleanup failed'); }));
  assert.equal(data.get(PENDING_KEY), marker);
  await recoverPendingBackup(store, history, cleanup);
  assert.equal(data.has(conversationKey('first')), false);
  assert.equal(data.has(PENDING_KEY), false);
  assert.deepEqual([...images], ['another-batch/original']);

  const restored = await writeRestoredBackup(store, history, items, BATCH, prepare, cleanup);
  data.set(PENDING_KEY, marker);
  await recoverPendingBackup(store, restored, cleanup);
  assert.equal(data.has(PENDING_KEY), false);
  assert.equal(data.has(conversationKey('first')), true);
  assert.equal(images.has(`${BATCH}/first`), true);
});

test('keeps recovery metadata and files when index rollback is uncertain', async () => {
  const { data, images, failedWrites, store, prepare, cleanup } = fixture();
  failedWrites.set(HISTORY_INDEX_KEY, 2);
  await assert.rejects(writeRestoredBackup(store, history, items, BATCH, prepare, cleanup), BackupRecoveryError);
  assert.equal(data.has(PENDING_KEY), true);
  assert.equal(data.has(conversationKey('first')), true);
  assert.equal(images.has(`${BATCH}/first`), true);
  await recoverPendingBackup(store, history, cleanup);
  assert.equal(data.has(PENDING_KEY), false);
  assert.equal(data.has(conversationKey('first')), false);
});
