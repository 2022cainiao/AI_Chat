import { Inflate, strFromU8, strToU8, Zip, ZipDeflate, ZipPassThrough } from 'fflate';

import { createId } from '../types';
import type { ChatHistory, ChatMessage, ContextSummary, Conversation, ConversationMemory, ConversationSummary, ImageAttachment } from '../types';
import { redactSecrets } from './redact-secrets';
import { isWebSearch, redactWebSearchSources } from './web-search';
import { isQuestionMode } from './question-modes';
import { isModelSelection } from './providers';
import { validTurnDetails } from './chat-turns';
import { imageFields, messageImages, validAdditionalImages, validImage, validTextAttachment } from './attachments';

const BACKUP_FORMAT = 'ai-chat-backup';
const BACKUP_VERSION = 2;
export const MAX_BACKUP_BYTES = 100 * 1024 * 1024;
const MAX_CONVERSATIONS = 10_000;
const MAX_ZIP_ENTRIES = 65_534;
const INFLATE_CHUNK_BYTES = 16 * 1024;
const BACKUP_IMAGE_URI = 'backup://';
const IMAGE_PATH = /^attachments\/\d{6}\.jpg(?![\s\S])/;
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

type BackupManifest = {
  format: typeof BACKUP_FORMAT;
  version: 1 | typeof BACKUP_VERSION;
  createdAt: number;
  conversationFiles: string[];
};

export type RestoredBackup = {
  conversations: BackupConversation[];
  readImage: (path: string) => Promise<string>;
};

export type BackupSource = { size: number; read: (offset: number, length: number) => Promise<Uint8Array> };
export type BackupImportResult = { restored: number; skipped: number };
type BackupConversation = { id: string; read: () => Promise<Conversation> };
export type BackupImportItem = BackupConversation & { source: NonNullable<ConversationSummary['backupSource']> };

export function selectBackupConversations(history: ChatHistory, ids: readonly string[]): ConversationSummary[] {
  const selected = new Set(ids);
  if (selected.size === 0) throw new Error('请先选择要导出的对话。');
  const conversations = history.conversations.filter(({ id }) => selected.has(id));
  if (conversations.length !== selected.size) throw new Error('有选中的对话已不存在，请重新选择。');
  return conversations;
}

function backupConversationPath(index: number): string {
  return `conversations/${String(index).padStart(6, '0')}.json`;
}

function createBackupManifest(conversationFiles: string[], hasNewAttachments: boolean): string {
  return JSON.stringify({
    format: BACKUP_FORMAT,
    version: hasNewAttachments ? BACKUP_VERSION : 1,
    createdAt: Date.now(),
    conversationFiles,
  });
}

function isJpegBase64(value: string): boolean {
  if (!value.startsWith('/9j/') || value.length < 8 || value.length % 4 !== 0) return false;
  const padding = base64Padding(value);
  const end = value.length - padding;
  if (/[^A-Za-z0-9+/]/.test(value.slice(0, end))) return false;

  let tail = 0;
  for (let index = end - 4; index < end; index++) tail = (tail << 6) | BASE64_ALPHABET.indexOf(value[index]);
  const unusedBits = padding * 2;
  return (tail & ((1 << unusedBits) - 1)) === 0 && ((tail >> unusedBits) & 0xffff) === 0xffd9;
}

function base64Padding(value: string): number {
  return value.endsWith('==') ? 2 : Number(value.endsWith('='));
}

function jpegBytes(base64: string): number {
  return base64.length * 3 / 4 - base64Padding(base64);
}

