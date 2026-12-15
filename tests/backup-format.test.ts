import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { strFromU8, strToU8, unzipSync, Zip, ZipDeflate, zipSync } from 'fflate';

import { MAX_BACKUP_BYTES, planBackupImport, readChatBackupArchive, restoreConversationImages, selectBackupConversations, writeChatBackupArchive } from '../src/lib/backup-format';
import type { ChatHistory, Conversation, ImageAttachment } from '../src/types';

const IMAGE_BASE64 = '/9j/2Q==';
const CONVERSATION_PATH = 'conversations/000000.json';

function sampleConversation(): Conversation {
  return {
    id: 'conversation-1',
    title: '图片问题',
    updatedAt: 100,
    messages: [{
      id: 'message-1', role: 'user', content: '请描述图片', status: 'complete',
      image: { id: 'image-1', uri: 'file:///private/image.jpg', width: 640, height: 480, mimeType: 'image/jpeg' },
    }],
  };
}

async function exportArchive(conversations: Conversation[], apiKeys: string[] = []): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  await writeChatBackupArchive(conversations, async () => IMAGE_BASE64, (chunk) => chunks.push(chunk), apiKeys);
  return Buffer.concat(chunks);
}

function readArchive(bytes: Uint8Array) {
  return readChatBackupArchive({ size: bytes.byteLength, read: async (offset, length) => bytes.subarray(offset, offset + length) });
}

function manifest(conversationFiles: string[] = []): Uint8Array {
  return strToU8(JSON.stringify({ format: 'ai-chat-backup', version: 1, createdAt: 100, conversationFiles }));
}

test('preserves quoted messages and measured reply durations across backup and restore', async () => {
  const conversation = sampleConversation();
  conversation.messages.push(
    { id: 'answer', role: 'assistant', content: '说明', status: 'complete', elapsedMs: 1200, researchMs: 400 },
    { id: 'question', role: 'user', content: '为什么', status: 'complete', replyToId: 'answer', verification: true },
  );
  const backup = await readArchive(await exportArchive([conversation]));
  const { messages } = await backup.conversations[0].read();
  assert.equal(messages[2].replyToId, 'answer');
  assert.equal(messages[2].verification, true);
  assert.equal(messages[1].elapsedMs, 1200);
  assert.equal(messages[1].researchMs, 400);
  conversation.messages[2].replyToId = 'message-1';
  await assert.rejects(exportArchive([conversation]), /无效消息/);
  conversation.messages[2].replyToId = 'missing';
  await assert.rejects(exportArchive([conversation]), /无效消息/);
});

