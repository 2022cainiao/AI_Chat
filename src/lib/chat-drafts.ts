import type { Attachments, ImageAttachment, ModelSelection, SearchOverride } from '../types';
import { messageImages, validAdditionalImages, validImage, validTextAttachment } from './attachments';
import { isQuestionMode } from './question-modes';
import { isModelSelection } from './providers';
import type { QuestionMode } from './question-modes';

export type ChatDraft = Attachments & {
  text: string;
  modelSelection?: ModelSelection;
  mode?: QuestionMode;
  replyToId?: string;
  search?: { owner: ModelSelection; override: SearchOverride };
};

type ChatDraftKey = string | null;
export type ChatDraftStore = Map<ChatDraftKey, ChatDraft>;

export function draftStorageKey(id: ChatDraftKey) {
  return 'ai-chat.draft.v1.' + encodeURIComponent(getChatScreenKey(id));
}

export function parseDraft(raw: string): ChatDraft {
  const draft: ChatDraft = JSON.parse(raw);
  if (!draft || typeof draft.text !== 'string' || draft.text.length > 32000 ||
      (draft.modelSelection !== undefined && !isModelSelection(draft.modelSelection)) ||
      (draft.mode !== undefined && !isQuestionMode(draft.mode)) ||
      (draft.replyToId !== undefined && typeof draft.replyToId !== 'string') ||
      (draft.image !== undefined && !validImage(draft.image)) || !validAdditionalImages(draft) ||
      (draft.file !== undefined && !validTextAttachment(draft.file))) {
    throw new Error('草稿内容损坏。');
  }
  if (draft.search !== undefined) {
    const override = draft.search?.override;
    const source = override?.source;
    if (!isModelSelection(draft.search?.owner) || !override ||
        (typeof override.preference !== 'boolean' && override.preference !== 'required') ||
        (source !== 'current' && source !== 'exa' && !(isModelSelection(source) && source.keyId))) {
      throw new Error('草稿联网设置损坏。');
    }
  }
  return draft;
}

export function getChatScreenKey(conversationId: ChatDraftKey): string {
  return conversationId === null ? 'new-conversation' : `conversation:${conversationId}`;
}

export function mergeChatDraft(draft: ChatDraft, update: Partial<ChatDraft>): ChatDraft {
  return { ...draft, ...update };
}

export function hasDraftContent(draft: ChatDraft): boolean {
  return Boolean(draft.text || draft.image || draft.file || draft.mode || draft.replyToId || draft.search);
}

export function saveChatDraft(store: ChatDraftStore, key: ChatDraftKey, draft: ChatDraft): void {
  if (hasDraftContent(draft)) {
    store.set(key, draft);
  } else {
    store.delete(key);
  }
}

export function removeChatDrafts(store: ChatDraftStore, ids: readonly string[]): ImageAttachment[] {
  const images: ImageAttachment[] = [];
  for (const id of ids) {
    const draft = store.get(id);
    if (draft) images.push(...messageImages(draft));
    store.delete(id);
  }
  return images;
}
