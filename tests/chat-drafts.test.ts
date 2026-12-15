import assert from 'node:assert/strict';
import test from 'node:test';

import { getChatScreenKey, mergeChatDraft, removeChatDrafts, saveChatDraft } from '../src/lib/chat-drafts';
import type { ChatDraft, ChatDraftStore } from '../src/lib/chat-drafts';
import type { ImageAttachment } from '../src/types';

const image: ImageAttachment = {
  id: 'draft-image',
  uri: 'file:///draft-image.jpg',
  width: 640,
  height: 480,
  mimeType: 'image/jpeg',
};
const importedId = 'new-conversation';
const prefixedId = 'conversation:new-conversation';

test('retains a quote-only draft when switching chats until the quote is removed', () => {
  const store: ChatDraftStore = new Map();
  saveChatDraft(store, 'chat', { text: '', replyToId: 'message' });
  assert.equal(store.get('chat')?.replyToId, 'message');
  saveChatDraft(store, 'chat', { text: '' });
  assert.equal(store.size, 0);
});

test('uses stable and distinct screen keys for new and imported conversations', () => {
  const ids = [null, '', importedId, 'conversation:', prefixedId, `conversation:${prefixedId}`];
  const keys = ids.map(getChatScreenKey);

  assert.equal(new Set(keys).size, ids.length);
  assert.deepEqual(ids.map(getChatScreenKey), keys);
});

test('merging an image selected asynchronously preserves newer text and mode', () => {
  const latest: ChatDraft = { text: 'updated question', mode: 'code' };

  assert.deepEqual(mergeChatDraft(latest, { image }), {
    text: 'updated question',
    image,
    mode: 'code',
  });
});

test('stores the blank conversation separately and removes empty drafts', () => {
  const drafts: ChatDraftStore = new Map();
  const newConversation: ChatDraft = { text: 'new chat' };
  const existingConversation: ChatDraft = { text: 'existing chat' };

  saveChatDraft(drafts, null, newConversation);
  saveChatDraft(drafts, 'conversation-1', existingConversation);

  assert.equal(drafts.get(null), newConversation);
  assert.equal(drafts.get('conversation-1'), existingConversation);

  saveChatDraft(drafts, null, { text: '', image: undefined, mode: undefined });
  assert.equal(drafts.has(null), false);
  assert.equal(drafts.has('conversation-1'), true);
});

test('isolates text and images for new, same-name, and prefixed conversation drafts', () => {
  const drafts: ChatDraftStore = new Map();
  const newDraft = { text: 'new chat', image };
  const importedDraft = {
    text: 'imported chat',
    image: { ...image, id: 'imported-image', uri: 'file:///imported-image.jpg' },
  };
  const prefixedDraft = {
    text: 'prefixed chat',
    image: { ...image, id: 'prefixed-image', uri: 'file:///prefixed-image.jpg' },
  };

  saveChatDraft(drafts, null, newDraft);
  saveChatDraft(drafts, importedId, importedDraft);
  saveChatDraft(drafts, prefixedId, prefixedDraft);

  assert.deepEqual(drafts.get(null), newDraft);
  assert.deepEqual(drafts.get(importedId), importedDraft);
  assert.deepEqual(drafts.get(prefixedId), prefixedDraft);

  assert.deepEqual(removeChatDrafts(drafts, [importedId]), [importedDraft.image]);
  assert.equal(drafts.has(importedId), false);
  assert.deepEqual(drafts.get(null), newDraft);
  assert.deepEqual(drafts.get(prefixedId), prefixedDraft);
});

test('removes deleted conversation drafts and returns their draft images for cleanup', () => {
  const drafts: ChatDraftStore = new Map([
    ['deleted-1', { text: 'one', image }],
    ['deleted-2', { text: 'two' }],
    ['kept', { text: 'keep this' }],
  ]);

  assert.deepEqual(removeChatDrafts(drafts, ['deleted-1', 'deleted-2']), [image]);
  assert.deepEqual([...drafts.keys()], ['kept']);
});
