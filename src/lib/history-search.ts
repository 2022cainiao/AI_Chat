import type { ChatMessage, Conversation, ConversationSummary } from '../types';

export type HistoryMatches = { messageIds: string[]; snippet: string };
export type HistorySearchResult = { ids: Set<string>; matches: Map<string, HistoryMatches>; unreadable: number };

export function normalizeHistoryQuery(value: string): string {
  return value.trim().normalize('NFKC').toLowerCase();
}

function matchSnippet(message: ChatMessage, needle: string): string | undefined {
  const fields = message.file ? [message.content, message.file.name, message.file.text] : [message.content];
  for (const field of fields) {
    const text = field.trim().normalize('NFKC');
    const index = text.toLowerCase().indexOf(needle);
    if (index < 0) continue;
    const start = Math.max(0, index - 22);
    const end = index + needle.length + 38;
    const excerpt = text.slice(start, end).replace(/\s+/gu, ' ');
    return `${start ? '…' : ''}${excerpt}${end < text.length ? '…' : ''}`;
  }
}

export async function searchHistoryMessages(
  summaries: readonly ConversationSummary[],
  query: string,
  load: (id: string) => Promise<Conversation | null>,
  signal: AbortSignal,
): Promise<HistorySearchResult> {
  const ids = new Set<string>();
  const matches = new Map<string, HistoryMatches>();
  let unreadable = 0;
  const needle = normalizeHistoryQuery(query);
  if (!needle) return { ids, matches, unreadable };
  for (const summary of summaries) {
    if (signal.aborted) throw new Error('搜索已取消。');
    try {
      const conversation = await load(summary.id);
      if (!conversation) {
        unreadable++;
        continue;
      }
      const messageIds: string[] = [];
      let snippet = '';
      for (let index = conversation.messages.length - 1; index >= 0; index--) {
        const message = conversation.messages[index];
        const match = matchSnippet(message, needle);
        if (match === undefined) continue;
        if (!messageIds.length) snippet = match;
        messageIds.push(message.id);
      }
      if (messageIds.length) {
        ids.add(summary.id);
        matches.set(summary.id, { messageIds, snippet });
      }
    } catch {
      unreadable++;
    }
  }
  if (signal.aborted) throw new Error('搜索已取消。');
  return { ids, matches, unreadable };
}
