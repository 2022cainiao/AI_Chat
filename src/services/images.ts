import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';

import { createId } from '../types';
import type { ImageAttachment } from '../types';

export async function pickImage(): Promise<ImageAttachment | null> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: false,
    quality: 1,
  });
  if (result.canceled) {
    return null;
  }

  const asset = result.assets[0];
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

export async function removeImage(image: ImageAttachment): Promise<void> {
  if (FileSystem.documentDirectory && image.uri.startsWith(FileSystem.documentDirectory)) {
    await FileSystem.deleteAsync(image.uri, { idempotent: true });
  }
}

export async function cleanupOrphanImages(attachments: ImageAttachment[]): Promise<void> {
  if (!FileSystem.documentDirectory) return;
  const directory = `${FileSystem.documentDirectory}attachments/`;
  let files: string[];
  try {
    files = await FileSystem.readDirectoryAsync(directory);
  } catch {
    return;
  }
  const retainedFiles = new Set(
    attachments
      .filter((image) => image.uri.startsWith(directory))
      .map((image) => image.uri.slice(directory.length)),
  );
  const orphanCandidates = files.filter((file) => file.toLowerCase().endsWith('.jpg') && !retainedFiles.has(file));
  const expiration = Date.now() - 24 * 60 * 60 * 1000;
  await Promise.all(orphanCandidates.map(async (file) => {
    const uri = `${directory}${file}`;
    const info = await FileSystem.getInfoAsync(uri);
    if (info.exists && info.modificationTime * 1000 < expiration) {
      await FileSystem.deleteAsync(uri, { idempotent: true });
    }
  }));
}
