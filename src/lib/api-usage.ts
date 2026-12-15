import type { ProviderId } from '../types';
import { redactSecrets } from './redact-secrets';

export type TokenUsage = { input: number; output: number };
export type UsageListener = (usage: unknown) => void;
type ModelUsage = TokenUsage & { provider: ProviderId; model: string; responses: number; reported: number };
export type DailyUsage = ModelUsage & { day: string };
export type UsagePeriod = '今天' | '本月' | '近 90 天';

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function reportedTokens(value: unknown): TokenUsage | undefined {
  if (!value || typeof value !== 'object') return;
  const data = value as Record<string, unknown>;
  const input = data.input_tokens ?? data.prompt_tokens;
  const output = data.output_tokens ?? data.completion_tokens;
  if (count(input) && count(output) && count(input + output)) return { input, output };
}

function localDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function firstDay(period: UsagePeriod, now: Date) {
  const date = new Date(now);
  if (period === '本月') date.setDate(1);
  if (period === '近 90 天') date.setDate(date.getDate() - 89);
  return localDay(date);
}

export function usageEntry(provider: ProviderId, model: string, usage: unknown, keys: string[], now = new Date()): DailyUsage {
  const tokens = reportedTokens(usage);
  return {
    day: localDay(now), provider, model: redactSecrets(model.trim(), keys).slice(0, 256) || '未知模型',
    responses: 1, reported: tokens ? 1 : 0, input: tokens?.input ?? 0, output: tokens?.output ?? 0,
  };
}

function addUsage(target: ModelUsage, row: ModelUsage) {
  target.input += row.input;
  target.output += row.output;
  target.responses += row.responses;
  target.reported += row.reported;
}

export function usageForPeriod(history: DailyUsage[], period: UsagePeriod, now = new Date()) {
  const from = firstDay(period, now);
  const to = localDay(now);
  return history.filter(({ day }) => day >= from && day <= to);
}

export function summarizeUsage(history: DailyUsage[], period: UsagePeriod, now = new Date()) {
  const models = new Map<string, ModelUsage>();
  for (const { day, ...row } of usageForPeriod(history, period, now)) {
    const id = `${row.provider}/${row.model}`;
    const existing = models.get(id);
    if (existing) addUsage(existing, row);
    else models.set(id, row);
  }
  return [...models.values()].sort((a, b) => b.input + b.output - a.input - a.output);
}

const STORAGE_KEY = 'ai-chat.model-usage.v1';
type Store = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
};

export async function readApiUsage(store: Store, now = new Date()): Promise<DailyUsage[]> {
  const raw = await store.getItem(STORAGE_KEY);
  if (raw === null) return [];
  const rows: DailyUsage[] = JSON.parse(raw);
  if (!Array.isArray(rows) || !rows.every((row) => row && typeof row.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.day) &&
    (row.provider === 'openai' || row.provider === 'deepseek') && typeof row.model === 'string' &&
    count(row.input) && count(row.output) && count(row.responses) && count(row.reported) && row.reported <= row.responses)) {
    throw new Error('用量记录格式异常。');
  }
  const cutoff = firstDay('近 90 天', now);
  return rows.filter(({ day }) => day >= cutoff);
}

export async function appendApiUsage(store: Store, entry: DailyUsage, now = new Date()) {
  const rows = await readApiUsage(store, now);
  const existing = rows.find((row) => row.day === entry.day && row.provider === entry.provider && row.model === entry.model);
  if (existing) addUsage(existing, entry);
  else rows.push(entry);
  await store.setItem(STORAGE_KEY, JSON.stringify(rows));
}