export async function writeChatBackupArchive(
  conversations: AsyncIterable<Conversation> | Iterable<Conversation>,
  readImage: (uri: string) => Promise<string>,
  write: (bytes: Uint8Array) => void,
  apiKeys: readonly string[] = [],
): Promise<void> {
  const imagesByUri = new Map<string, { path: string; size: number }>();
  const conversationFiles: string[] = [];
  let entryCount = 0;
  let archiveBytes = 0;
  let uncompressedBytes = 0;
  let restoredImageBytes = 0;
  let hasNewAttachments = false;
  let failure: Error | undefined;
  const zip = new Zip((error, bytes) => {
    if (failure) return;
    if (error) {
      failure = new Error('创建备份压缩文件失败。', { cause: error });
      return;
    }
    archiveBytes += bytes.byteLength;
    if (archiveBytes > MAX_BACKUP_BYTES) {
      failure = new Error('备份文件超过 100 MB。请删除不需要的历史图片或记录后再备份。');
      return;
    }
    try {
      write(bytes);
    } catch (error) {
      failure = new Error('无法写入备份文件，请检查手机存储空间。', { cause: error });
    }
  });

  function addEntry(path: string, content: string) {
    if (++entryCount > MAX_ZIP_ENTRIES) throw new Error('备份包含的文件过多。');
    const sizeError = '备份解压后内容超过 100 MB。请删除不需要的历史图片或记录后再备份。';
    const remaining = MAX_BACKUP_BYTES - uncompressedBytes;
    if (content.length > remaining) throw new Error(sizeError);
    const bytes = strToU8(content);
    if (bytes.byteLength > remaining) {
      throw new Error(sizeError);
    }
    uncompressedBytes += bytes.byteLength;
    const entry = new ZipDeflate(path, { level: 1 });
    zip.add(entry);
    entry.push(bytes, true);
    if (failure) throw failure;
  }

  try {
    for await (const { id, title, updatedAt, messages, memory, modelSelection, fork } of conversations) {
      if (conversationFiles.length >= MAX_CONVERSATIONS) throw new Error('备份包含的会话过多。');
      const archivedMessages: Conversation['messages'] = [];
      const conversationImages = new Set<string>();
      for (const message of messages) {
        const { id, role, content, status, file, error, provider, model, context, webSearch, questionMode, replyToId, verification, elapsedMs, researchMs } = message;
        // Provider errors can echo a credential. Preserve the conversation text as written.
        const safeError = error === undefined ? undefined : redactSecrets(error, apiKeys);
        const safeSearch = webSearch === undefined ? undefined : redactWebSearchSources(webSearch, apiKeys);
        const archivedMessage = { id, role, content, status, file, error: safeError, provider, model, context, webSearch: safeSearch,
          questionMode, replyToId, verification, elapsedMs, researchMs };
        const attachments: ImageAttachment[] = [];
        if (!validAdditionalImages(message)) throw new Error('消息包含无效图片，已取消备份。');
        if (file || message.additionalImages?.length) hasNewAttachments = true;
        for (const image of messageImages(message)) {
          let archivedImage = imagesByUri.get(image.uri);
          if (!archivedImage) {
            const path = `attachments/${String(imagesByUri.size).padStart(6, '0')}.jpg`;
            const base64 = await readImage(image.uri);
            if (!isJpegBase64(base64)) throw new Error(`无法读取“${title}”中的图片，已取消备份。`);
            addEntry(path, base64);
            archivedImage = { path, size: jpegBytes(base64) };
            imagesByUri.set(image.uri, archivedImage);
          }
          if (!conversationImages.has(archivedImage.path)) restoredImageBytes += archivedImage.size;
          if (restoredImageBytes > MAX_BACKUP_BYTES) throw new Error('恢复所需的图片总大小超过 100 MB。');
          conversationImages.add(archivedImage.path);
          attachments.push({ ...image, uri: `${BACKUP_IMAGE_URI}${archivedImage.path}` });
        }
        archivedMessages.push({ ...archivedMessage, ...imageFields(attachments) });
      }
      const path = backupConversationPath(conversationFiles.length);
      const safeSelection = modelSelection && redactSecrets(modelSelection.model, apiKeys) === modelSelection.model ? modelSelection : undefined;
      const archivedConversation = parseConversation({ id, title, updatedAt, messages: archivedMessages, memory, modelSelection: safeSelection, fork });
      addEntry(path, JSON.stringify(archivedConversation));
      conversationFiles.push(path);
    }
    addEntry('manifest.json', createBackupManifest(conversationFiles, hasNewAttachments));
    zip.end();
    if (failure) throw failure;
  } catch (error) {
    zip.terminate();
    throw error;
  }
}

type ZipEntry = {
  start: number;
  compressedSize: number;
  size: number;
  method: number;
  crc: number;
};

function invalidArchive(): Error {
  return new Error('备份文件损坏或使用了不支持的压缩格式。');
}

function zipHeader(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { short: (offset: number) => view.getUint16(offset, true), int: (offset: number) => view.getUint32(offset, true) };
}

async function readExact(source: BackupSource, offset: number, length: number): Promise<Uint8Array> {
  if (offset < 0 || length < 0 || offset + length > source.size) throw invalidArchive();
  if (length === 0) return new Uint8Array();
  const bytes = await source.read(offset, length);
  if (bytes.byteLength !== length) throw invalidArchive();
  return bytes;
}