test('round-trips the mobile export and excludes provider credentials', async () => {
  const conversation = {
    ...sampleConversation(), apiKey: 'settings-secret',
    modelSelection: { provider: 'openai' as const, model: 'gpt-example', apiKey: 'nested-secret' },
  };
  conversation.messages.push({ id: 'message-2', role: 'assistant', content: '', status: 'error', error: 'Invalid API key error-secret' });
  const withMemory: Conversation = { ...conversation, memory: { updatedAt: 90, summarizedThrough: 'message-1', facts: [
    { id: 'fact-1', kind: 'goal', text: '描述图片', sourceIds: ['message-1'], quote: '请描述图片' },
  ] } };
  const archive = await exportArchive([conversation], ['error-secret']);
  const restored = await readArchive(archive);
  const restoredWithMemory = await readArchive(await exportArchive([withMemory]));
  const restoredConversation = await restored.conversations[0].read();

  assert.equal(restoredConversation.messages[0].content, '请描述图片');
  assert.equal(restoredConversation.messages[0].image?.uri, 'backup://attachments/000000.jpg');
  assert.equal(await restored.readImage('attachments/000000.jpg'), IMAGE_BASE64);
  assert.equal(restoredConversation.messages[1].error, 'Invalid API key [已隐藏]');
  assert.deepEqual(restoredConversation.modelSelection, { provider: 'openai', model: 'gpt-example' });
  assert.deepEqual((await restoredWithMemory.conversations[0].read()).memory, withMemory.memory);
  const archivedConversation = strFromU8(unzipSync(archive)[CONVERSATION_PATH]);
  assert.doesNotMatch(archivedConversation, /apiKey|settings-secret|nested-secret|error-secret|file:\/\//);
});

test('preserves question mode and web citations in backup and removes credentials from citation metadata', async () => {
  const conversation = sampleConversation();
  conversation.messages[0].questionMode = 'game';
  const content = '搜索结果。';
  const apiKey = 'private-test-key';
  conversation.messages.push({ id: 'message-2', role: 'assistant', content, status: 'complete', webSearch: {
    status: 'searched', channel: 'exa', coverage: 'partial', pageRead: 'limited', citations: [
      { url: 'https://example.org/results', title: `网页 ${apiKey}`, end: content.length },
      { url: `https://example.org/?key=${apiKey}`, title: '有凭证的链接' },
    ],
  } });
  conversation.messages.push({ id: 'message-3', role: 'user', content: '这个数组怎么排序？', status: 'complete', questionMode: 'code' });
  conversation.messages.push({ id: 'message-4', role: 'assistant', content: '旧格式搜索结果。', status: 'complete', webSearch: {
    status: 'searched', channel: 'exa', citations: [],
  } });
  const archive = await exportArchive([conversation], [apiKey]);
  const restored = await readArchive(archive);
  const messages = (await restored.conversations[0].read()).messages;
  assert.equal(messages[0].questionMode, 'game');
  assert.equal(messages[0].content, conversation.messages[0].content);
  assert.deepEqual(messages[1].webSearch, {
    status: 'searched', channel: 'exa', coverage: 'partial', pageRead: 'limited',
    citations: [{ url: 'https://example.org/results', title: '网页 [已隐藏]', end: content.length }],
  });
  assert.equal(messages[2].questionMode, 'code');
  assert.deepEqual(messages[3].webSearch, { status: 'searched', channel: 'exa', citations: [] });
  assert.doesNotMatch(strFromU8(unzipSync(archive)[CONVERSATION_PATH]), /private-test-key/);
});

test('round-trips the saved position of a partially summarized user message', async () => {
  const conversation = sampleConversation();
  conversation.memory = {
    updatedAt: 90, summarizedThrough: null, facts: [], partialMessage: { messageId: 'message-1', offset: 2 },
  };
  const restored = await readArchive(await exportArchive([conversation]));
  assert.deepEqual((await restored.conversations[0].read()).memory, conversation.memory);
});

test('round-trips both ordered pictures and a text file and rejects a missing second picture', async () => {
  const conversation = sampleConversation();
  const question = conversation.messages[0];
  const legacy = unzipSync(await exportArchive([conversation]));
  assert.equal(JSON.parse(strFromU8(legacy['manifest.json'])).version, 1);
  question.file = { name: '笔记.md', text: '# 原文\n第二行' };
  question.additionalImages = [{ ...question.image!, id: 'second', uri: 'file:///private/second.jpg' }];
  const archive = await exportArchive([conversation]);
  const files = unzipSync(archive);
  assert.equal(JSON.parse(strFromU8(files['manifest.json'])).version, 2);
  const backup = await readArchive(archive);
  const restored = await backup.conversations[0].read();
  let saved = 0;
  await restoreConversationImages(restored, backup.readImage, async (base64, { width, height }) => {
    assert.equal(base64, IMAGE_BASE64);
    return { id: String(++saved), uri: `file:///local/${saved}.jpg`, width, height, mimeType: 'image/jpeg' };
  });
  assert.deepEqual(restored.messages[0].file, question.file);
  assert.equal(restored.messages[0].image?.uri, 'file:///local/1.jpg');
  assert.equal(restored.messages[0].additionalImages?.[0].uri, 'file:///local/2.jpg');
  delete files['attachments/000001.jpg'];
  await assert.rejects(readArchive(zipSync(files)), /图片文件缺失/);
  question.file.name = '../bad.txt';
  await assert.rejects(exportArchive([conversation]), /无效文本附件/);
});

test('creates separate local image files for conversations sharing one archived attachment', async () => {
  const conversation = sampleConversation();
  const second = { ...conversation, id: 'conversation-2', messages: [...conversation.messages, {
    id: 'message-2', role: 'assistant' as const, content: '部分回复', status: 'streaming' as const,
  }] };
  const archive = await exportArchive([conversation, second]);
  const restored = await readArchive(archive);
  assert.equal(Object.keys(unzipSync(archive)).filter((file) => file.startsWith('attachments/')).length, 1);

  let saved = 0;
  async function saveImage(base64: string, { width, height }: Pick<ImageAttachment, 'width' | 'height'>): Promise<ImageAttachment> {
    assert.equal(base64, IMAGE_BASE64);
    return { id: String(++saved), uri: `file:///local/image-${saved}.jpg`, width, height, mimeType: 'image/jpeg' };
  }
  const conversations: Conversation[] = [];
  for (const item of restored.conversations) {
    const conversation = await item.read();
    await restoreConversationImages(conversation, restored.readImage, saveImage);
    conversations.push(conversation);
  }

  assert.equal(saved, 2);
  assert.equal(conversations[0].messages[0].image?.uri, 'file:///local/image-1.jpg');
  assert.equal(conversations[1].messages[0].image?.uri, 'file:///local/image-2.jpg');
  assert.equal(conversations[1].messages[1].status, 'cancelled');
  assert.equal(conversations[1].messages[1].content, '部分回复');
});

test('exports only selected conversations and does not read unselected attachments', async () => {
  const first = sampleConversation();
  const second = { ...sampleConversation(), id: 'conversation-2', title: '仅导出这一段' };
  second.messages[0].image = { ...second.messages[0].image!, uri: 'file:///selected.jpg' };
  const records = new Map([[first.id, first], [second.id, second]]);
  const history: ChatHistory = { version: 2, activeId: first.id, conversations: [first, second].map((record) => ({
    id: record.id, title: record.title, updatedAt: record.updatedAt, messageCount: record.messages.length,
  })) };
  const selected = selectBackupConversations(history, [second.id, second.id]);
  assert.throws(() => selectBackupConversations(history, []), /先选择/);
  assert.throws(() => selectBackupConversations(history, [second.id, 'missing']), /已不存在/);
  const chunks: Uint8Array[] = [];
  await writeChatBackupArchive(selected.map(({ id }) => records.get(id)!), async (uri) => {
    assert.equal(uri, 'file:///selected.jpg');
    return IMAGE_BASE64;
  }, (bytes) => chunks.push(bytes));
  const restored = await readArchive(Buffer.concat(chunks));
  assert.deepEqual(restored.conversations.map(({ id }) => id), [second.id]);
  assert.equal((await restored.conversations[0].read()).title, second.title);
  assert.equal(await restored.readImage('attachments/000000.jpg'), IMAGE_BASE64);
});

test('remaps a branch to its archived parent even when the parent is restored later under a new ID', async () => {
  const original = sampleConversation();
  const child = { ...original, id: 'branch', fork: { parentId: original.id, questionId: 'message-1' } };
  const history: ChatHistory = { version: 2, activeId: original.id, conversations: [
    { id: original.id, title: original.title, updatedAt: 1, messageCount: 1 },
  ] };
  const backup = await readArchive(await exportArchive([child, original]));
  const plan = planBackupImport(history, backup.conversations, 'digest');
  assert.notEqual(plan[1].id, original.id);
  assert.equal((await plan[0].read()).fork?.parentId, plan[1].id);
  const partial = planBackupImport(history, backup.conversations.slice(0, 1), 'different');
  assert.equal((await partial[0].read()).fork, undefined);
});

test('assigns new IDs for conflicts and skips conversations already restored from the same file', async () => {
  const original = sampleConversation();
  const history: ChatHistory = { version: 2, activeId: original.id, conversations: [
    { id: original.id, title: original.title, updatedAt: original.updatedAt, messageCount: original.messages.length },
  ] };
  const unique = { ...original, id: 'new-conversation' };
  const batch = [original, unique, unique].map((conversation) => ({ id: conversation.id, read: async () => conversation }));
  const plan = planBackupImport(history, batch, 'digest');
  const restored = await Promise.all(plan.map(({ read }) => read()));
  assert.equal(history.activeId, original.id);
  assert.equal(restored[1].id, unique.id);
  assert.equal(restored[0].title, `${original.title}（恢复副本）`);
  assert.equal(restored[2].title, `${unique.title}（恢复副本）`);
  assert.equal(new Set([original.id, ...restored.map((item) => item.id)]).size, 4);
  const afterRestore: ChatHistory = {
    ...history,
    conversations: [...history.conversations, ...restored.map((conversation, index) => ({
      id: conversation.id, title: conversation.title, updatedAt: conversation.updatedAt,
      messageCount: conversation.messages.length, backupSource: plan[index].source,
    }))],
  };
  assert.deepEqual(planBackupImport(afterRestore, batch, 'digest'), []);
  afterRestore.conversations = afterRestore.conversations.filter((item) => item.id !== restored[1].id);
  const missing = planBackupImport(afterRestore, batch, 'digest');
  assert.deepEqual(missing.map(({ source }) => source.index), [1]);
  assert.equal(planBackupImport(afterRestore, batch, 'new digest').length, 3);
});

test('rejects an archive with an unsafe conversation path', async () => {
  const archive = zipSync({ 'manifest.json': manifest(['../../outside.json']) });
  await assert.rejects(readArchive(archive), /路径无效/);
});

test('rejects unknown archive entries instead of importing them silently', async () => {
  const archive = zipSync({
    'manifest.json': manifest(),
    'untrusted.json': strToU8('{}'),
  });
  await assert.rejects(readArchive(archive), /未知文件/);
});

test('rejects supported exports with a truncated directory or corrupted bytes', async () => {
  const archive = await exportArchive([sampleConversation()]);
  await assert.rejects(readArchive(archive.subarray(0, -5)), /损坏/);

  const stored = zipSync({ 'manifest.json': manifest() }, { level: 0 });
  stored[30 + 'manifest.json'.length] ^= 1;
  await assert.rejects(readArchive(stored), /损坏/);
});

test('rejects expanded sizes above the limit or mismatched with actual content', async () => {
  const archive = await exportArchive([]);
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const directory = view.getUint32(archive.byteLength - 6, true);
  view.setUint32(directory + 24, MAX_BACKUP_BYTES + 1, true);
  await assert.rejects(readArchive(archive), /解压后超过 100 MB/);
  view.setUint32(directory + 24, 1, true);
  view.setUint32(directory - 4, 1, true);
  await assert.rejects(readArchive(archive), /损坏/);
  await assert.rejects(readChatBackupArchive({ size: MAX_BACKUP_BYTES + 1, read: async () => assert.fail('must reject before reading') }), /超过 100 MB/);
});

test('restores files spanning multiple compressed chunks', async () => {
  const conversation = sampleConversation();
  const content = randomBytes(48 * 1024).toString('base64');
  conversation.messages[0].content = content;
  const archive = await exportArchive([conversation]);
  assert.ok(archive.byteLength > 16 * 1024);
  assert.equal((await (await readArchive(archive)).conversations[0].read()).messages[0].content, content);
});

test('rejects missing conversations or images and duplicate ZIP entries', async () => {
  await assert.rejects(readArchive(zipSync({ 'manifest.json': manifest([CONVERSATION_PATH]) })), /会话文件缺失/);
  const files = unzipSync(await exportArchive([sampleConversation()]));
  delete files['attachments/000000.jpg'];
  await assert.rejects(readArchive(zipSync(files)), /图片文件缺失/);

  const chunks: Uint8Array[] = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    chunks.push(chunk);
  });
  for (let index = 0; index < 2; index++) {
    const entry = new ZipDeflate('manifest.json');
    zip.add(entry);
    entry.push(manifest(), true);
  }
  zip.end();
  await assert.rejects(readArchive(Buffer.concat(chunks)), /重复文件名/);
});

