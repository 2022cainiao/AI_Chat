import assert from 'node:assert/strict';
import test from 'node:test';

import { mergeChatDraft, removeChatDrafts, saveChatDraft } from '../src/lib/chat-drafts';
import type { ChatDraft, ChatDraftStore } from '../src/lib/chat-drafts';
import type { ImageAttachment } from '../src/types';

const image: ImageAttachment = {
  id: 'draft-image',
  uri: 'file:///draft-image.jpg',
  width: 640,
  height: 480,
  mimeType: 'image/jpeg',
};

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

test('removes deleted conversation drafts and returns their draft images for cleanup', () => {
  const drafts: ChatDraftStore = new Map([
    ['deleted-1', { text: 'one', image }],
    ['deleted-2', { text: 'two' }],
    ['kept', { text: 'keep this' }],
  ]);

  assert.deepEqual(removeChatDrafts(drafts, ['deleted-1', 'deleted-2']), [image]);
  assert.deepEqual([...drafts.keys()], ['kept']);
});
