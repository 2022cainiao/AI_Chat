import { conversationKey, HISTORY_INDEX_KEY, parseStoredConversation, writeReadableHistoryRecord } from './history-records';
import type { ChatHistory } from '../types';

const PENDING_RENAME_KEY = 'ai-chat.history.rename.v1';
export const MAX_CONVERSATION_TITLE_LENGTH = 100;

type Store = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

export class HistoryRenameRecoveryError extends Error {}

export async function recoverPendingRename(store: Store, history: ChatHistory): Promise<void> {
  const id = await store.getItem(PENDING_RENAME_KEY);
  if (id === null) return;
  const summary = history.conversations.find((item) => item.id === id);
  if (summary) {
    const key = conversationKey(id);
    const raw = await store.getItem(key);
    if (raw === null) {
      throw new HistoryRenameRecoveryError('无法读取待修复的会话。');
    }
    const conversation = parseStoredConversation(JSON.parse(raw), id);
    // The persisted index determines which title was committed before interruption.
    if (conversation.title !== summary.title) {
      await writeReadableHistoryRecord(store, key, JSON.stringify({ ...conversation, title: summary.title }));
    }
  }
  await store.removeItem(PENDING_RENAME_KEY);
}

export async function writeConversationTitle(store: Store, history: ChatHistory, id: string, input: string): Promise<ChatHistory> {
  const title = input.trim();
  if (!title || title.length > MAX_CONVERSATION_TITLE_LENGTH) {
    throw new Error(`标题需为 1 至 ${MAX_CONVERSATION_TITLE_LENGTH} 个字符。`);
  }
  const summary = history.conversations.find((item) => item.id === id);
  if (!summary) throw new Error('找不到这段对话。');
  try {
    await recoverPendingRename(store, history);
  } catch (cause) {
    throw new HistoryRenameRecoveryError('无法完成上次的标题修复，已暂停历史修改。请重启应用后重试。', { cause });
  }
  if (summary.title === title) return history;

  const key = conversationKey(id);
  const raw = await store.getItem(key);
  if (raw === null) throw new Error('无法读取这段对话。');
  const conversation = parseStoredConversation(JSON.parse(raw), id);
  const indexRaw = await store.getItem(HISTORY_INDEX_KEY);
  if (indexRaw === null) throw new Error('无法读取聊天索引。');
  const next = {
    ...history,
    conversations: history.conversations.map((item) => item.id === id ? { ...item, title } : item),
  };
  let writingConversation = false;
  let publishingIndex = false;
  try {
    await writeReadableHistoryRecord(store, PENDING_RENAME_KEY, id);
    writingConversation = true;
    await writeReadableHistoryRecord(store, key, JSON.stringify({ ...conversation, title }));
    publishingIndex = true;
    await writeReadableHistoryRecord(store, HISTORY_INDEX_KEY, JSON.stringify(next));
  } catch (error) {
    try {
      if (publishingIndex) await writeReadableHistoryRecord(store, HISTORY_INDEX_KEY, indexRaw);
      if (writingConversation) await writeReadableHistoryRecord(store, key, raw);
      await store.removeItem(PENDING_RENAME_KEY);
    } catch (cause) {
      throw new HistoryRenameRecoveryError('无法确认标题保存结果，已暂停历史修改。请重启应用后重试。', { cause });
    }
    throw new Error('标题保存失败，请检查手机存储空间后重试。', { cause: error });
  }
  await store.removeItem(PENDING_RENAME_KEY).catch(() => undefined);
  return next;
}