test('rejects unsafe message, memory and image data', async () => {
  const conversation = sampleConversation();
  conversation.messages.push({ id: 'search-message', role: 'assistant', content: '搜索结果。', status: 'complete',
    webSearch: { status: 'searched', citations: [] } });
  const exported = unzipSync(await exportArchive([conversation]));
  const original: Conversation = JSON.parse(strFromU8(exported[CONVERSATION_PATH]));
  const withConversation = (conversation: unknown) => readArchive(zipSync({
    ...exported, [CONVERSATION_PATH]: strToU8(JSON.stringify(conversation)),
  }));
  await assert.rejects(withConversation({ ...original, messages: [original.messages[0], original.messages[0]] }), /无效消息/);
  await assert.rejects(withConversation({ ...original, messages: [...original.messages.slice(0, 1), {
    ...original.messages[1], webSearch: { status: 'searched', coverage: 'complete' },
  }] }), /无效消息/);
  await assert.rejects(withConversation({ ...original, memory: { updatedAt: 1, summarizedThrough: 'message-1', facts: [
    { id: 'fact', kind: 'fact', text: '这是未经引用的记忆', quote: '不存在', sourceIds: ['message-1'] },
  ] } }), /记忆或原文引用无效/);
  await assert.rejects(withConversation({ ...original, memory: {
    updatedAt: 1, summarizedThrough: null, facts: [], partialMessage: { messageId: 'message-1', offset: 100 },
  } }), /记忆或原文引用无效/);
  const image = original.messages[0].image!;
  await assert.rejects(withConversation({ ...original, messages: [{ ...original.messages[0], image: { ...image, uri: 'file:///elsewhere.jpg' } }] }), /无效图片引用/);

  const corruptedImage = await readArchive(zipSync({ ...exported, 'attachments/000000.jpg': strToU8('/9j/AA==') }));
  await assert.rejects(corruptedImage.readImage('attachments/000000.jpg'), /无效图片数据/);
});
