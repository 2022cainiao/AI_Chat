import { countTokens } from 'gpt-tokenizer';
import type { ChatMessage, ContextSummary, ConversationMemory, MemoryFact, ProviderSettings } from '../types';

const IMAGE_TOKEN_ESTIMATE = 1800;
const IMAGE_TEXT = '（较早消息中的图片未附在本次请求中。）';
const MEMORY_HEADER = '以下记忆来自用户较早的原文。引号内是原文依据，摘要只用于索引，可能有损。回答事实时以引号内原文为准，不要从摘要扩展推断。记忆按时间从旧到新排列，冲突时优先较新的用户原文，当前消息中的明确更正优先。';
export const USER_CORRECTION_GUIDANCE = '沿用当前问题指向的对话原文。对象、版本、日期或其他条件有冲突时，以该对象最近一次明确的用户更正为准。用户换了话题时只沿用仍适用的条件。';
const MAX_RECENT_TURNS = 12;
const MAX_RETRIEVED_TURNS = 2;
const MAX_IDENTIFIER_SCAN = 8192;
const MAX_IMAGES = 2;
const FOLLOW_UP = /^(?:那(?:么|[，,\s]|(?=还|再|什么|这个|该|怎么))|所以[，,\s]|这个|那个|这些|那些|那几个|它|上面|刚才|前面|之前|上一条|继续)|(?:刚才|前面|之前)(?:说的|提到的)|^(?:呢|怎么样|是真的吗|是什么|怎么做|什么时候(?:生效)?)[？?。！!\s]*$|\b(?:what about (?:it|that|this)|(?:does|will|can) (?:it|that|this) still|the previous (?:version|one|example))\b/iu;
const CORRECTION = /更正|纠正|改成|改用|应为|应该是|(?:是|用).{1,35}[，,\s]*不是|不是.{1,35}(?:而是|是)|\b(?:correction|actually|I meant|instead of)\b/iu;
const FOLLOW_UP_FILLERS = /^那么?|这个|那个|这些|那些|刚才|之前|上面|前面|继续|请问|帮我|查询|查一下|用法|还能|可以|能否|能用|用吗|怎么|如何|有没有|什么时候|什么|是否|生效|写法|情况|\b(?:what|how|when|about|still|does|can|the|this|that|it|previous)\b/giu;
const TOPIC_FILLERS = new Set(['的', '了', '和', '是', '吗', '用', '版', '改', '改成', '改用', '更正', '纠正', '版本', 'actually', 'correction', 'use', 'version']);
const NAME_BOUNDARIES = /\b(?:a|an|and|or|for|to|in|on|of|is|are|do|you|i|one|please|which|why|where|will|would|could|actually|correction|use|using|used|instead|meant|version|v\d+(?:\.\d+)*|api|apis|setup|configure|configuration|config|example|examples|works?|docs|guide|patch|support|latest)\b/giu;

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

