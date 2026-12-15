import { countTokens } from 'gpt-tokenizer';
import { createId } from '../types';
import type { ChatMessage, ConversationMemory, MemoryFact, ProviderSettings } from '../types';
import { buildChatCompletionsUrl } from './openai-protocol';
import { redactSecrets } from './redact-secrets';

const RECENT_TURNS_TO_KEEP = 12;
const UPDATE_AFTER_MESSAGES = 12;
const SUMMARY_BATCH_TOKENS = 2800;
const MAX_QUOTE_LENGTH = 600;

function oldMessages(messages: ChatMessage[]): ChatMessage[] {
  const userIndices = messages.map((message, index) => message.role === 'user' ? index : -1).filter((index) => index >= 0);
  const startIndex = userIndices[Math.max(0, userIndices.length - RECENT_TURNS_TO_KEEP)] ?? messages.length;
  return messages.slice(0, startIndex).filter((message) => message.role === 'user' && message.status === 'complete' && message.content.trim());
}

function firstSegment(text: string, overlapLength: number): string {
  let end = Math.min(text.length, SUMMARY_BATCH_TOKENS * 2);
  while (countTokens(text.slice(0, end)) > SUMMARY_BATCH_TOKENS) end = Math.floor(end * 0.8);
  const sentenceEnd = Math.max(text.lastIndexOf('\n', end - 1), text.lastIndexOf('。', end - 1));
  if (sentenceEnd >= end * 0.75 && sentenceEnd >= overlapLength) end = sentenceEnd + 1;
  return text.slice(0, end).replace(/[\uD800-\uDBFF]$/u, '');
}

function acceptedFacts(
  value: unknown,
  batchSource: Map<string, string>,
  previousFacts: MemoryFact[],
): { facts: MemoryFact[]; supersededIds: Set<string> } {
  const root = value as { facts?: unknown } | null;
  if (!Array.isArray(root?.facts)) throw new Error('摘要格式无效');
  const facts: MemoryFact[] = [];
  const supersededIds = new Set<string>();
  const previousById = new Map(previousFacts.map((fact) => [fact.id, fact]));
  for (const candidate of root.facts) {
    if (facts.length === 40) break;
    if (!candidate || typeof candidate !== 'object') continue;
    const fact = candidate as Partial<MemoryFact> & { supersedes?: unknown };
    const quote = typeof fact.quote === 'string' ? fact.quote.trim() : '';
    const kinds = ['goal', 'preference', 'decision', 'fact', 'todo', 'image'];
    if (!kinds.includes(fact.kind ?? '') || typeof fact.text !== 'string' || !fact.text.trim() || fact.text.length > 400 ||
      !quote || quote.length > MAX_QUOTE_LENGTH || !Array.isArray(fact.sourceIds) || fact.sourceIds.length === 0 ||
      !fact.sourceIds.some((id) => typeof id === 'string' && batchSource.has(id) && batchSource.get(id)!.includes(quote))) continue;
    const sourceIds = [...new Set((fact.sourceIds as string[]).filter((id) => batchSource.has(id) && batchSource.get(id)!.includes(quote)))];
    const supersedes = Array.isArray(fact.supersedes) ? fact.supersedes : [];
    for (const id of supersedes) {
      const previous = typeof id === 'string' ? previousById.get(id) : undefined;
      if (previous && previous.kind === fact.kind) supersededIds.add(previous.id);
    }
    facts.push({
      id: createId(), kind: fact.kind as MemoryFact['kind'], text: redactSecrets(fact.text.trim()),
      quote, sourceIds,
    });
  }
  return { facts, supersededIds };
}

function sameMemoryFact(left: MemoryFact, right: MemoryFact): boolean {
  return left.kind === right.kind && left.text === right.text &&
    (left.quote.includes(right.quote) || right.quote.includes(left.quote)) &&
    left.sourceIds.some((id) => right.sourceIds.includes(id));
}

