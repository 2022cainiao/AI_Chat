import { countTokens } from 'gpt-tokenizer';
import type { ChatMessage, ContextSummary, ConversationMemory, MemoryFact, ProviderSettings } from '../types';

const IMAGE_TOKEN_ESTIMATE = 1800;
const IMAGE_TEXT = '（较早消息中的图片未附在本次请求中。）';
const MEMORY_HEADER = '以下记忆来自用户较早的原文。引号内是原文依据，摘要只用于索引，可能有损。回答事实时以引号内原文为准，不要从摘要扩展推断。记忆按时间从旧到新排列，冲突时优先较新的用户原文，当前消息中的明确更正优先。';
export const USER_CORRECTION_GUIDANCE = '沿用当前问题指向的对话原文。对象、版本、日期或其他条件有冲突时，以该对象最近一次明确的用户更正为准。用户换了话题时只沿用仍适用的条件。';
const MAX_RECENT_TURNS = 12;
const MAX_IMAGES = 2;
const FOLLOW_UP = /^(?:那(?:么|[，,\s]|(?=还|再|什么|这个|该|怎么))|所以[，,\s]|这个|那个|这些|那些|那几个|它|上面|刚才|前面|之前|上一条|继续)|(?:刚才|前面|之前)(?:说的|提到的)|^(?:呢|怎么样|是真的吗|是什么|怎么做|什么时候(?:生效)?)[？?。！!\s]*$|\b(?:what about (?:it|that|this)|(?:does|will|can) (?:it|that|this) still|the previous (?:version|one|example))\b/iu;
const CORRECTION = /更正|纠正|改成|改用|应为|应该是|(?:是|用).{1,35}[，,\s]*不是|不是.{1,35}(?:而是|是)|\b(?:correction|actually|I meant|instead of)\b/iu;
const FOLLOW_UP_FILLERS = /^那|那么|这个|那个|这些|那些|刚才|之前|上面|前面|继续|用法|还能|可以|能否|能用|用吗|怎么|如何|有没有|什么时候|什么|是否|生效|写法|情况|\b(?:what|how|when|about|still|does|can|the|this|that|it|previous)\b/giu;
const TOPIC_FILLERS = new Set(['的', '了', '和', '是', '吗', '用', '版', '改', '改用', '更正', '版本', 'actually', 'correction', 'use', 'version']);

function textTokens(text: string): number {
  return countTokens(text);
}

export function estimateMessageTokens(message: ChatMessage): number {
  return 4 + textTokens(message.content) + (message.image ? IMAGE_TOKEN_ESTIMATE : 0);
}

function estimateAll(messages: ChatMessage[], memoryText: string): number {
  return 12 + textTokens(memoryText) + messages.reduce((total, message) => total + estimateMessageTokens(message), 0);
}

export function searchTerms(value: string): string[] {
  const pieces = value.toLocaleLowerCase().match(/[\p{Script=Han}]+|[\p{L}\p{N}]+/gu) ?? [];
  return pieces.flatMap((piece) => {
    if (!/\p{Script=Han}/u.test(piece)) return [piece];
    const characters = [...piece];
    return characters.length === 1 ? characters : characters.slice(0, -1).map((character, index) => `${character}${characters[index + 1]}`);
  });
}

function turns(messages: ChatMessage[]): ChatMessage[][] {
  const result: ChatMessage[][] = [];
  messages.forEach((message) => {
    if (message.role === 'user') result.push([message]);
    else if (result.length) result[result.length - 1].push(message);
  });
  return result;
}

export function isFollowUp(question: string): boolean {
  return FOLLOW_UP.test(question.trim());
}

export function bareVersionCorrection(text: string): string | undefined {
  const normalized = text.normalize('NFKC').trim();
  return /^(?:(?:更正|纠正|actually|correction)[：:,，\s]*(?:改用|改成|应为|应该是|use\s+)?|改用|改成|应为|应该是)\s*(?:版本\s*|v\s*)?(\d{1,3}(?:\.\d+){0,2})(?:\s*版)?[。.!！]?$/iu.exec(normalized)?.[1];
}