function topicNames(text: string): Set<string> {
  const normalized = text.normalize('NFKC').replace(FOLLOW_UP_FILLERS, '|').replace(NAME_BOUNDARIES, '|').toLowerCase();
  const names = normalized.match(/[a-z][a-z0-9_+#.-]*(?:[ \t]+[a-z][a-z0-9_+#.-]*)*/gu) ?? [];
  return new Set(names.map((name) => name.replace(/[.-]+$/u, '').replace(/\s+/gu, ' ')).filter((name) => name.length >= 2));
}

function sharesTopicName(left: Set<string>, right: Set<string>): boolean {
  return [...left].some((name) => right.has(name));
}

function hasConflictingTopicName(query: Set<string>, history: Set<string>): boolean {
  if (sharesTopicName(query, history)) return false;
  const roots = new Set([...query].map((name) => name.split(' ', 1)[0]));
  return [...history].some((name) => roots.has(name.split(' ', 1)[0]));
}

export function referencedTurns(history: ChatMessage[], question: string): ChatMessage[][] {
  const followUp = isFollowUp(question);
  if (!followUp && !history.some(({ role, content }) => role === 'user' && CORRECTION.test(content))) return [];
  const topicTerms = (text: string) => new Set(searchTerms(text.normalize('NFKC').replace(FOLLOW_UP_FILLERS, ' '))
    .filter((term) => /\p{L}/u.test(term) && !TOPIC_FILLERS.has(term)));
  const query = [...topicTerms(question)];
  const queryNames = topicNames(question);
  if (!query.length && !followUp) return [];
  const previous = turns(history).map((turn) => ({
    turn, terms: topicTerms(turn[0].content), names: topicNames(turn[0].content), bareCorrection: Boolean(bareVersionCorrection(turn[0].content)),
    correction: CORRECTION.test(turn[0].content),
  }));
  const candidates = previous.filter(({ turn, terms, bareCorrection }) => !bareCorrection && (terms.size || turn[0].image));
  const match = (terms: Set<string>, target: string[]) => {
    const shared = target.filter((term) => terms.has(term));
    if (shared.length >= 2 || shared.some((term) => /^[a-z][a-z0-9]{2,}$/u.test(term))) return shared.length;
    return shared.length === 1 && target.length === 1 && shared[0].length >= 2 ? 1 : 0;
  };
  // Prefer a turn that matches more of the named topic before using recency as a tie breaker.
  let namedTopic: typeof candidates[number] | undefined;
  let bestMatch = 0;
  for (const candidate of candidates) {
    if (queryNames.size && !sharesTopicName(queryNames, candidate.names)) continue;
    const score = match(candidate.terms, query);
    if (score > 0 && score >= bestMatch) {
      namedTopic = candidate;
      bestMatch = score;
    }
  }
  const assistantTopic = followUp && !namedTopic && query.length && !queryNames.size
    ? candidates.slice(-MAX_RECENT_TURNS).findLast(({ turn }) => match(topicTerms(turn.slice(1).map(({ content }) => content.slice(0, 1500)).join(' ')), query))
    : undefined;
  const anchor = namedTopic ?? assistantTopic ?? (followUp && !queryNames.size ? candidates.at(-1) : undefined);
  if (!anchor) return [];

  const namedTerms = query.filter((term) => anchor.terms.has(term));
  const anchorNames = queryNames.size ? new Set([...queryNames].filter((name) => anchor.names.has(name))) : anchor.names;
  const sameTopic = (candidate: typeof anchor) => {
    if (candidate === anchor) return true;
    if (anchorNames.size) return sharesTopicName(anchorNames, candidate.names);
    return namedTerms.length ? namedTerms.every((term) => candidate.terms.has(term)) : match(candidate.terms, [...anchor.terms]) > 0;
  };
  let subject: typeof namedTopic;
  let correction: typeof namedTopic;
  for (const entry of previous) {
    if (!entry.bareCorrection) subject = entry;
    if (entry.correction && subject && sameTopic(subject)) correction = entry;
  }
  // A self-contained new question only needs this extra context when a correction applies.
  if (!followUp && !correction) return [];
  const preceding = candidates.slice(0, candidates.indexOf(anchor));
  const support = correction && correction !== anchor ? correction : preceding.findLast(sameTopic);
  return previous.filter((entry) => entry === anchor || entry === support).map(({ turn }) => turn);
}

function identifierMatchers(query: string): RegExp[] {
  const quoted = Array.from(query.matchAll(/\x60([^\n\x60]{2,80})\x60|“([^\n”]{2,80})”|"([^\n"]{2,80})"|《([^\n》]{2,80})》/gu),
    ([, code, quote, straight, title]) => (code ?? quote ?? straight ?? title).trim());
  const identifiers = query.match(/\b(?:[A-Za-z_]\w*(?:[.:][A-Za-z_]\w*)+|[A-Za-z_]\w*[a-z][A-Z]\w*|[a-z][a-z0-9]*(?:_[a-z0-9]+)+|[A-Z][A-Z0-9_]{4,})\b/g) ?? [];
  const terms = [...new Set([...quoted, ...identifiers].map((term) => term.toLowerCase()))];
  return terms.filter((term) => term.length >= 2 && /\p{L}/u.test(term)).slice(0, 12).map((term) => {
    const escaped = term.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
    // Chinese phrases can appear without surrounding whitespace.
    return /^\p{Script=Han}/u.test(term)
      ? new RegExp(escaped, 'u')
      : new RegExp('(?:^|[^a-z0-9_])' + escaped + '(?![a-z0-9_]|[.:][a-z_])', 'u');
  });
}

function retrieveTurns(query: string, candidates: ChatMessage[][]) {
  const normalized = query.normalize('NFKC');
  const queryTerms = [...new Set(searchTerms(normalized))];
  if (!queryTerms.length || !candidates.length) return { turns: [], exactTurn: undefined };
  const queryNames = topicNames(query);
  const compatible = queryNames.size ? candidates.filter(([user]) => !hasConflictingTopicName(queryNames, topicNames(user.content))) : candidates;
  if (!compatible.length) return { turns: [], exactTurn: undefined };
  const matchers = identifierMatchers(normalized);
  const exactScores = compatible.map(([user, ...replies]) => {
    if (!matchers.length) return 0;
    const userText = user.content.normalize('NFKC').toLowerCase();
    const replyTexts = replies.filter(({ status }) => status === 'complete').flatMap(({ content }) => {
      const start = content.slice(0, MAX_IDENTIFIER_SCAN).normalize('NFKC').toLowerCase();
      if (content.length <= MAX_IDENTIFIER_SCAN) return [start];
      return [start, content.slice(-MAX_IDENTIFIER_SCAN).normalize('NFKC').toLowerCase()];
    });
    return matchers.reduce((score, matcher) => {
      if (matcher.test(userText)) return score + 2;
      return score + (replyTexts.some((reply) => matcher.test(reply)) ? 1 : 0);
    }, 0);
  });
  const documents = compatible.map(([user]) => searchTerms(user.content.normalize('NFKC')));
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
      const inverse = Math.log(1 + (compatible.length - df + 0.5) / (df + 0.5));
      return sum + inverse * (count * 2.5) / (count + 1.5 * (0.25 + 0.75 * document.length / averageLength));
    }, 0);
  });
  const maxScore = scores.reduce((max, score) => Math.max(max, score), 0);
  const selected: number[] = [];
  while (selected.length < MAX_RETRIEVED_TURNS) {
    let best = -1;
    let bestScore = 0;
    scores.forEach((score, index) => {
      if (selected.includes(index) || (score === 0 && exactScores[index] === 0)) return;
      const redundancy = selected.reduce((max, chosen) => {
        const overlap = [...termSets[index]].filter((term) => termSets[chosen].has(term)).length;
        return Math.max(max, overlap / Math.max(1, new Set([...termSets[index], ...termSets[chosen]]).size));
      }, 0);
      const lexicalScore = maxScore > 0 ? score / maxScore : 0;
      const adjusted = exactScores[index] + lexicalScore * 0.72 - redundancy * 0.28;
      if (adjusted > bestScore || (adjusted === bestScore && best !== -1 && index > best)) {
        best = index;
        bestScore = adjusted;
      }
    });
    if (best < 0) break;
    selected.push(best);
  }
  const first = selected[0];
  const exactTurn = first !== undefined && exactScores[first] > 0 ? compatible[first] : undefined;
  return { turns: selected.sort((left, right) => left - right).map((index) => compatible[index]), exactTurn };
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

