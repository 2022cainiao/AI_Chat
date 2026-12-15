import { conversationKey } from './history-records';

type Store = {
  getItem(key: string): Promise<string | null>;
  getAllKeys(): Promise<readonly string[]>;
  multiGet(keys: string[]): Promise<readonly [string, string | null][]>;
  multiSet(entries: [string, string][]): Promise<void>;
  multiRemove(keys: string[]): Promise<void>;
};

// Each UTF-16 code unit needs at most three UTF-8 bytes. Leave room for the
// SQLite cursor's other columns and never separate a surrogate pair.
const PART_LENGTH = 384 * 1024;
const BODY_PREFIX = conversationKey('');
const MARKER = 'ai-chat.parts.v1:';

export function androidHistoryStore(store: Store) {
  const partCounts = new Map<string, number>();

  async function getItem(key: string) {
    const value = await store.getItem(key);
    if (!key.startsWith(BODY_PREFIX) || !value?.startsWith(MARKER)) return value;
    const count = Number(value.slice(MARKER.length));
    if (!Number.isSafeInteger(count) || count < 2 || count > 1024) throw new Error('会话分段记录异常。');
    const parts = Array.from({ length: count }, (_, index) => `${key}:${index}`);
    // Re-read the marker in the same query so a concurrent save cannot mix two layouts.
    const rows = new Map(await store.multiGet([key, ...parts]));
    if (rows.get(key) !== value) throw new Error('会话正在更新，请稍后重试。');
    if (parts.some((part) => !rows.get(part))) throw new Error('会话分段缺失。');
    partCounts.set(key, count);
    return parts.map((part) => rows.get(part)).join('');
  }

  async function multiSet(entries: [string, string][]) {
    const batch: [string, string][] = [];
    const counts = new Map<string, number>();
    for (const [key, value] of entries) {
      if (!key.startsWith(BODY_PREFIX) || value.length <= PART_LENGTH) {
        batch.push([key, value]);
        if (partCounts.has(key)) counts.set(key, 0);
        continue;
      }
      let count = 0;
      for (let start = 0; start < value.length;) {
        let end = Math.min(start + PART_LENGTH, value.length);
        if (end < value.length && /[\uD800-\uDBFF]/u.test(value[end - 1])) end--;
        batch.push([`${key}:${count++}`, value.slice(start, end)]);
        start = end;
      }
      counts.set(key, count);
      batch.push([key, MARKER + count]);
    }
    // Android commits every part, the marker and the history index atomically.
    await store.multiSet(batch);
    const obsolete: string[] = [];
    for (const [key, count] of counts) {
      const previous = partCounts.get(key) ?? 0;
      for (let i = count; i < previous; i++) obsolete.push(`${key}:${i}`);
      if (count) partCounts.set(key, count);
      else partCounts.delete(key);
    }
    // A later deletion also sweeps any leftover parts after an interrupted cleanup.
    if (obsolete.length) await store.multiRemove(obsolete).catch(() => undefined);
  }

  async function multiRemove(keys: string[]) {
    const bodies = new Set(keys.filter((key) => key.startsWith(BODY_PREFIX)));
    const removed = [...keys];
    if (bodies.size) {
      // conversationKey encodes colons inside IDs, leaving this delimiter unambiguous.
      for (const key of await store.getAllKeys()) {
        const separator = key.lastIndexOf(':');
        if (separator >= 0 && bodies.has(key.slice(0, separator))) removed.push(key);
      }
    }
    await store.multiRemove(removed);
    for (const key of bodies) partCounts.delete(key);
  }

  return {
    getItem, multiSet, multiRemove,
    setItem: (key: string, value: string) => multiSet([[key, value]]),
    removeItem: (key: string) => multiRemove([key]),
  };
}
