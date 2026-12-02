export const EXA_MONTHLY_LIMIT = 2000;
export const EXA_USAGE_KEY = 'ai-chat.exa-usage.v1';

export type ExaUsage = { month: string; count: number };
type UsageStore = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
};

export function isExaMonthlyLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= EXA_MONTHLY_LIMIT;
}

function monthOf(date: Date): string {
  return date.toISOString().slice(0, 7);
}

export function exaUsageCount(usage: ExaUsage, now = new Date()): number {
  return usage.month >= monthOf(now) ? usage.count : 0;
}

export async function readExaUsage(store: UsageStore, now = new Date()): Promise<ExaUsage> {
  try {
    const raw = await store.getItem(EXA_USAGE_KEY);
    if (raw === null) return { month: monthOf(now), count: 0 };
    const usage = JSON.parse(raw) as Partial<ExaUsage> | null;
    if (typeof usage?.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(usage.month) &&
      typeof usage.count === 'number' && Number.isSafeInteger(usage.count) && usage.count >= 0) {
      return { month: usage.month, count: usage.count };
    }
  } catch {
    // Do not reset a usage record we could not read.
  }
  throw new Error('无法读取本机 Exa 用量。请重启后再试，或使用普通聊天。');
}

export function assertExaBudget(count: number, limit: number): void {
  if (!isExaMonthlyLimit(limit) || count >= limit) {
    throw new Error('本月已达到本机 Exa 搜索上限。请关闭联网搜索，或在设置中调整上限。');
  }
}

export async function reserveExaSearch(store: UsageStore, limit: number, signal: AbortSignal, now = new Date()): Promise<ExaUsage> {
  signal.throwIfAborted();
  const previous = await readExaUsage(store, now);
  const month = monthOf(now);
  const count = exaUsageCount(previous, now);
  assertExaBudget(count, limit);
  signal.throwIfAborted();
  // Keep the recorded period if the device clock moves backward.
  const next = { month: previous.month > month ? previous.month : month, count: count + 1 };
  try {
    await store.setItem(EXA_USAGE_KEY, JSON.stringify(next));
  } catch {
    throw new Error('无法保存本机 Exa 用量。请检查设备存储，或使用普通聊天。');
  }
  return next;
}