export function referencedTurns(history: ChatMessage[], question: string): ChatMessage[][] {
  if (!isFollowUp(question)) return [];
  const topicTerms = (text: string) => [...new Set(searchTerms(text.replace(FOLLOW_UP_FILLERS, ' ')))].filter((term) => !TOPIC_FILLERS.has(term));
  const query = topicTerms(question);
  const previousTurns = turns(history);
  const candidates = (query.length ? previousTurns : previousTurns.slice(-MAX_RECENT_TURNS))
    .filter(([user]) => topicTerms(user.content).length || user.image);
  const related = (text: string, terms: string[]) => {
    const available = new Set(topicTerms(text));
    const shared = terms.filter((term) => available.has(term));
    return shared.some((term) => /^[a-z][a-z0-9]{2,}$/u.test(term)) || shared.length >= Math.min(2, Math.max(1, terms.length));
  };
  const latest = candidates.at(-1);
  const namedTopic = candidates.findLast((turn) => related(turn[0].content, query))
    ?? candidates.slice(-MAX_RECENT_TURNS).findLast((turn) => related(turn.slice(1).map(({ content }) => content.slice(0, 1500)).join(' '), query));
  const anchor = namedTopic ?? latest;
  if (!anchor) return [];

  // Resolve named follow-ups across intervening turns without carrying an unrelated correction forward.
  const topic = topicTerms(anchor[0].content);
  const correction = previousTurns.findLast(([user], index) => {
    if (!CORRECTION.test(user.content)) return false;
    if (related(user.content, topic)) return true;
    const priorUser = previousTurns[index - 1]?.[0];
    return Boolean(priorUser && bareVersionCorrection(user.content) && related(priorUser.content, topic));
  });
  const preceding = candidates.slice(0, candidates.indexOf(anchor));
  const previous = preceding.findLast(([user]) => related(user.content, topic));
  const support = correction && correction !== anchor ? correction
    : previous ?? (CORRECTION.test(anchor[0].content) ? preceding.at(-1) : undefined);
  return previousTurns.filter((turn) => turn === anchor || turn === support);
}

function retrieveTurns(query: string, candidates: ChatMessage[][]): ChatMessage[][] {
  const queryTerms = [...new Set(searchTerms(query))];
  if (queryTerms.length === 0 || candidates.length === 0) return [];
  const documents = candidates.map((turn) => searchTerms(turn.filter((message) => message.role === 'user').map((message) => message.content).join(' ')));
  const termSets = documents.map((document) => new Set(document));
  const averageLength = Math.max(1, documents.reduce((sum, document) => sum + document.length, 0) / documents.length);
  const documentFrequency = new Map(queryTerms.map((term) => [term, termSets.filter((document) => document.has(term)).length]));
  const scores = documents.map((document) => {
    const frequency = new Map<string, number>();
    document.forEach((term) => frequency.set(term, (frequency.get(term) ?? 0) + 1));
    return queryTerms.reduce((sum, term) => {
      const count = frequency.get(term) ?? 0;
      if (!count) return sum;
      const df = documentFrequency.get(term) ?? 0;
      const inverse = Math.log(1 + (candidates.length - df + 0.5) / (df + 0.5));
      return sum + inverse * (count * 2.5) / (count + 1.5 * (0.25 + 0.75 * document.length / averageLength));
    }, 0);
  });
  const selected: number[] = [];
  while (selected.length < 2) {
    let best = -1;
    let bestScore = 0;
    scores.forEach((score, index) => {
      if (selected.includes(index) || score === 0) return;
      const redundancy = selected.reduce((max, chosen) => {
        const overlap = [...termSets[index]].filter((term) => termSets[chosen].has(term)).length;
        return Math.max(max, overlap / Math.max(1, new Set([...termSets[index], ...termSets[chosen]]).size));
      }, 0);
      const adjusted = score * 0.72 - redundancy * 0.28;
      if (adjusted > bestScore) { best = index; bestScore = adjusted; }
    });
    if (best < 0) break;
    selected.push(best);
  }
  return selected.sort((left, right) => left - right).map((index) => candidates[index]);
}

function validFacts(memory: ConversationMemory | undefined, messages: ChatMessage[]): MemoryFact[] {
  if (!memory || !Array.isArray(memory.facts)) return [];
  const byId = new Map(messages.map((message) => [message.id, message]));
  return memory.facts.filter((fact) => {
    if (!fact || typeof fact.text !== 'string' || fact.text.length > 400 || typeof fact.quote !== 'string' || !fact.quote || fact.quote.length > 600 || !Array.isArray(fact.sourceIds)) return false;
    return fact.sourceIds.some((id) => {
      const source = byId.get(id);
      return source?.role === 'user' && source.content.includes(fact.quote);
    });
  });
}

function getMemoryText(facts: MemoryFact[]): string {
  if (facts.length === 0) return '';
  const lines = facts.slice(-40).map((fact) => `- [${fact.kind}] ${fact.text} (原文依据：${fact.quote})`);
  return `${MEMORY_HEADER}\n${lines.join('\n')}`;
}

export type PreparedContext = { messages: ChatMessage[]; systemContext: string; summary: ContextSummary };

export function usableInputBudget(inputBudgetTokens: number): number {
  return Math.floor(Math.max(2000, Math.min(256000, inputBudgetTokens || 6000)) * 0.85);
}

