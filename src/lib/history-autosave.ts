import type { ChatHistory, ChatMessage, Conversation } from '../types';
import { conversationKey, HISTORY_INDEX_KEY, parseStoredConversation, writeReadableHistoryRecord } from './history-records';

const CHECKPOINT_MS = 5_000;
export const PENDING_CREATION_KEY = 'ai-chat.history.create.v1';

export type DeferredRelayReply = { conversationId: string; reply: ChatMessage };

export function isProvisionalRelayReply(message: ChatMessage): boolean {
  return message.webSearch?.status === 'pending' && message.webSearch.channel === 'relay' &&
    !message.webSearch.citations?.length;
}

// Only the stored snapshot gets provisional relay text. The live chat waits for the final result.
export function snapshotForSave(conversation: Conversation, deferred?: DeferredRelayReply): Conversation {
  if (!deferred || deferred.conversationId !== conversation.id) return conversation;
  const last = conversation.messages.at(-1);
  const { reply } = deferred;
  if (last?.id !== reply.id || last.role !== 'assistant' || last.status !== 'streaming' ||
      last.webSearch?.status !== 'pending' || !reply.content.trim()) return conversation;
  // A second interrupted attempt may replace a provisional fragment, never a cited answer.
  if (last.content.trim() && !isProvisionalRelayReply(last)) return conversation;
  return {
    ...conversation,
    messages: [...conversation.messages.slice(0, -1), {
      ...reply, webSearch: { status: 'pending', channel: 'relay' },
    }],
  };
}

type HistoryStore = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  multiSet(entries: [string, string][]): Promise<void>;
};

export async function recoverPendingCreation(store: HistoryStore, history: ChatHistory): Promise<ChatHistory> {
  const id = await store.getItem(PENDING_CREATION_KEY);
  if (id === null) return history;
  let next = history;
  if (!history.conversations.some((item) => item.id === id)) {
    const body = await store.getItem(conversationKey(id));
    if (body !== null) {
      const { title, updatedAt, messages, fork } = parseStoredConversation(JSON.parse(body), id);
      const summary = { id, title, updatedAt, messageCount: messages.length, ...(fork ? { fork } : {}) };
      next = { ...history, activeId: id, conversations: [summary, ...history.conversations] };
      await writeReadableHistoryRecord(store, HISTORY_INDEX_KEY, JSON.stringify(next));
    }
  }
  await store.removeItem(PENDING_CREATION_KEY);
  return next;
}

export async function writeActiveConversation(
  store: HistoryStore, conversation: Conversation, history: ChatHistory, options: { atomicBatch: boolean; isNew: boolean },
) {
  const key = conversationKey(conversation.id);
  const body = JSON.stringify(conversation);
  const index = JSON.stringify(history);
  // Other stores can partially apply a batch. Publish the index only after the body succeeds.
  if (options.atomicBatch) {
    await store.multiSet([[key, body], [HISTORY_INDEX_KEY, index]]);
    return;
  }
  // Only an unindexed conversation needs a marker. Never infer intent from orphaned records.
  if (options.isNew) await store.setItem(PENDING_CREATION_KEY, conversation.id);
  await store.setItem(key, body);
  await store.setItem(HISTORY_INDEX_KEY, index);
  if (options.isNew) await store.removeItem(PENDING_CREATION_KEY);
}

// A continuous stream may never leave a quiet interval for a debounced save.
// Wait for each queued write before scheduling another checkpoint.
export function startReplyAutosave(save: () => Promise<void>, onError: () => void) {
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function checkpoint() {
    try {
      await save();
    } catch {
      onError();
    }
    if (!finished) timer = setTimeout(checkpoint, CHECKPOINT_MS);
  }

  void checkpoint();
  return function finish() {
    finished = true;
    clearTimeout(timer);
    void checkpoint();
  };
}
