import type { BackupImportItem } from './backup-format';
import type { ChatHistory, Conversation, ConversationSummary } from '../types';
import { conversationKey, HISTORY_INDEX_KEY, writeReadableHistoryRecord } from './history-records';
import { recoverPendingDeletion } from './history-delete';
const PENDING_BACKUP_KEY = 'ai-chat.backup.pending.v1';

type Store = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  multiRemove(keys: string[]): Promise<void>;
};

type PendingBackup = { batchId: string; ids: string[] };
type CleanupImages = (batchId: string) => Promise<void>;

export class BackupRecoveryError extends Error {}

async function writeReadableRecord(store: Store, key: string, value: string): Promise<void> {
  try {
    await writeReadableHistoryRecord(store, key, value);
  } catch (cause) {
    throw new Error('无法保存恢复记录，请检查手机存储空间和单段对话大小。', { cause });
  }
}

async function discardBackup(store: Store, pending: PendingBackup, cleanupImages: CleanupImages): Promise<void> {
  await store.multiRemove(pending.ids.map(conversationKey));
  await cleanupImages(pending.batchId);
  await store.removeItem(PENDING_BACKUP_KEY);
}

export async function recoverPendingBackup(store: Store, history: ChatHistory, cleanupImages: CleanupImages): Promise<void> {
  const saved = await store.getItem(PENDING_BACKUP_KEY);
  if (saved === null) return;
  const pending: PendingBackup = JSON.parse(saved);
  if (!pending || typeof pending.batchId !== 'string' || !/^[a-z0-9]+-[a-z0-9]+$/.test(pending.batchId) ||
    !Array.isArray(pending.ids) || pending.ids.length === 0 || pending.ids.some((id) => typeof id !== 'string' || !id) ||
    new Set(pending.ids).size !== pending.ids.length) {
    throw new BackupRecoveryError('恢复进度无法读取，请重启应用后检查历史记录。');
  }
  const ids = new Set(history.conversations.map((item) => item.id));
  // The index publishes the whole batch in one write. A subset can remain after later user deletions.
  if (pending.ids.some((id) => ids.has(id))) await store.removeItem(PENDING_BACKUP_KEY);
  else await discardBackup(store, pending, cleanupImages);
}

export async function writeRestoredBackup(
  store: Store,
  history: ChatHistory,
  items: BackupImportItem[],
  batchId: string,
  prepareConversation: (conversation: Conversation, batchId: string) => Promise<void>,
  cleanupImages: CleanupImages,
): Promise<ChatHistory> {
  await recoverPendingBackup(store, history, cleanupImages);
  // A restored conversation can reuse a deleted ID. Finish removing its old draft first.
  await recoverPendingDeletion(store, history);
  const pending = { batchId, ids: items.map(({ id }) => id) };
  const existingIds = new Set(history.conversations.map((item) => item.id));
  if (pending.ids.some((id) => existingIds.has(id)) || new Set(pending.ids).size !== pending.ids.length) {
    throw new Error('备份会话 ID 冲突，未写入本机历史。');
  }

  const previousIndex = await store.getItem(HISTORY_INDEX_KEY);
  try {
    await writeReadableRecord(store, PENDING_BACKUP_KEY, JSON.stringify(pending));
  } catch (error) {
    try {
      await store.removeItem(PENDING_BACKUP_KEY);
    } catch (cause) {
      throw new BackupRecoveryError('无法清理恢复进度，请释放存储空间并重启应用。', { cause });
    }
    throw error;
  }
  const restored: ConversationSummary[] = [];
  let publishing = false;
  let next: ChatHistory;
  try {
    for (const item of items) {
      const conversation = await item.read();
      if (conversation.id !== item.id) throw new Error('恢复时会话 ID 发生变化。');
      await prepareConversation(conversation, batchId);
      const { id, title, updatedAt, messages } = conversation;
      await writeReadableRecord(store, conversationKey(id), JSON.stringify(conversation));
      restored.push({ id, title, updatedAt, messageCount: messages.length, backupSource: item.source,
        ...(conversation.fork ? { fork: conversation.fork } : {}) });
    }
    next = { ...history, conversations: [...restored, ...history.conversations] };
    publishing = true;
    await writeReadableRecord(store, HISTORY_INDEX_KEY, JSON.stringify(next));
  } catch (error) {
    if (publishing) {
      try {
        // Some stores update an in-memory index before reporting a disk write failure.
        if (previousIndex === null) await store.removeItem(HISTORY_INDEX_KEY);
        else await store.setItem(HISTORY_INDEX_KEY, previousIndex);
      } catch (cause) {
        throw new BackupRecoveryError('无法确认恢复结果，已暂停历史修改。请重启应用后检查历史。', { cause });
      }
    }
    try {
      await discardBackup(store, pending, cleanupImages);
    } catch (cause) {
      throw new BackupRecoveryError('恢复失败，清理将在下次启动时重试。请释放存储空间并重启应用。', { cause });
    }
    throw error;
  }
  await store.removeItem(PENDING_BACKUP_KEY).catch(() => undefined);
  return next;
}