async function indexArchive(source: BackupSource): Promise<Map<string, ZipEntry>> {
  if (source.size > MAX_BACKUP_BYTES) throw new Error('备份文件超过 100 MB，已取消恢复。');
  if (!Number.isSafeInteger(source.size)) throw invalidArchive();
  const end = source.size - 22;
  const footer = zipHeader(await readExact(source, end, 22));
  // AI Chat writes single-disk ZIPs without comments, extra fields or ZIP64.
  if (footer.int(0) !== 0x06054b50 || footer.int(4) !== 0 || footer.short(20) !== 0) {
    throw invalidArchive();
  }
  const count = footer.short(10);
  const directory = footer.int(16);
  const directorySize = footer.int(12);
  if (count !== footer.short(8) || count > MAX_ZIP_ENTRIES || directory + directorySize !== end || directorySize > count * 71) {
    throw invalidArchive();
  }
  const bytes = await readExact(source, directory, directorySize);
  const { short, int } = zipHeader(bytes);

  const entries = new Map<string, ZipEntry>();
  let offset = 0;
  let nextLocal = 0;
  let totalSize = 0;
  for (let index = 0; index < count; index++) {
    if (offset + 46 > directorySize || int(offset) !== 0x02014b50) throw invalidArchive();
    const flags = short(offset + 8);
    const method = short(offset + 10);
    const crc = int(offset + 16);
    const compressedSize = int(offset + 20);
    const size = int(offset + 24);
    const nameStart = offset + 46;
    const nameLength = short(offset + 28);
    const nameEnd = nameStart + nameLength;
    const local = int(offset + 42);
    const start = local + 30 + nameLength;
    const dataEnd = start + compressedSize;
    const hasDescriptor = (flags & 8) !== 0;
    if (nameLength > 25 || nameEnd > directorySize || local !== nextLocal || dataEnd + (hasDescriptor ? 16 : 0) > directory ||
      short(offset + 30) !== 0 || short(offset + 32) !== 0 || short(offset + 34) !== 0 || (flags & ~0x080e) !== 0 ||
      (method !== 0 && method !== 8) || (method === 0 && compressedSize !== size)) {
      throw invalidArchive();
    }
    const name = strFromU8(bytes.subarray(nameStart, nameEnd), true);
    if (entries.has(name)) throw new Error('备份包含重复文件名。');
    totalSize += size;
    if (totalSize > MAX_BACKUP_BYTES) throw new Error('备份解压后超过 100 MB，已取消恢复。');

    const headerBytes = await readExact(source, local, 30 + nameLength);
    const header = zipHeader(headerBytes);
    if (header.int(0) !== 0x04034b50 || flags !== header.short(6) || method !== header.short(8) ||
      header.short(26) !== nameLength || header.short(28) !== 0 || name !== strFromU8(headerBytes.subarray(30), true)) {
      throw invalidArchive();
    }
    const sizes = hasDescriptor ? zipHeader(await readExact(source, dataEnd, 16)) : header;
    const sizeOffset = hasDescriptor ? 4 : 14;
    if ((hasDescriptor && sizes.int(0) !== 0x08074b50) || sizes.int(sizeOffset) !== crc ||
      sizes.int(sizeOffset + 4) !== compressedSize || sizes.int(sizeOffset + 8) !== size) {
      throw invalidArchive();
    }
    entries.set(name, { start, compressedSize, method, size, crc });
    offset = nameEnd;
    nextLocal = dataEnd + (hasDescriptor ? 16 : 0);
  }
  if (offset !== directorySize || nextLocal !== directory) throw invalidArchive();
  return entries;
}

async function readEntry(source: BackupSource, entry: ZipEntry): Promise<Uint8Array> {
  const { start, compressedSize, method, size, crc } = entry;
  // Pass-through computes the same CRC-32 as the ZIP writer without recompressing.
  const checksum = new ZipPassThrough('');
  checksum.ondata = () => {};
  const content = new Uint8Array(size);
  let expanded = 0;
  const append = (chunk: Uint8Array, final: boolean) => {
    if (expanded + chunk.byteLength > size) throw invalidArchive();
    content.set(chunk, expanded);
    expanded += chunk.byteLength;
    checksum.push(chunk, final);
  };
  const inflate = method === 8 ? new Inflate(append) : null;
  try {
    if (compressedSize === 0) {
      if (inflate) throw invalidArchive();
      append(new Uint8Array(), true);
    }
    for (let offset = 0; offset < compressedSize; offset += INFLATE_CHUNK_BYTES) {
      const length = Math.min(INFLATE_CHUNK_BYTES, compressedSize - offset);
      const chunk = await readExact(source, start + offset, length);
      const final = offset + length === compressedSize;
      if (inflate) inflate.push(chunk, final);
      else append(chunk, final);
    }
  } catch {
    throw invalidArchive();
  }
  if (expanded !== size || (checksum.crc >>> 0) !== crc) throw invalidArchive();
  return content;
}

