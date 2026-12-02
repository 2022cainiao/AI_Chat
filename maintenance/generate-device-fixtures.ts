import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from 'fflate';
import { MAX_BACKUP_BYTES, writeChatBackupArchive } from '../src/lib/backup-format';
import type { ChatMessage, Conversation, ImageAttachment } from '../src/types';

const output = join(__dirname, 'device-fixtures');
const sampleDate = Date.UTC(2026, 11, 2);
const imageWidth = 320;
const imageHeight = 240;

function image(number: number): ImageAttachment {
  const id = `fixture-image-${number}`;
  return { id, uri: `file:///fixture/${id}.jpg`, width: imageWidth, height: imageHeight, mimeType: 'image/jpeg' };
}

function* conversations(count: number, longTurns: number): Generator<Conversation> {
  for (let index = 1; index <= count; index++) {
    const id = `device-fixture-${index}`;
    const turns = index === 1 ? longTurns : 5;
    const startedAt = sampleDate - index * 60_000;
    const messages: ChatMessage[] = [];
    for (let turn = 1; turn <= turns; turn++) {
      let attachment: ImageAttachment | undefined;
      if (count === 2 && turn === 1) attachment = image(1);
      if (count > 2 && index === 1 && turn <= 100) attachment = image(turn);
      if (count > 2 && index >= 2 && index <= 101 && turn === 1) attachment = image(99 + index);
      messages.push({
        id: `user-${turn}`, role: 'user', status: 'complete',
        content: `第 ${index} 段会话，第 ${turn} 轮。请保留 42.5 毫米的标称尺寸、暂定日期和原文依据。${index === count && turn === turns ? ' 正文检索词 MESA-742。' : ''}`,
        image: attachment,
      }, {
        id: `assistant-${turn}`, role: 'assistant', status: 'complete', provider: 'openai', model: 'fixture-model',
        content: `记录 ${index}/${turn}。客户要求记录尺寸为 42.5 毫米，日期是暂定安排。后续应以最新用户消息为准。`,
      });
    }
    yield {
      id, title: index === 1 ? '容量基准 001 长会话' : `容量基准 ${String(index).padStart(3, '0')}`,
      updatedAt: startedAt, messages,
      memory: index === 1 ? {
        updatedAt: startedAt, summarizedThrough: 'user-1', facts: [{
          id: 'fixture-fact-1', kind: 'fact', text: '标称尺寸是 42.5 毫米。',
          sourceIds: ['user-1'], quote: '42.5 毫米的标称尺寸',
        }],
      } : undefined,
    };
  }
}

async function exportFixture(name: string, records: Iterable<Conversation>, imageBase64: string): Promise<void> {
  const file = openSync(join(output, name), 'w');
  try {
    await writeChatBackupArchive(records, async () => imageBase64, (bytes) => {
      for (let offset = 0; offset < bytes.byteLength;) offset += writeSync(file, bytes, offset, bytes.byteLength - offset);
    });
  } finally {
    closeSync(file);
  }
}

function* boundaryConversations(count: number): Generator<Conversation> {
  for (let index = 1; index <= count; index++) {
    const id = `boundary-image-${index}`;
    yield {
      id, title: `归档容量 ${index}`, updatedAt: sampleDate - index * 60_000,
      messages: [{
        id: 'user-1', role: 'user', status: 'complete', content: '归档容量测试图片。',
        image: { id, uri: `file:///fixture/${id}.jpg`, width: 768, height: 768, mimeType: 'image/jpeg' },
      }],
    };
  }
}

function exportOverLimitFixture(name: string, compress: boolean): void {
  const file = openSync(join(output, name), 'w');
  const zip = new Zip((error, bytes) => {
    if (error) throw error;
    for (let offset = 0; offset < bytes.byteLength;) offset += writeSync(file, bytes, offset, bytes.byteLength - offset);
  });
  try {
    const manifest = new ZipPassThrough('manifest.json');
    zip.add(manifest);
    manifest.push(strToU8(JSON.stringify({
      format: 'ai-chat-backup', version: 1, createdAt: sampleDate, conversationFiles: [],
    })), true);
    const entry = compress ? new ZipDeflate('padding.bin', { level: 1 }) : new ZipPassThrough('padding.bin');
    zip.add(entry);
    const chunk = new Uint8Array(1024 * 1024);
    for (let size = 0; size < MAX_BACKUP_BYTES; size += chunk.byteLength) entry.push(chunk);
    entry.push(new Uint8Array(1), true);
    zip.end();
  } finally {
    closeSync(file);
  }
}

async function main() {
  const input = process.argv[2];
  if (!input) throw new Error('Please run the PowerShell fixture generator.');
  mkdirSync(output, { recursive: true });
  if (process.argv[3] === 'boundary') {
    const imageBase64 = readFileSync(input).toString('base64');
    const count = Math.floor((MAX_BACKUP_BYTES - 2 * 1024 * 1024) / (imageBase64.length + 1024));
    await exportFixture('near-expansion-limit.zip', boundaryConversations(count), imageBase64);
    exportOverLimitFixture('over-file-limit.zip', false);
    exportOverLimitFixture('over-expansion-limit.zip', true);
    return;
  }
  await exportFixture('smoke.zip', conversations(2, 5), input);
  await exportFixture('capacity-500.zip', conversations(500, 500), input);
  const smoke = readFileSync(join(output, 'smoke.zip'));
  writeFileSync(join(output, 'invalid.zip'), smoke.subarray(0, -12));
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
