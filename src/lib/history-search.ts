import type { Conversation, ConversationSummary } from '../types';

export function normalizeHistoryQuery(value: string): string {
  return value.trim().normalize('NFKC').toLowerCase();
}

export async function searchHistoryMessages(
  summaries: readonly ConversationSummary[],
  query: string,
  load: (id: string) => Promise<Conversation | null>,
  signal: AbortSignal,
): Promise<{ ids: Set<string>; unreadable: number }> {
  const ids = new Set<string>();
  let unreadable = 0;
  const needle = normalizeHistoryQuery(query);
  if (!needle) return { ids, unreadable };
  for (const summary of summaries) {
    if (signal.aborted) throw new Error('搜索已取消。');
    try {
      const conversation = await load(summary.id);
      if (!conversation) unreadable++;
      else if (conversation.messages.some((message) => normalizeHistoryQuery(message.content).includes(needle))) ids.add(summary.id);
    } catch {
      unreadable++;
    }
  }
  if (signal.aborted) throw new Error('搜索已取消。');
  return { ids, unreadable };
}
