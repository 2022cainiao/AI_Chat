import type { ImageAttachment, ModelSelection, SearchOverride } from '../types';
import type { QuestionMode } from './question-modes';

export type ChatDraft = {
  text: string;
  image?: ImageAttachment;
  mode?: QuestionMode;
  replyToId?: string;
  search?: { owner: ModelSelection; override: SearchOverride };
};

type ChatDraftKey = string | null;
export type ChatDraftStore = Map<ChatDraftKey, ChatDraft>;

export function getChatScreenKey(conversationId: ChatDraftKey): string {
  return conversationId === null ? 'new-conversation' : `conversation:${conversationId}`;
}

export function mergeChatDraft(draft: ChatDraft, update: Partial<ChatDraft>): ChatDraft {
  return { ...draft, ...update };
}

export function saveChatDraft(store: ChatDraftStore, key: ChatDraftKey, draft: ChatDraft): void {
  if (draft.text || draft.image || draft.mode || draft.replyToId || draft.search) {
    store.set(key, draft);
  } else {
    store.delete(key);
  }
}

export function removeChatDrafts(store: ChatDraftStore, ids: readonly string[]): ImageAttachment[] {
  const images: ImageAttachment[] = [];
  for (const id of ids) {
    const draft = store.get(id);
    if (draft?.image) images.push(draft.image);
    store.delete(id);
  }
  return images;
}