export function prepareContext(
  source: ChatMessage[],
  settings: Pick<ProviderSettings, 'inputBudgetTokens' | 'autoMemory'>,
  memory?: ConversationMemory,
  additionalInput = '',
): PreparedContext {
  const budget = usableInputBudget(settings.inputBudgetTokens);
  const additionalTokens = additionalInput ? textTokens(additionalInput) : 0;
  const facts = settings.autoMemory ? validFacts(memory, source).slice(-40) : [];
  const current = source.at(-1);
  const older = source.slice(0, -1);
  const recentUsers = older.filter((message) => message.role === 'user').slice(-MAX_RECENT_TURNS);
  const recentStart = recentUsers[0] ? older.findIndex((message) => message.id === recentUsers[0].id) : older.length;
  const recent = older.slice(Math.max(0, recentStart));
  const archived = older.slice(0, Math.max(0, recentStart));
  const query = current?.content ?? '';
  const referenced = referencedTurns(older, query);
  const protectedIds = new Set(referenced.flatMap((turn) => turn.map(({ id }) => id)));
  const retrievedTurns = retrieveTurns(query, turns(archived));
  const ranked = retrievedTurns.flat();
  const retrievedIds = new Set(ranked.map((message) => message.id));
  const recentIds = new Set(recent.map((message) => message.id));
  const recentWithRetrieved = older.filter(({ id }) => retrievedIds.has(id) || recentIds.has(id) || protectedIds.has(id));
  const imageCount = (messages: ChatMessage[]) => messages.filter((message) => message.image).length;
  const trimImages = (messages: ChatMessage[], maxImages: number) => {
    const withImages = messages.filter(({ image }) => image).reverse();
    const retained = new Set([
      ...withImages.filter(({ id }) => protectedIds.has(id)),
      ...withImages.filter(({ id }) => !protectedIds.has(id)),
    ].slice(0, maxImages).map(({ id }) => id));
    return messages.map((message) => {
      if (!message.image || retained.has(message.id)) return message;
      return { ...message, image: undefined, content: `${message.content}\n${IMAGE_TEXT}`.trim() };
    });
  };
  const historyImageLimit = current?.image ? MAX_IMAGES - 1 : MAX_IMAGES;
  let retainedHistory = recentWithRetrieved;
  let selected = trimImages(retainedHistory, historyImageLimit);
  let memoryText = getMemoryText(facts);
  const all = () => [...selected, ...(current ? [current] : [])];
  const cost = () => estimateAll(all(), memoryText) + additionalTokens;

  if (current && estimateMessageTokens(current) + 12 > budget) {
    throw new Error(`当前消息约需 ${estimateMessageTokens(current)} token，超过此模型的输入预算 ${budget}。请缩短消息或调高预算。`);
  }
  while (cost() > budget && facts.length > 0) {
    facts.shift();
    memoryText = getMemoryText(facts);
  }
  while (cost() > budget && selected.length > 0) {
    const selectedTurns = turns(retainedHistory);
    const oldestTurn = selectedTurns[0] ?? [selected[0]];
    const unprotected = selectedTurns.filter(([{ id }]) => !protectedIds.has(id));
    const removableTurn = unprotected.find(([{ id }]) => !recentIds.has(id)) ?? unprotected[0] ?? oldestTurn;
    const removedIds = new Set(removableTurn.map(({ id }) => id));
    retainedHistory = retainedHistory.filter(({ id }) => !removedIds.has(id));
    selected = trimImages(retainedHistory, historyImageLimit);
  }
  if (cost() > budget) throw new Error(additionalInput
    ? '当前消息和网页资料超出输入预算。请缩短消息、提高输入预算或关闭联网搜索。'
    : '当前消息超出输入预算，请缩短消息或降低图片尺寸后重试。');

  const outgoing = all();
  const sentIds = new Set(outgoing.map((message) => message.id));
  const outgoingImageIds = new Set(outgoing.filter((message) => message.image).map((message) => message.id));
  return {
    messages: outgoing,
    systemContext: memoryText,
    summary: {
      sentMessages: outgoing.length,
      omittedMessages: source.length - sentIds.size,
      sentImages: imageCount(outgoing),
      omittedImages: source.filter((message) => message.image && !outgoingImageIds.has(message.id)).length,
      estimatedTokens: cost(),
      memoryFacts: facts.length,
      retrievedMessages: ranked.filter((message) => sentIds.has(message.id)).length,
    },
  };
}

export function contextNotice(summary: ContextSummary, timing: '本次' | '下次' = '本次'): string {
  const omissions: string[] = [];
  if (summary.omittedMessages) omissions.push(`${summary.omittedMessages} 条较早消息`);
  if (summary.omittedImages) omissions.push(`${summary.omittedImages} 张历史图片`);
  const memory = summary.memoryFacts ? `，参考 ${summary.memoryFacts} 条记忆` : '';
  const retrieval = summary.retrievedMessages ? `，找回 ${summary.retrievedMessages} 条相关消息` : '';
  if (omissions.length === 0 && !memory && !retrieval) return '';
  const omission = omissions.length ? `，省略${omissions.join('和')}` : '';
  return `${timing}请求约 ${summary.estimatedTokens} token${memory}${retrieval}${omission}。`;
}
