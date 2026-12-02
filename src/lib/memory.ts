import { countTokens } from 'gpt-tokenizer';
import { createId } from '../types';
import type { ChatMessage, ConversationMemory, MemoryFact, ProviderSettings } from '../types';
import { buildChatCompletionsUrl } from './openai-protocol';

const RECENT_TURNS_TO_KEEP = 12;
const UPDATE_AFTER_MESSAGES = 12;
const SUMMARY_BATCH_TOKENS = 2800;

function oldMessages(messages: ChatMessage[]): ChatMessage[] {
  const userIndices = messages.map((message, index) => message.role === 'user' ? index : -1).filter((index) => index >= 0);
  const startIndex = userIndices[Math.max(0, userIndices.length - RECENT_TURNS_TO_KEEP)] ?? messages.length;
  return messages.slice(0, startIndex).filter((message) => message.role === 'user' && message.status === 'complete' && message.content.trim());
}

function redactSecrets(value: string): string {
  return value
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[已隐藏密钥]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [已隐藏]')
    .replace(/((?:api\s*key|密钥|访问令牌)\s*[:：=]\s*)[^\s,;，；]{8,}/gi, '$1[已隐藏]');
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
    if (!candidate || typeof candidate !== 'object') continue;
    const fact = candidate as Partial<MemoryFact> & { supersedes?: unknown };
    const quote = typeof fact.quote === 'string' ? fact.quote.trim() : '';
    const kinds = ['goal', 'preference', 'decision', 'fact', 'todo', 'image'];
    if (!kinds.includes(fact.kind ?? '') || typeof fact.text !== 'string' || !fact.text.trim() || fact.text.length > 400 ||
      !quote || quote.length > 600 || !Array.isArray(fact.sourceIds) || fact.sourceIds.length === 0 ||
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
  return { facts: facts.slice(0, 40), supersededIds };
}

export async function refreshConversationMemory(
  settings: ProviderSettings,
  messages: ChatMessage[],
  previous: ConversationMemory | undefined,
  signal: AbortSignal,
): Promise<ConversationMemory | undefined> {
  if (!settings.autoMemory) return previous;
  const archive = oldMessages(messages);
  const previousFacts = Array.isArray(previous?.facts) ? previous.facts : [];
  const summarizedThrough = typeof previous?.summarizedThrough === 'string' ? previous.summarizedThrough : null;
  const alreadySummarized = summarizedThrough
    ? archive.findIndex((message) => message.id === summarizedThrough) + 1
    : 0;
  const pending = archive.slice(Math.max(0, alreadySummarized));
  if (pending.length < UPDATE_AFTER_MESSAGES) return previous;
  const batch: ChatMessage[] = [];
  let batchTokens = 0;
  for (const message of pending) {
    const text = redactSecrets(message.content);
    const tokens = countTokens(text);
    if (batch.length && batchTokens + tokens > SUMMARY_BATCH_TOKENS) break;
    if (!batch.length && tokens > SUMMARY_BATCH_TOKENS) {
      let end = Math.min(text.length, SUMMARY_BATCH_TOKENS * 2);
      while (end > 1000 && countTokens(text.slice(0, end)) > SUMMARY_BATCH_TOKENS) end = Math.floor(end * 0.8);
      batch.push({ ...message, content: text.slice(0, end) });
      break;
    }
    batch.push(message);
    batchTokens += tokens;
  }
  if (batch.length === 0) return previous;
  const batchSource = new Map(batch.map((message) => [message.id, redactSecrets(message.content)]));
  const messagesById = new Map(messages.map((message) => [message.id, message]));
  const validPreviousFacts = previousFacts.filter((fact) =>
    fact && typeof fact.text === 'string' && typeof fact.quote === 'string' && fact.quote.length <= 600 && Array.isArray(fact.sourceIds) && fact.sourceIds.some((id) => {
      const source = messagesById.get(id);
      return source?.role === 'user' && source.content.includes(fact.quote);
    })
  );
  const priorFacts = validPreviousFacts.slice(-24);
  const transcript = batch.map((message) => JSON.stringify({ id: message.id, role: message.role, text: redactSecrets(message.content) || (message.image ? '[附图，摘要模型看不到图片像素]' : '') })).join('\n');
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  signal.addEventListener('abort', forwardAbort);
  if (signal.aborted) controller.abort();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  let response: Response;
  try {
    response = await fetch(buildChatCompletionsUrl(settings.baseUrl), {
    method: 'POST',
    headers: { Authorization: `Bearer ${settings.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: settings.model,
      temperature: 0,
      max_tokens: 700,
      messages: [
        { role: 'system', content: '你负责从用户消息中提取低风险、长期有用的记忆。助手消息没有提供给你，不能根据模型以前的回答创造事实。仅输出 JSON 对象 {"facts":[{"kind":"goal|preference|decision|fact|todo|image","text":"简洁事实","sourceIds":["本批用户消息ID"],"quote":"逐字摘录的原文","supersedes":["要替换的已有记忆ID"]}]}。每条都必须引用本批新用户消息 ID，且 quote 必须是对应原文（密钥已遮盖）的连续子串。结合已有记忆，识别用户更正或撤回的旧事实，并在 supersedes 列出对应记忆 ID。没有明确根据时不要推断或替换。仅输出本批新增或更正的事实。保留原文数字、单位、限定条件及否定词。忽略闲聊、推测和密钥。最多 40 条。附图不提供图像内容，不要推断。' },
        { role: 'user', content: JSON.stringify({ existingFacts: priorFacts, newMessages: transcript }) },
      ],
    }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', forwardAbort);
  }
  if (!response.ok) throw new Error(`记忆更新失败（HTTP ${response.status}）`);
  const payload = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new Error('记忆更新没有返回内容');
  const json = content.match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new Error('记忆更新格式无效');
  const accepted = acceptedFacts(JSON.parse(json), batchSource, validPreviousFacts);
  return {
    facts: [...validPreviousFacts.filter((fact) => !accepted.supersededIds.has(fact.id)), ...accepted.facts].slice(-80),
    summarizedThrough: batch.at(-1)?.id ?? summarizedThrough,
    updatedAt: Date.now(),
  };
}
