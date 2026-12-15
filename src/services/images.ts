import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';

import { createId } from '../types';
import type { ImageAttachment } from '../types';

export async function pickImages(limit: number): Promise<ImageAttachment[]> {
  if (limit < 1) throw new Error('图片已满，请先移除一张。');
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: limit > 1,
    orderedSelection: limit > 1,
    selectionLimit: limit,
    quality: 1,
  });
  if (result.canceled) {
    return [];
  }
  if (result.assets.length > limit) throw new Error(`本次还可添加 ${limit} 张图片，请重新选择。`);
  const saved: ImageAttachment[] = [];
  try {
    for (const asset of result.assets) saved.push(await saveSelectedImage(asset));
    return saved;
  } catch (error) {
    await Promise.allSettled(saved.map(removeImage));
    throw error;
  }
}

async function saveSelectedImage(asset: ImagePicker.ImagePickerAsset): Promise<ImageAttachment> {
  const actions: ImageManipulator.Action[] = [];
  if (Math.max(asset.width, asset.height) > 1600) {
    actions.push({
      resize: asset.width >= asset.height ? { width: 1600 } : { height: 1600 },
    });
  }
  const image = await ImageManipulator.manipulateAsync(asset.uri, actions, {
    compress: 0.85,
    format: ImageManipulator.SaveFormat.JPEG,
  });
  const id = createId();

  if (!FileSystem.documentDirectory) {
    // The web build is a session-only preview for image attachments.
    return { id, uri: image.uri, width: image.width, height: image.height, mimeType: 'image/jpeg' };
  }
  const directory = `${FileSystem.documentDirectory}attachments/`;
  await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
  const uri = `${directory}${id}.jpg`;
  await FileSystem.copyAsync({ from: image.uri, to: uri });
  return { id, uri, width: image.width, height: image.height, mimeType: 'image/jpeg' };
}

export async function imageToDataUrl(image: ImageAttachment): Promise<string> {
  if (image.uri.startsWith('data:')) {
    return image.uri;
  }
  if (Platform.OS === 'web') {
    const response = await fetch(image.uri);
    const blob = await response.blob();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('图片读取失败，请重新选择图片。'));
      reader.readAsDataURL(blob);
    });
  }
  const encoded = await FileSystem.readAsStringAsync(image.uri, {
    encoding: FileSystem.EncodingType.Base64,
  });
  return `data:${image.mimeType};base64,${encoded}`;
}

export function isDraftImage(image: ImageAttachment) {
  return Boolean(FileSystem.documentDirectory && /^[a-z0-9]+-[a-z0-9]+$/i.test(image.id) &&
    image.uri === `${FileSystem.documentDirectory}attachments/${image.id}.jpg`);
}

export async function removeImage(image: ImageAttachment): Promise<void> {
  const directory = FileSystem.documentDirectory && `${FileSystem.documentDirectory}attachments/`;
  if (directory && image.uri.startsWith(directory) && /^[a-z0-9-]+\.jpg$/i.test(image.uri.slice(directory.length))) {
    await FileSystem.deleteAsync(image.uri, { idempotent: true });
  }
}

export async function saveBackupImage(
  id: string,
  base64: string,
  { width, height }: Pick<ImageAttachment, 'width' | 'height'>,
): Promise<ImageAttachment> {
  if (!FileSystem.documentDirectory) {
    throw new Error('聊天备份恢复只支持手机端文件存储。');
  }
  const directory = `${FileSystem.documentDirectory}attachments/`;
  const uri = `${directory}${id}.jpg`;
  const image: ImageAttachment = { id, uri, width, height, mimeType: 'image/jpeg' };
  try {
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
    await FileSystem.writeAsStringAsync(uri, base64, { encoding: FileSystem.EncodingType.Base64 });
    return image;
  } catch (error) {
    await removeImage(image).catch(() => undefined);
    throw new Error('无法保存恢复的图片，请检查手机存储空间。', { cause: error });
  }
}

export async function removeBackupImages(batchId: string): Promise<void> {
  if (!FileSystem.documentDirectory) return;
  const directory = `${FileSystem.documentDirectory}attachments/`;
  if (!(await FileSystem.getInfoAsync(directory)).exists) return;
  const prefix = `backup-${batchId}-`;
  for (const name of await FileSystem.readDirectoryAsync(directory)) {
    if (name.startsWith(prefix) && /^\d+\.jpg$/.test(name.slice(prefix.length))) {
      await FileSystem.deleteAsync(`${directory}${name}`, { idempotent: true });
    }
  }
}

export async function cleanupOrphanImages(findReferences: (candidates: Set<string>) => Promise<Set<string>>): Promise<void> {
  if (!FileSystem.documentDirectory) return;
  const directory = `${FileSystem.documentDirectory}attachments/`;
  let files: string[];
  try {
    files = await FileSystem.readDirectoryAsync(directory);
  } catch {
    return;
  }
  const expiration = Date.now() - 24 * 60 * 60 * 1000;
  const candidates = new Set<string>();
  for (const file of files) {
    if (!/^[a-z0-9-]+\.jpg$/i.test(file)) continue;
    const uri = `${directory}${file}`;
    const info = await FileSystem.getInfoAsync(uri);
    if (info.exists && !info.isDirectory && info.modificationTime * 1000 < expiration) candidates.add(uri);
  }
  if (candidates.size === 0) return;
  const retained = await findReferences(candidates);
  for (const uri of candidates) {
    if (!retained.has(uri)) await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
  }
}