const IMAGE_NOUN = '(?:图片|截图|照片|图(?!表|纸|书))';
const IMAGE_REFERENCE_TAIL = /^(?:$|[?？!！、：:]|和|与|跟|及|相比|比较|对比|的|分别|有|哪|又|更)/u;
const IMAGE_REFERENCE = new RegExp(
  `(?:(?<ordinal>第)|(?<relative>最近(?:的)?|最后(?:的)?|前面(?:的)?|上面(?:的)?|之前(?:的)?|前|上)|(?<additional>另外|另|其余|剩下(?:的)?))?` +
  `\\s*(?<number>\\d+|[一二两三四五六七八九十]+)\\s*张\\s*(?<noun>${IMAGE_NOUN})?`, 'gu',
);
const PREVIOUS_IMAGE_REFERENCE = '(?:(?:上|前)(?:一)?张|(?:上面|前面|之前)(?:的)?那张)';
const PREVIOUS_IMAGE = new RegExp(`${PREVIOUS_IMAGE_REFERENCE}\\s*${IMAGE_NOUN}|\\b(?:previous|last) (?:image|screenshot|photo)\\b`, 'iu');
const CURRENT_IMAGE = new RegExp(`这张\\s*${IMAGE_NOUN}|\\bthis (?:image|screenshot|photo)\\b`, 'iu');
const IMAGE_PAIR_SHORTHAND = new RegExp(
  `(?:这张\\s*(?:和|与|跟)\\s*${PREVIOUS_IMAGE_REFERENCE}|${PREVIOUS_IMAGE_REFERENCE}\\s*(?:和|与|跟)\\s*这张)(?=[?？！!]*$)`, 'u',
);
const IMAGE_COMPARISON = /对比|比较|区别|差别|差异|相同|不同|\b(?:compare|difference)\b/iu;
const ALL_IMAGES = /(?:所有|全部)(?:的)?\s*(?:图片|截图|照片)|\ball (?:the )?(?:images|screenshots|photos)\b/iu;
const ENGLISH_IMAGE_PAIR = /\b(?:both|two) (?:images|screenshots|photos)\b/iu;
const IMAGE_WORD = /图片|截图|照片|张图|附图|\b(?:images?|screenshots?|photos?)\b/iu;
const TOO_MANY_IMAGES = `一次最多发送 ${MAX_IMAGES} 张图片。请指定要看的两张，例如「对比第 1 张和第 3 张」，或分开提问。`;

