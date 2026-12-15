import type { ChatHistory, ChatMessage, Conversation, ConversationSummary } from '../types';
import { isWebSearch } from './web-search';
import { isQuestionMode } from './question-modes';
import { isModelSelection } from './providers';
import { validTurnDetails } from './chat-turns';
import { validAdditionalImages, validTextAttachment } from './attachments';

export const HISTORY_INDEX_KEY = 'ai-chat.history.index.v2';
const LEGACY_HISTORY_KEY = 'ai-chat.history.v1';
const PENDING_MIGRATION_KEY = 'ai-chat.history.migration.v1';

export function conversationKey(id: string): string {
  return `ai-chat.conversation.v2.${encodeURIComponent(id)}`;
}

type Store = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

export function createHistoryWriteQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return function enqueue<T>(write: () => Promise<T>): Promise<T> {
    const next = tail.catch(() => undefined).then(write);
    tail = next;
    return next;
  };
}

function validId(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    encodeURIComponent(value);
    return true;
  } catch {
    return false;
  }
}

function validateHistoryItems<T extends { id: string }>(items: T[], activeId: string | null): void {
  const ids = new Set(items.map((item) => item.id));
  if (ids.size !== items.length || (activeId !== null && !ids.has(activeId))) {
    throw new Error('聊天索引包含重复或无效的会话引用。');
  }
}

export function parseStoredConversation(value: unknown, expectedId?: string): Conversation {
  const record = value as Conversation | null;
  if (!record || !validId(record.id) || (expectedId !== undefined && expectedId !== record.id) ||
    typeof record.title !== 'string' || !Number.isFinite(record.updatedAt) || !Array.isArray(record.messages) ||
    (record.modelSelection !== undefined && !isModelSelection(record.modelSelection))) {
    throw new Error('这段聊天记录格式异常，已停止加载以保护本地数据。');
  }
  const byId = new Map<string, ChatMessage>();
  if (record.fork !== undefined && (!record.fork || !validId(record.fork.parentId) || record.fork.parentId === record.id ||
    !record.messages.some((item) => item?.role === 'user' && item.id === record.fork?.questionId))) {
    throw new Error('这段对话的分支记录无效。');
  }
  for (const message of record.messages) {
    if (!message || !validId(message.id) || byId.has(message.id) || !validTurnDetails(message, byId) ||
      (message.role !== 'user' && message.role !== 'assistant') || typeof message.content !== 'string' ||
      !['complete', 'streaming', 'error', 'cancelled'].includes(message.status) ||
      (message.error !== undefined && typeof message.error !== 'string') ||
      (message.questionMode !== undefined && (message.role !== 'user' || !isQuestionMode(message.questionMode))) ||
      (message.webSearch !== undefined && (message.role !== 'assistant' || !isWebSearch(message.webSearch, message.content.length))) ||
      !validAdditionalImages(message) || (message.file !== undefined && (message.role !== 'user' || !validTextAttachment(message.file))) ||
      (message.image != null && (typeof message.image.uri !== 'string' || !message.image.uri))) {
      throw new Error('聊天消息格式异常，已停止加载以保护本地数据。');
    }
    byId.set(message.id, message);
  }
  return record;
}

export function normalizeInterruptedMessages(conversation: Conversation): Conversation {
  if (!conversation.messages.some((message) => message.status === 'streaming')) return conversation;
  return {
    ...conversation,
    messages: conversation.messages.map((message) => {
      if (message.status !== 'streaming') return message;
      const interruptedRelay = message.webSearch?.channel === 'relay' &&
        message.webSearch.status === 'pending' && message.content.trim().length > 0;
      return {
        ...message, status: 'cancelled',
        error: interruptedRelay ? '上次联网回复已中断，已保存的片段未经核实，可以重试。' : '上次回复已中断，可以重试。',
      };
    }),
  };
}

function validateSummary(item: ConversationSummary): boolean {
  return !!item && validId(item.id) && typeof item.title === 'string' && Number.isFinite(item.updatedAt) &&
    Number.isSafeInteger(item.messageCount) && item.messageCount >= 0 &&
    (item.fork === undefined || Boolean(item.fork && validId(item.fork.parentId) && validId(item.fork.questionId) && item.id !== item.fork.parentId));
}

export async function writeReadableHistoryRecord(store: Pick<Store, 'getItem' | 'setItem'>, key: string, value: string): Promise<void> {
  await store.setItem(key, value);
  // A native store can accept a value that exceeds its read window.
  if (await store.getItem(key) !== value) throw new Error('聊天记录读回校验失败。');
}

async function recoverInterruptedMigration(store: Store): Promise<void> {
  const pending = await store.getItem(PENDING_MIGRATION_KEY);
  if (pending === null) return;
  if (pending !== '1') throw new Error('聊天迁移进度格式异常。');
  // A migration can start only while the v2 index is absent and the v1 source is intact.
  if (await store.getItem(LEGACY_HISTORY_KEY) !== null) await store.removeItem(HISTORY_INDEX_KEY);
  await store.removeItem(PENDING_MIGRATION_KEY);
}

export async function readOrMigrateHistory(store: Store): Promise<ChatHistory> {
  await recoverInterruptedMigration(store);
  const saved = await store.getItem(HISTORY_INDEX_KEY);
  if (saved !== null) {
    const index: ChatHistory | null = JSON.parse(saved);
    if (!index || index.version !== 2 || !Array.isArray(index.conversations) || !index.conversations.every(validateSummary)) {
      throw new Error('聊天索引格式暂不支持。');
    }
    validateHistoryItems(index.conversations, index.activeId);
    return index;
  }

  const legacySaved = await store.getItem(LEGACY_HISTORY_KEY);
  if (legacySaved === null) return { version: 2, activeId: null, conversations: [] };
  const legacy = JSON.parse(legacySaved) as { version?: number; activeId?: string | null; conversations?: unknown[] } | null;
  if (!legacy || legacy.version !== 1 || !Array.isArray(legacy.conversations)) throw new Error('聊天记录格式暂不支持。');
  const conversations = legacy.conversations.map((item) => normalizeInterruptedMessages(parseStoredConversation(item)));
  const activeId = legacy.activeId ?? null;
  validateHistoryItems(conversations, activeId);
  const next: ChatHistory = {
    version: 2, activeId,
    conversations: conversations.map(({ id, title, updatedAt, messages }) => ({ id, title, updatedAt, messageCount: messages.length })),
  };
  await writeReadableHistoryRecord(store, PENDING_MIGRATION_KEY, '1');
  for (const conversation of conversations) {
    await writeReadableHistoryRecord(store, conversationKey(conversation.id), JSON.stringify(conversation));
  }
  try {
    await writeReadableHistoryRecord(store, HISTORY_INDEX_KEY, JSON.stringify(next));
  } catch (error) {
    await store.removeItem(HISTORY_INDEX_KEY).catch(() => undefined);
    throw error;
  }
  await store.removeItem(PENDING_MIGRATION_KEY);
  await store.removeItem(LEGACY_HISTORY_KEY).catch(() => undefined);
  return next;
}