export async function refreshConversationMemory(
  settings: ProviderSettings,
  messages: ChatMessage[],
  previous: ConversationMemory | undefined,
  signal: AbortSignal,
  onUsage?: (usage: unknown) => void,
): Promise<ConversationMemory | undefined> {
  if (!settings.autoMemory) return previous;
  signal.throwIfAborted();
  const archive = oldMessages(messages);
  const previousFacts = Array.isArray(previous?.facts) ? previous.facts : [];
  const summarizedThrough = typeof previous?.summarizedThrough === 'string' ? previous.summarizedThrough : null;
  const alreadySummarized = summarizedThrough
    ? archive.findIndex((message) => message.id === summarizedThrough) + 1
    : 0;
  const pending = archive.slice(Math.max(0, alreadySummarized));
  const partial = previous?.partialMessage;
  const first = pending[0];
  // The offset is in the redacted text so a segment never exposes part of a masked credential.
  const firstText = partial && first && partial.messageId === first.id ? redactSecrets(first.content) : '';
  const resumeOffset = partial && Number.isSafeInteger(partial.offset) && partial.offset > 0 && partial.offset < firstText.length
    ? partial.offset : 0;
  if (pending.length < UPDATE_AFTER_MESSAGES && !resumeOffset) return previous;
  const batchSource = new Map<string, string>();
  let completedThrough = summarizedThrough;
  let partialMessage: ConversationMemory['partialMessage'];
  let batchTokens = 0;
  for (const message of pending) {
    const offset = message === first ? resumeOffset : 0;
    let start = Math.max(0, offset - MAX_QUOTE_LENGTH);
    if (start > 0 && /[\uDC00-\uDFFF]/u.test(firstText.charAt(start))) start -= 1;
    const text = offset ? firstText.slice(start) : redactSecrets(message.content);
    const tokens = countTokens(text);
    if (batchTokens + tokens > SUMMARY_BATCH_TOKENS) {
      if (batchSource.size) break;
      const segment = firstSegment(text, offset - start);
      batchSource.set(message.id, segment);
      partialMessage = { messageId: message.id, offset: start + segment.length };
      break;
    }
    batchSource.set(message.id, text);
    completedThrough = message.id;
    batchTokens += tokens;
  }
  if (batchSource.size === 0) return previous;
  const messagesById = new Map(messages.map((message) => [message.id, message]));
  const validPreviousFacts = previousFacts.filter((fact) =>
    fact && typeof fact.text === 'string' && typeof fact.quote === 'string' && fact.quote.length <= MAX_QUOTE_LENGTH && Array.isArray(fact.sourceIds) && fact.sourceIds.some((id) => {
      const source = messagesById.get(id);
      return source?.role === 'user' && source.content.includes(fact.quote);
    })
  );
  const priorFacts = validPreviousFacts.slice(-24);
  const transcript = [...batchSource].map(([id, text]) => JSON.stringify({ id, role: 'user', text })).join('\n');
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  signal.addEventListener('abort', forwardAbort);
  if (signal.aborted) controller.abort();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  let receivedResponse = false;
  let usage: unknown;
  try {
    const response = await fetch(buildChatCompletionsUrl(settings.baseUrl), {
      method: 'POST',
      headers: { Authorization: `Bearer ${settings.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: settings.model,
        temperature: 0,
        max_tokens: 700,
        messages: [
          { role: 'system', content: '你负责从用户消息中提取低风险、长期有用的记忆。助手消息没有提供给你，不能根据模型以前的回答创造事实。仅输出 JSON 对象 {"facts":[{"kind":"goal|preference|decision|fact|todo|image","text":"简洁事实","sourceIds":["本批用户消息ID"],"quote":"逐字摘录的原文","supersedes":["要替换的已有记忆ID"]}]}。每条都必须引用本批新用户消息 ID，且 quote 必须是对应原文（密钥已遮盖）的连续子串。结合已有记忆，识别用户更正或撤回的旧事实，并在 supersedes 列出对应记忆 ID。没有明确根据时不要推断或替换。仅输出本批新增或更正的事实。保留原文数字、单位、限定条件及否定词。忽略闲聊、推测和密钥。最多 40 条。附图不提供图像内容，不要推断。' },
          { role: 'user', content: JSON.stringify({ existingFacts: priorFacts, newMessages: transcript,
            ...(resumeOffset ? { note: '第一条消息开头和上一段有重叠。提取跨越分段边界的完整事实，跳过已有的同一事实。' } : {}),
          }) },
        ],
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`记忆更新失败（HTTP ${response.status}）`);
    receivedResponse = true;
    const payload = await response.json() as { usage?: unknown; choices?: Array<{ message?: { content?: string } }> };
    usage = payload.usage;
    controller.signal.throwIfAborted();
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error('记忆更新没有返回内容');
    const json = content.match(/\{[\s\S]*\}/)?.[0];
    if (!json) throw new Error('记忆更新格式无效');
    const accepted = acceptedFacts(JSON.parse(json), batchSource, validPreviousFacts);
    const facts = validPreviousFacts.filter((fact) => !accepted.supersededIds.has(fact.id));
    for (const fact of accepted.facts) {
      if (!facts.some((existing) => sameMemoryFact(existing, fact))) facts.push(fact);
    }
    return {
      facts: facts.slice(-80),
      summarizedThrough: completedThrough,
      ...(partialMessage ? { partialMessage } : {}),
      updatedAt: Date.now(),
    };
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', forwardAbort);
    if (receivedResponse) onUsage?.(usage);
  }
}