function imageNumber(text: string): number {
  const digits = '零一二三四五六七八九';
  const value = text.replaceAll('两', '二');
  if (/^\d+$/u.test(value)) return Number(value);
  if (value.length === 1 && value !== '十') return digits.indexOf(value);
  const [tens, ones] = value.split('十');
  return value.includes('十') ? (tens ? digits.indexOf(tens) : 1) * 10 + (ones ? digits.indexOf(ones) : 0) : 0;
}

function referencedImages(history: ChatMessage[], current: ChatMessage | undefined) {
  const question = current?.content.normalize('NFKC') ?? '';
  const comparison = IMAGE_COMPARISON.test(question);
  const required = new Set<ChatMessage>();
  if (!comparison && !IMAGE_WORD.test(question) && !current?.image) return { images: [], required };
  const images = history.filter(({ image }) => image);
  const allImages = current?.image ? [...images, current] : images;
  if (!allImages.length) return { images: allImages, required };
  const missing = '找不到提问中引用的图片。请确认图片在此对话中，或重新添加后发送。';

  function addLast(items: ChatMessage[], count: number) {
    if (count > MAX_IMAGES) throw new Error(TOO_MANY_IMAGES);
    if (count < 1 || items.length < count) throw new Error(missing);
    for (const item of items.slice(-count)) required.add(item);
  }

  const clauses = question.split(/[，,。；;\n]/u).map((clause) => clause.trim())
    .filter((clause) => !/^\s*(?:不要|别|不用|无需|排除|不看|不比较|不对比|\b(?:exclude|ignore)\b)/iu.test(clause));
  const shorthandPair = comparison && clauses.some((clause) => IMAGE_PAIR_SHORTHAND.test(clause));
  const currentReference = shorthandPair || clauses.some((clause) => CURRENT_IMAGE.test(clause) || /(?:和|与|跟)这张[?？！!]*$/u.test(clause));
  const priorImages = currentReference && !current?.image ? images.slice(0, -1) : images;
  if (currentReference) addLast(allImages, 1);
  if (shorthandPair) addLast(priorImages, 1);
  let totalCount = 0;
  let additionalCount = 0;
  for (const clause of clauses) {
    const references = [...clause.matchAll(IMAGE_REFERENCE)];
    // A noun after one of the references can qualify the entire list, e.g. 第一张和第三张显卡.
    const allowShorthand = (comparison || Boolean(current?.image) || references.some(({ groups }) => groups?.noun)) &&
      references.every((match) => match.groups?.noun || IMAGE_REFERENCE_TAIL.test(clause.slice(match.index + match[0].length)));
    for (const { groups, index } of references) {
      if (!groups || (!groups.noun && !allowShorthand)) continue;
      const count = imageNumber(groups.number);
      if (count < 1) throw new Error(missing);
      const joinedToImages = groups.noun && comparison && required.size > 0 && /(?:和|与|跟|及|加上)\s*$/u.test(clause.slice(0, index));
      if (groups.ordinal) {
        const item = allImages[count - 1];
        if (!item) throw new Error(missing);
        required.add(item);
      } else if (groups.relative) {
        addLast(/^(?:最近|最后)/u.test(groups.relative) ? allImages : priorImages, count);
      } else if (groups.additional || joinedToImages) {
        additionalCount += count;
      } else if (comparison && groups.noun) {
        totalCount = Math.max(totalCount, count);
      }
    }
    if (PREVIOUS_IMAGE.test(clause)) addLast(priorImages, 1);
    if (comparison && ALL_IMAGES.test(clause)) totalCount = Math.max(totalCount, allImages.length);
    if (comparison && ENGLISH_IMAGE_PAIR.test(clause)) totalCount = Math.max(totalCount, 2);
  }
  if (totalCount > MAX_IMAGES || required.size + additionalCount > MAX_IMAGES) throw new Error(TOO_MANY_IMAGES);
  const remainingCount = Math.max(totalCount - required.size, additionalCount);
  if (remainingCount > 0) addLast(allImages.filter((message) => !required.has(message)), remainingCount);
  if (required.size && current?.image) required.add(current);
  if (required.size > MAX_IMAGES) throw new Error(TOO_MANY_IMAGES);
  return { images: allImages, required };
}