function parseManifest(value: unknown): BackupManifest {
  if (!value || typeof value !== 'object') throw new Error('备份文件格式无效。');
  const manifest = value as Partial<BackupManifest>;
  if (manifest.format !== BACKUP_FORMAT || (manifest.version !== 1 && manifest.version !== BACKUP_VERSION) ||
    !validTimestamp(manifest.createdAt) || !Array.isArray(manifest.conversationFiles) ||
    manifest.conversationFiles.length > MAX_CONVERSATIONS) {
    throw new Error('此备份版本不受支持或内容不完整。');
  }
  if (!manifest.conversationFiles.every((path, index) => path === backupConversationPath(index))) {
    throw new Error('备份中的会话文件路径无效。');
  }
  return manifest as BackupManifest;
}

const CONTEXT_FIELDS: Array<keyof ContextSummary> = [
  'sentMessages', 'omittedMessages', 'sentImages', 'omittedImages', 'estimatedTokens', 'memoryFacts', 'retrievedMessages',
];
const MEMORY_KINDS = ['goal', 'preference', 'decision', 'fact', 'todo', 'image'];

function validTimestamp(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
}

function parseContext(value: ContextSummary): ContextSummary {
  if (!value || typeof value !== 'object' || CONTEXT_FIELDS.some((key) => !Number.isSafeInteger(value[key]) || value[key] < 0)) {
    throw new Error('备份中包含无效的上下文统计。');
  }
  return {
    sentMessages: value.sentMessages, omittedMessages: value.omittedMessages,
    sentImages: value.sentImages, omittedImages: value.omittedImages, estimatedTokens: value.estimatedTokens,
    memoryFacts: value.memoryFacts, retrievedMessages: value.retrievedMessages,
  };
}

function parseMemory(memory: ConversationMemory, messages: ReadonlyMap<string, ChatMessage>): ConversationMemory {
  const invalidMemory = () => new Error('备份中的会话记忆或原文引用无效。');
  if (!memory || typeof memory !== 'object' || !validTimestamp(memory.updatedAt) || !Array.isArray(memory.facts) ||
    (memory.summarizedThrough !== null && messages.get(memory.summarizedThrough)?.role !== 'user')) {
    throw invalidMemory();
  }
  const partial = memory.partialMessage;
  if (partial !== undefined) {
    if (!partial || typeof partial !== 'object' || !validId(partial.messageId) || !Number.isSafeInteger(partial.offset) || partial.offset <= 0) {
      throw invalidMemory();
    }
    const eligible = [...messages.values()].filter(({ role, status, content }) => role === 'user' && status === 'complete' && content.trim());
    const lastCompleted = eligible.findIndex(({ id }) => id === memory.summarizedThrough);
    const next = eligible[lastCompleted + 1];
    if (next?.id !== partial.messageId || partial.offset >= redactSecrets(next.content).length) throw invalidMemory();
  }
  const factIds = new Set<string>();
  const facts = memory.facts.map((fact) => {
    if (!fact || typeof fact !== 'object' || !validId(fact.id) || factIds.has(fact.id) || !MEMORY_KINDS.includes(fact.kind) ||
      typeof fact.text !== 'string' || !fact.text.trim() || fact.text.length > 400 ||
      typeof fact.quote !== 'string' || !fact.quote.trim() || fact.quote.length > 600 ||
      !Array.isArray(fact.sourceIds) || fact.sourceIds.length === 0 || new Set(fact.sourceIds).size !== fact.sourceIds.length) {
      throw invalidMemory();
    }
    for (const id of fact.sourceIds) {
      const source = messages.get(id);
      if (source?.role !== 'user' || (!source.content.includes(fact.quote) && !redactSecrets(source.content).includes(fact.quote))) {
        throw invalidMemory();
      }
    }
    factIds.add(fact.id);
    return { id: fact.id, kind: fact.kind, text: fact.text, quote: fact.quote, sourceIds: fact.sourceIds };
  });
  return {
    facts, summarizedThrough: memory.summarizedThrough, updatedAt: memory.updatedAt,
    ...(partial ? { partialMessage: { messageId: partial.messageId, offset: partial.offset } } : {}),
  };
}

