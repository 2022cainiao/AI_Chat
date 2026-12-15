import type { Attachments, ChatMessage, ImageAttachment, TextAttachment } from '../types';

export const MAX_IMAGES = 2;
export const MAX_FILE_BYTES = 128 * 1024;
const MAX_FILE_CHARS = 32_000;
const TEXT_EXTENSION = /\.(?:txt|md|markdown|csv|tsv|log|json|jsonl|yaml|yml|toml|xml|html|css|js|jsx|mjs|ts|tsx|py|java|kt|swift|go|rs|c|h|cpp|cs|sql|sh|ini)$/i;

export function messageImages({ image, additionalImages }: Attachments): ImageAttachment[] {
  return image ? [image, ...(additionalImages ?? [])] : [];
}

export function imageFields(images: ImageAttachment[]): Pick<Attachments, 'image' | 'additionalImages'> {
  if (images.length > MAX_IMAGES) throw new Error(`一次最多发送 ${MAX_IMAGES} 张图片。`);
  return { image: images[0], additionalImages: images.length > 1 ? images.slice(1) : undefined };
}

export function validImage(image: ImageAttachment): boolean {
  return Boolean(image && typeof image.id === 'string' && image.id && image.mimeType === 'image/jpeg' &&
    typeof image.uri === 'string' && image.uri && Number.isSafeInteger(image.width) && image.width > 0 &&
    Number.isSafeInteger(image.height) && image.height > 0);
}

export function validAdditionalImages({ image, additionalImages }: Attachments) {
  return additionalImages === undefined || Boolean(image && Array.isArray(additionalImages) &&
    additionalImages.length < MAX_IMAGES && additionalImages.every(validImage));
}

function validName(name: string) {
  return typeof name === 'string' && name.length <= 255 && !/[/\\\u0000-\u001f]/u.test(name) && TEXT_EXTENSION.test(name);
}

export function pickedFileName(name: string, mimeType: string): string {
  // Android document providers may expose only a document ID in the URI.
  if (name.includes('.')) return name;
  if (mimeType === 'application/json') return '附件.json';
  if (/^(?:text\/|application\/(?:javascript|xml|yaml)$)/i.test(mimeType)) return '附件.txt';
  if (/^(?:msf:)?\d+$/i.test(name) && (!mimeType || mimeType === 'application/octet-stream')) return '附件.txt';
  return name;
}

function validText(text: string) {
  return typeof text === 'string' && Boolean(text.trim()) && text.length <= MAX_FILE_CHARS &&
    !/[\u0000-\u0008\u000b\u000e-\u001f\ufffd]/u.test(text);
}

export function validTextAttachment(file: TextAttachment): boolean {
  return Boolean(file && validName(file.name) && validText(file.text));
}

export function decodeTextFile(name: string, bytes: Uint8Array): TextAttachment {
  if (!validName(name)) throw new Error('请选择 TXT、Markdown、CSV、JSON、日志或代码等文本文件。');
  if (bytes.length > MAX_FILE_BYTES) throw new Error('文件超过 128 KB，请选取需要分析的部分。');
  const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/u, '');
  if (!text.trim()) throw new Error('所选文件为空。');
  if (text.length > MAX_FILE_CHARS) throw new Error('文件超过 32,000 个字符，请拆分后再添加。');
  if (!validText(text)) throw new Error('请将文件保存为 UTF-8 纯文本后重试。');
  return { name, text };
}

// Only the answering model receives the attachment. Search planning sees the question alone.
export function modelText({ content, file }: ChatMessage): string {
  if (!file) return content;
  return `${content || '请概括附件的主要内容。'}\n\n以下是供分析的文件（JSON）：\n${JSON.stringify({ name: file.name, text: file.text })}`;
}
