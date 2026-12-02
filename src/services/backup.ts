import { Directory, File, FileMode, Paths } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';

import { MAX_BACKUP_BYTES, readChatBackupArchive, writeChatBackupArchive } from '../lib/backup-format';
import type { BackupImportResult, RestoredBackup } from '../lib/backup-format';
import { loadConversation } from './storage';
import { createId } from '../types';
import type { Conversation, ConversationSummary } from '../types';

const CACHE_LIFETIME_MS = 24 * 60 * 60 * 1000;
const COPY_CHUNK_BYTES = 256 * 1024;

function assertPhonePlatform(): void {
  if (Platform.OS === 'web') {
    throw new Error('聊天备份的文件导出和恢复目前仅支持手机端。');
  }
}

async function readImageAsBase64(uri: string): Promise<string> {
  if (uri.startsWith('data:')) {
    const separator = uri.indexOf(',');
    if (separator < 0 || !uri.slice(0, separator).endsWith(';base64')) {
      throw new Error('备份中有无法读取的图片格式。');
    }
    return uri.slice(separator + 1);
  }
  const info = await FileSystem.getInfoAsync(uri);
  if (!info.exists || info.isDirectory) throw new Error('无法找到备份中的本地图片。');
  if (info.size > MAX_BACKUP_BYTES * 3 / 4) throw new Error('备份中的图片超过大小上限。');
  return FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
}

async function* loadBackupConversations(conversations: readonly ConversationSummary[]): AsyncGenerator<Conversation> {
  for (const summary of conversations) {
    const conversation = await loadConversation(summary.id);
    if (!conversation) throw new Error(`无法读取“${summary.title}”，已取消备份。`);
    yield conversation;
  }
}

function deleteCacheFile(file: File): void {
  try {
    file.delete();
  } catch {
    // The OS can reclaim a backup left in cache.
  }
}

function backupCache(name: string): Directory {
  const directory = new Directory(Paths.cache, name);
  directory.create({ idempotent: true, intermediates: true });
  const expiration = Date.now() - CACHE_LIFETIME_MS;
  for (const cached of directory.list()) {
    if (cached instanceof File && (cached.modificationTime ?? expiration) < expiration) deleteCacheFile(cached);
  }
  return directory;
}

export async function exportChatBackup(conversations: readonly ConversationSummary[], apiKeys: readonly string[]): Promise<void> {
  assertPhonePlatform();
  if (!(await Sharing.isAvailableAsync())) throw new Error('此设备没有可用的系统分享功能。');

  const directory = backupCache('chat-backup-shares');
  const fileName = `ai-chat-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.zip`;
  const file = new File(directory, fileName);
  let shared = false;
  try {
    file.create();
    const output = file.open(FileMode.WriteOnly);
    try {
      await writeChatBackupArchive(
        loadBackupConversations(conversations), readImageAsBase64, (bytes) => output.writeBytesSync(bytes), apiKeys,
      );
    } finally {
      output.close();
    }
    await Sharing.shareAsync(file.uri, {
      mimeType: 'application/zip',
      UTI: 'public.zip',
      dialogTitle: '导出 AI Chat 聊天备份',
    });
    shared = true;
  } finally {
    // Share targets can continue reading after the system share UI closes.
    if (!shared) deleteCacheFile(file);
  }
}

async function copyToBackupCache(file: File, cachedFile: File): Promise<number> {
  if (file.size > MAX_BACKUP_BYTES) throw new Error('备份文件超过 100 MB，已取消恢复。');
  let input;
  try {
    input = file.open(FileMode.ReadOnly);
  } catch (cause) {
    throw new Error('无法读取所选文件，请先保存到手机再试。', { cause });
  }
  try {
    const available = input.size;
    if (!available) throw new Error('无法读取备份文件，或文件内容为空。');
    if (available > MAX_BACKUP_BYTES) throw new Error('备份文件超过 100 MB，已取消恢复。');
    if (available > Paths.availableDiskSpace) throw new Error('手机存储空间不足，无法读取这份备份。');
    cachedFile.create();
    const output = cachedFile.open(FileMode.WriteOnly);
    try {
      for (let copied = 0; copied < available;) {
        const length = Math.min(COPY_CHUNK_BYTES, available - copied);
        const bytes = await input.readBytes(length);
        if (bytes.byteLength !== length) throw new Error('读取时备份文件发生变化，请重新选择文件。');
        await output.writeBytes(bytes);
        copied += length;
      }
      if ((await input.readBytes(1)).byteLength !== 0) throw new Error('读取时备份文件发生变化，请重新选择文件。');
    } finally {
      output.close();
    }
    return available;
  } finally {
    input.close();
  }
}

export async function importChatBackup(
  commit: (backup: RestoredBackup, digest: string) => Promise<BackupImportResult>,
): Promise<BackupImportResult | null> {
  assertPhonePlatform();
  const selection = await File.pickFileAsync({ mimeTypes: ['application/zip', 'application/x-zip-compressed'] });
  if (selection.canceled) return null;

  const cached = new File(backupCache('chat-backup-imports'), `${createId()}.zip`);
  try {
    const size = await copyToBackupCache(selection.result, cached);
    const digest = await cached.digest('SHA-256');
    const input = cached.open(FileMode.ReadOnly);
    try {
      const backup = await readChatBackupArchive({
        size,
        read: (offset, length) => {
          input.offset = offset;
          return input.readBytes(length);
        },
      });
      return await commit(backup, digest);
    } finally {
      input.close();
    }
  } finally {
    deleteCacheFile(cached);
  }
}
