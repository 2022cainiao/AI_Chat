import { File, FileMode } from 'expo-file-system';
import { Platform } from 'react-native';
import { decodeTextFile, MAX_FILE_BYTES, pickedFileName } from '../lib/attachments';
import type { TextAttachment } from '../types';

function chooseWebFile(): Promise<globalThis.File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

export async function pickTextFile(): Promise<TextAttachment | null> {
  if (Platform.OS === 'web') {
    const file = await chooseWebFile();
    if (!file) return null;
    const bytes = await file.slice(0, MAX_FILE_BYTES + 1).arrayBuffer();
    return decodeTextFile(file.name, new Uint8Array(bytes));
  }
  const selection = await File.pickFileAsync({});
  if (selection.canceled) return null;
  const file = selection.result;
  let bytes: Uint8Array;
  try {
    const input = file.open(FileMode.ReadOnly);
    try {
      bytes = await input.readBytes(MAX_FILE_BYTES + 1);
      if (input.size && bytes.length < Math.min(input.size, MAX_FILE_BYTES + 1)) {
        throw new Error('读取不完整');
      }
    } finally {
      input.close();
    }
  } catch (cause) {
    throw new Error('未能完整读取文件，请先保存到手机后重试。', { cause });
  }
  const name = file.uri.startsWith('content://') ? pickedFileName(file.name, file.type) : file.name;
  return decodeTextFile(name, bytes);
}