export type PreparedContext = { messages: ChatMessage[]; systemContext: string; summary: ContextSummary; minimumInputTokens: number };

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
  const { images, required: requiredImages } = referencedImages(older, current);
  const requiredImageTurns = requiredImages.size ? turns(older).filter((turn) => turn.some((message) => requiredImages.has(message))) : [];
  const requiredTurnIds = new Set(requiredImageTurns.flat().map(({ id }) => id));
  const imageOrdinals = images.flatMap((message, index) => requiredImages.has(message) ? [index + 1] : []);
  const imageContext = imageOrdinals.length
    ? `会话图片从最早到最新编号。本次附图按消息顺序对应会话中的第 ${imageOrdinals.join('、')} 张。`
    : '';
  const referenced = referencedTurns(older, query);
  const protectedIds = new Set(referenced.flatMap((turn) => turn.map(({ id }) => id)));
  const { turns: retrievedTurns, exactTurn } = retrieveTurns(query, turns(archived));
  const ranked = retrievedTurns.flat();
  const retrievedIds = new Set(ranked.map((message) => message.id));
  const recentIds = new Set(recent.map((message) => message.id));
  const latestUserIds = new Set(recentUsers.slice(-2).map(({ id }) => id));
  const exactTurnId = exactTurn?.[0].id;
  const recentWithRetrieved = older.filter(({ id }) => retrievedIds.has(id) || recentIds.has(id) || protectedIds.has(id) || requiredTurnIds.has(id));
  const imageCount = (messages: ChatMessage[]) => messages.filter((message) => message.image).length;
  const trimImages = (messages: ChatMessage[], maxImages: number) => {
    const withImages = messages.filter(({ image }) => image).reverse();
    const retained = requiredImages.size ? new Set([...requiredImages].map(({ id }) => id)) : new Set([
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
  const systemContext = () => [memoryText, imageContext].filter(Boolean).join('\n\n');
  const cost = () => estimateAll(all(), systemContext()) + additionalTokens;

  if (current && estimateMessageTokens(current) + 12 > budget) {
    throw new Error(`当前消息约需 ${estimateMessageTokens(current)} token，超过此模型的输入预算 ${budget}。请缩短消息或调高预算。`);
  }
  while (cost() > budget && facts.length > 0) {
    facts.shift();
    memoryText = getMemoryText(facts);
  }
  while (cost() > budget && selected.length > 0) {
    const selectedTurns = turns(retainedHistory);
    const removableTurns = (selectedTurns.length ? selectedTurns : [[selected[0]]]).filter((turn) =>
      !turn.some(({ id }) => requiredTurnIds.has(id)),
    );
    const unprotected = removableTurns.filter(([{ id }]) => !protectedIds.has(id));
    const removableTurn = unprotected.find(([{ id }]) => id !== exactTurnId && !recentIds.has(id))
      ?? unprotected.find(([{ id }]) => id !== exactTurnId && !latestUserIds.has(id))
      ?? unprotected[0] ?? removableTurns[0];
    if (!removableTurn) break;
    // Keep the original subject and its correction together when a budget forces either turn out.
    const removedTurns = protectedIds.has(removableTurn[0].id)
      ? removableTurns.filter(([{ id }]) => protectedIds.has(id))
      : [removableTurn];
    const removedIds = new Set(removedTurns.flat().map(({ id }) => id));
    retainedHistory = retainedHistory.filter(({ id }) => !removedIds.has(id));
    selected = trimImages(retainedHistory, historyImageLimit);
  }
  if (cost() > budget && requiredImages.size) throw new Error(
    '本次引用的图片及相关消息超出输入预算。请提高输入预算、减少比较图片数量，或关闭联网搜索后重试。',
  );
  if (cost() > budget) throw new Error(additionalInput
    ? '当前消息和网页资料超出输入预算。请缩短消息、提高输入预算或关闭联网搜索。'
    : '当前消息超出输入预算，请缩短消息或降低图片尺寸后重试。');

  const outgoing = all();
  const sentIds = new Set(outgoing.map((message) => message.id));
  const outgoingImageIds = new Set(outgoing.filter((message) => message.image).map((message) => message.id));
  return {
    messages: outgoing,
    systemContext: systemContext(),
    minimumInputTokens: estimateAll(outgoing.filter((message) => message === current || requiredTurnIds.has(message.id)), imageContext),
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