function parseConversation(value: unknown): Conversation {
  if (!value || typeof value !== 'object') throw new Error('备份中包含无效会话。');
  const { id, title, updatedAt, messages, memory, modelSelection, fork } = value as Conversation;
  if (!validId(id) || typeof title !== 'string' || !validTimestamp(updatedAt) || !Array.isArray(messages) ||
      (modelSelection !== undefined && !isModelSelection(modelSelection))) {
    throw new Error('备份中包含不完整的会话记录。');
  }
  const byId = new Map<string, ChatMessage>();
  const checkedMessages = messages.map((message) => {
    if (!message || !validId(message.id) || byId.has(message.id) || !validTurnDetails(message, byId) ||
      !['user', 'assistant'].includes(message.role ?? '') || typeof message.content !== 'string' ||
      !['complete', 'streaming', 'error', 'cancelled'].includes(message.status ?? '') ||
      (message.error !== undefined && typeof message.error !== 'string') ||
      (message.model !== undefined && typeof message.model !== 'string') ||
      (message.provider !== undefined && !['openai', 'deepseek'].includes(message.provider)) ||
      (message.questionMode !== undefined && (message.role !== 'user' || !isQuestionMode(message.questionMode))) ||
      (message.webSearch !== undefined && (message.role !== 'assistant' || !isWebSearch(message.webSearch, message.content.length)))) {
      throw new Error('备份中包含无效消息，未恢复任何会话。');
    }
    const { id, role, content, status, error, provider, model, file, context, webSearch, questionMode } = message;
    if (file !== undefined && (role !== 'user' || !validTextAttachment(file))) throw new Error('备份中包含无效文本附件。');
    if (!validAdditionalImages(message) || (message.image != null && !validImage(message.image))) {
      throw new Error('备份中包含无效图片引用，未恢复任何会话。');
    }
    const attachments = messageImages(message).map(({ id, uri, width, height, mimeType }) => {
      if (!validId(id) || !uri.startsWith(BACKUP_IMAGE_URI) || !IMAGE_PATH.test(uri.slice(BACKUP_IMAGE_URI.length))) {
        throw new Error('备份中包含无效图片引用，未恢复任何会话。');
      }
      return { id, uri, width, height, mimeType };
    });
    const checked = { id, role, content, status, error, provider, model,
      ...imageFields(attachments),
      ...(file ? { file: { name: file.name, text: file.text } } : {}),
      context: context === undefined ? undefined : parseContext(context),
      ...(questionMode === undefined ? {} : { questionMode }),
      ...(message.replyToId === undefined ? {} : { replyToId: message.replyToId }),
      ...(message.verification ? { verification: message.verification } : {}),
      ...(message.elapsedMs === undefined ? {} : { elapsedMs: message.elapsedMs }),
      ...(message.researchMs === undefined ? {} : { researchMs: message.researchMs }),
      webSearch: webSearch && {
        status: webSearch.status,
        ...(webSearch.channel === undefined ? {} : { channel: webSearch.channel }),
        ...(webSearch.coverage === undefined ? {} : { coverage: webSearch.coverage }),
        ...(webSearch.pageRead === undefined ? {} : { pageRead: webSearch.pageRead }),
        citations: webSearch.citations?.map(({ url, title, end }) => ({ url, title, end })),
      },
    };
    byId.set(id, checked);
    return checked;
  });
  if (fork !== undefined && (!fork || !validId(fork.parentId) || fork.parentId === id ||
    byId.get(fork.questionId)?.role !== 'user')) throw new Error('备份中的分支记录无效。');
  return {
    id, title, updatedAt, messages: checkedMessages, memory: memory === undefined ? undefined : parseMemory(memory, byId),
    ...(fork ? { fork: { parentId: fork.parentId, questionId: fork.questionId } } : {}),
    ...(modelSelection ? { modelSelection: { provider: modelSelection.provider, model: modelSelection.model } } : {}),
  };
}

function validId(id: unknown): id is string {
  if (typeof id !== 'string' || !id.trim() || id.length > 160) return false;
  // Storage encodes the ID in an AsyncStorage key and cannot encode lone surrogates.
  try {
    encodeURIComponent(id);
    return true;
  } catch {
    return false;
  }
}

async function readJson(source: BackupSource, entry: ZipEntry): Promise<unknown> {
  const content = await readEntry(source, entry);
  try {
    return JSON.parse(strFromU8(content));
  } catch {
    throw new Error('备份中的记录格式无效。');
  }
}

