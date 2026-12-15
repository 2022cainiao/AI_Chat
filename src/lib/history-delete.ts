import type { ChatHistory, Conversation, ImageAttachment } from '../types';
import { messageImages } from './attachments';
import { draftStorageKey } from './chat-drafts';
import type { ChatDraftStore } from './chat-drafts';
import { conversationKey, HISTORY_INDEX_KEY, writeReadableHistoryRecord } from './history-records';

const PENDING_DELETION_KEY = 'ai-chat.history.delete.v1';

type Store = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  multiRemove(keys: string[]): Promise<void>;
};

type LoadConversation = (id: string) => Promise<Conversation | null>;

export class HistoryDeletionRecoveryError extends Error {}

export async function findHistoryImageReferences(
  history: ChatHistory, candidates: ReadonlySet<string>, loadConversation: LoadConversation, activeImages: ReadonlySet<string> = new Set(),
): Promise<Set<string>> {
  const referenced = new Set([...activeImages].filter((uri) => candidates.has(uri)));
  for (const summary of history.conversations) {
    if (referenced.size === candidates.size) break;
    const conversation = await loadConversation(summary.id);
    if (!conversation) throw new Error('有历史对话记录缺失，已跳过图片清理。');
    for (const image of conversation.messages.flatMap(messageImages)) {
      if (candidates.has(image.uri)) referenced.add(image.uri);
    }
  }
  return referenced;
}

export async function recoverPendingDeletion(store: Store, history: ChatHistory): Promise<void> {
  const raw = await store.getItem(PENDING_DELETION_KEY);
  if (raw === null) return;
  const ids: unknown = JSON.parse(raw);
  if (!Array.isArray(ids) || !ids.every((id): id is string => typeof id === 'string' && Boolean(id.trim()))) {
    throw new Error('待清理对话记录格式异常。');
  }
  const kept = new Set(history.conversations.map(({ id }) => id));
  // If the index write was interrupted, indexed conversations still belong to the user.
  const keys = [...new Set(ids)].filter((id) => !kept.has(id)).flatMap((id) => [conversationKey(id), draftStorageKey(id)]);
  if (keys.length > 0) await store.multiRemove(keys);
  await store.removeItem(PENDING_DELETION_KEY);
}

async function writeConversationDeletion(store: Store, history: ChatHistory, ids: ReadonlySet<string>): Promise<ChatHistory> {
  await recoverPendingDeletion(store, history).catch((cause: unknown) => {
    throw new Error('上次删除的正文仍待清理，请重启应用后重试。', { cause });
  });
  const removed = history.conversations.filter(({ id }) => ids.has(id)).map(({ id }) => id);
  if (removed.length === 0) throw new Error('所选对话已不在历史记录中。');
  const next: ChatHistory = {
    ...history,
    activeId: history.activeId !== null && ids.has(history.activeId) ? null : history.activeId,
    conversations: history.conversations.filter(({ id }) => !ids.has(id)),
  };
  const previousIndex = await store.getItem(HISTORY_INDEX_KEY);
  let publishing = false;
  try {
    await writeReadableHistoryRecord(store, PENDING_DELETION_KEY, JSON.stringify(removed));
    publishing = true;
    await writeReadableHistoryRecord(store, HISTORY_INDEX_KEY, JSON.stringify(next));
  } catch (error) {
    if (publishing) {
      try {
        if (previousIndex === null) await store.removeItem(HISTORY_INDEX_KEY);
        else await writeReadableHistoryRecord(store, HISTORY_INDEX_KEY, previousIndex);
      } catch (cause) {
        throw new HistoryDeletionRecoveryError('无法确认删除结果，已暂停历史修改。请重启应用后检查历史。', { cause });
      }
    }
    await store.removeItem(PENDING_DELETION_KEY).catch(() => undefined);
    throw new Error('删除失败，请检查手机存储后重试。', { cause: error });
  }
  return next;
}

export async function deleteConversationRecords(
  store: Store, history: ChatHistory, ids: ReadonlySet<string>,
  loadConversation: LoadConversation, removeImage: (image: ImageAttachment) => Promise<void>, active?: Conversation,
  drafts?: ChatDraftStore,
): Promise<{ history: ChatHistory; cleanupPending: boolean }> {
  const next = await writeConversationDeletion(store, history, ids);
  let cleanupPending = false;
  const images = new Map<string, ImageAttachment>();
  const keptDraftImages = new Set<string>();
  for (const [id, draft] of drafts ?? []) {
    for (const image of messageImages(draft)) {
      if (id !== null && ids.has(id)) images.set(image.uri, image);
      else keptDraftImages.add(image.uri);
    }
  }
  function collectImages(conversation: Conversation | null) {
    for (const image of conversation?.messages.flatMap(messageImages) ?? []) {
      images.set(image.uri, image);
    }
  }

  for (const { id } of history.conversations) {
    if (!ids.has(id)) continue;
    if (active?.id === id) collectImages(active);
    try {
      collectImages(await loadConversation(id));
    } catch {
      cleanupPending = true;
    }
  }
  try {
    await recoverPendingDeletion(store, next);
  } catch {
    cleanupPending = true;
  }
  if (images.size > 0) {
    try {
      const retained = await findHistoryImageReferences(next, new Set(images.keys()), loadConversation, keptDraftImages);
      for (const [uri, image] of images) {
        if (retained.has(uri)) continue;
        await removeImage(image).catch(() => { cleanupPending = true; });
      }
    } catch {
      cleanupPending = true;
    }
  }
  return { history: next, cleanupPending };
}
