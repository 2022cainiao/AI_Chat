import assert from 'node:assert/strict';
import test from 'node:test';

import { draftStorageKey, getChatScreenKey, mergeChatDraft, parseDraft, removeChatDrafts, saveChatDraft } from '../src/lib/chat-drafts';
import { decodeTextFile, imageFields, MAX_FILE_BYTES, messageImages, pickedFileName } from '../src/lib/attachments';
import type { ChatDraft, ChatDraftStore } from '../src/lib/chat-drafts';
import { chatRoute } from '../src/lib/chat-route';
import { restoreProviderState } from '../src/lib/providers';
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
  assert.equal(new Set(ids.map(draftStorageKey)).size, ids.length);
});

test('restores a persisted draft with both photos, a file, quote and temporary search settings', () => {
  const second = { ...image, id: 'second', uri: 'file:///second.jpg' };
  const draft: ChatDraft = {
    text: '', ...imageFields([image, second]), file: { name: 'data.csv', text: 'a,b\n1,2' },
    replyToId: 'quoted', mode: 'code',
    search: { owner: { provider: 'openai', model: 'chat', keyId: 'chat-key' },
      override: { preference: 'required', source: { provider: 'deepseek', model: 'search', keyId: 'search-key' } } },
  };
  const restored = parseDraft(JSON.stringify(draft));
  assert.deepEqual(restored, draft);
  const drafts: ChatDraftStore = new Map();
  saveChatDraft(drafts, 'chat', restored);
  saveChatDraft(drafts, null, { text: '', file: draft.file });
  assert.deepEqual(removeChatDrafts(drafts, ['chat']), [image, second]);
  assert.deepEqual(drafts.get(null)?.file, draft.file);
  assert.deepEqual(messageImages({ ...restored, ...imageFields([second]) }), [second]);
  assert.deepEqual(messageImages({ ...restored, ...imageFields([]) }), []);
  for (const update of [
    { image: undefined }, { additionalImages: [image, second] }, { additionalImages: [null] },
    { search: { owner: draft.search?.owner, override: { preference: 'required', source: {} } } },
    { file: { name: '../data.csv', text: 'a,b' } },
  ]) assert.throws(() => parseDraft(JSON.stringify({ ...draft, ...update })), /草稿/);
});

test('a restored new chat with a missing selected key never falls back to the default account', () => {
  const providers = restoreProviderState({ apiKey: 'default-credential', baseUrl: 'https://api.openai.com/v1', model: 'default' });
  const draft = parseDraft(JSON.stringify({
    text: '请看文件', modelSelection: { provider: 'openai', model: 'chosen', keyId: 'deleted' },
  }));
  assert.equal(chatRoute(providers).settings.apiKey, 'default-credential');
  const route = chatRoute(providers, draft.modelSelection);
  assert.equal(route.settings.model, 'chosen');
  assert.equal(route.settings.apiKey, '');
  assert.throws(() => parseDraft(JSON.stringify({ text: 'test', modelSelection: { model: '' } })), /草稿/);
});

test('reads UTF-8 and rejects malformed, binary, unsupported or oversized files without truncating', () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  assert.equal(pickedFileName('msf:123', 'text/plain'), '附件.txt');
  assert.equal(pickedFileName('123', 'application/json'), '附件.json');
  assert.equal(pickedFileName('msf:456', 'application/octet-stream'), '附件.txt');
  assert.equal(pickedFileName('示例.py', 'text/plain'), '示例.py');
  assert.deepEqual(decodeTextFile('笔记.MD', encode('\uFEFF中文\n# 标题')), { name: '笔记.MD', text: '中文\n# 标题' });
  assert.throws(() => decodeTextFile('x.pdf', encode('text')), /文本文件/);
  assert.throws(() => decodeTextFile('x.txt', encode(' \n')), /为空/);
  assert.throws(() => decodeTextFile('x.log', new Uint8Array([0xc3, 0x28])), /UTF-8/);
  assert.throws(() => decodeTextFile('x.log', encode('a\0b')), /UTF-8/);
  assert.throws(() => decodeTextFile('x.log', encode('x'.repeat(32001))), /32,000/);
  assert.throws(() => decodeTextFile('x.txt', new Uint8Array(MAX_FILE_BYTES + 1)), /128 KB/);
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