export async function readChatBackupArchive(source: BackupSource): Promise<RestoredBackup> {
  const archive = await indexArchive(source);
  const manifestEntry = archive.get('manifest.json');
  if (!manifestEntry) throw new Error('备份缺少索引文件。');
  const manifest = parseManifest(await readJson(source, manifestEntry));
  const expectedFiles = new Set(['manifest.json', ...manifest.conversationFiles]);
  const conversations: BackupConversation[] = [];
  const images = new Map<string, Pick<ImageAttachment, 'width' | 'height'>>();

  for (const path of manifest.conversationFiles) {
    const entry = archive.get(path);
    if (!entry) throw new Error('备份中的会话文件缺失，未恢复数据。');
    const read = async () => parseConversation(await readJson(source, entry));
    const conversation = await read();
    for (const image of conversation.messages.flatMap(messageImages)) {
      const imagePath = image.uri.slice(BACKUP_IMAGE_URI.length);
      if (!archive.has(imagePath)) throw new Error('备份中有图片文件缺失，未恢复数据。');
      const { width, height } = image;
      const previous = images.get(imagePath);
      if (previous && (previous.width !== width || previous.height !== height)) throw new Error('同一张备份图片的尺寸记录不一致。');
      expectedFiles.add(imagePath);
      images.set(imagePath, { width, height });
    }
    conversations.push({ id: conversation.id, read });
  }

  if (archive.size !== expectedFiles.size) {
    throw new Error('备份包含未知文件，已取消恢复。');
  }
  return {
    conversations,
    async readImage(path) {
      const entry = archive.get(path);
      if (!entry || !images.has(path)) throw new Error('备份图片恢复失败，请重试。');
      const base64 = strFromU8(await readEntry(source, entry), true);
      if (!isJpegBase64(base64)) throw new Error('备份中有无效图片数据，未恢复数据。');
      return base64;
    },
  };
}

export async function restoreConversationImages(
  conversation: Conversation,
  readImage: RestoredBackup['readImage'],
  saveImage: (base64: string, dimensions: Pick<ImageAttachment, 'width' | 'height'>, size: number) => Promise<ImageAttachment>,
): Promise<void> {
  // Deleting a conversation deletes its files, so each conversation owns its restored copies.
  const localImages = new Map<string, ImageAttachment>();
  for (const message of conversation.messages) {
    if (message.status === 'streaming') {
      message.status = 'cancelled';
      message.error = '备份时回复尚未完成，可以重试。';
    }
    if (!message.image) continue;
    const restored: ImageAttachment[] = [];
    for (const attachment of messageImages(message)) {
      const path = attachment.uri.slice(BACKUP_IMAGE_URI.length);
      let image = localImages.get(path);
      if (!image) {
        const base64 = await readImage(path);
        image = await saveImage(base64, attachment, jpegBytes(base64));
        localImages.set(path, image);
      }
      restored.push(image);
    }
    Object.assign(message, imageFields(restored));
  }
}

export function planBackupImport(history: ChatHistory, imported: BackupConversation[], digest: string): BackupImportItem[] {
  const usedIds = new Set(history.conversations.map((item) => item.id));
  const reservedIds = new Set([...usedIds, ...imported.map((conversation) => conversation.id)]);
  const restoredIds = new Map(history.conversations.filter((item) => item.backupSource?.digest === digest)
    .map((item) => [item.backupSource!.index, item.id]));
  // Resolve every ID before reading bodies. A newer branch can precede its parent in the archive.
  const importedIds = new Map<string, string | undefined>();
  const planned: BackupImportItem[] = [];
  for (const [index, conversation] of imported.entries()) {
    const existing = restoredIds.get(index);
    let id = existing ?? conversation.id;
    if (!existing && usedIds.has(id)) {
      do { id = createId(); } while (reservedIds.has(id));
      reservedIds.add(id);
    }
    importedIds.set(conversation.id, importedIds.has(conversation.id) ? undefined : id);
    if (existing) continue;
    usedIds.add(id);
    planned.push({
      id, source: { digest, index },
      async read() {
        const { fork, ...original } = await conversation.read();
        const parentId = fork && importedIds.get(fork.parentId);
        const title = original.id === id ? original.title : `${original.title}（恢复副本）`;
        return { ...original, id, title, ...(fork && parentId ? { fork: { ...fork, parentId } } : {}) };
      },
    });
  }
  return planned;
}
