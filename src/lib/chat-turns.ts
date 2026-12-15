import { createId } from '../types';
import type { ChatMessage, Conversation, ConversationSummary } from '../types';

export type Reask = {
  questionId: string;
  text?: string;
  search?: 'required' | 'evidence';
};

export function forkQuestion(current: Conversation, { questionId, text }: Reask): Conversation {
  const index = current.messages.findIndex((item) => item.id === questionId && item.role === 'user');
  const question = current.messages[index];
  if (!question) throw new Error('找不到对应的原问题，请重新打开对话。');
  const content = (text ?? question.content).trim();
  if (!content && !question.image) throw new Error('请输入问题。');
  // Keep message IDs local to this branch. Later messages and their memory must stay in the original.
  return {
    id: createId(), title: `分支 · ${(content || '图片问答').slice(0, 24)}`, updatedAt: Date.now(),
    messages: [...current.messages.slice(0, index), { ...question, content }],
  };
}

function ancestorForks(index: Map<string, ConversationSummary>, activeId: string) {
  const ancestors = new Map<string, { parentId: string; versionId: string }>();
  const seen = new Set<string>();
  let current = index.get(activeId);
  while (current?.fork && !seen.has(current.id)) {
    seen.add(current.id);
    const { parentId, questionId } = current.fork;
    if (!ancestors.has(questionId)) ancestors.set(questionId, { parentId, versionId: current.id });
    current = index.get(parentId);
  }
  return ancestors;
}

export function forkLink(index: ConversationSummary[], activeId: string, questionId: string) {
  const ancestors = ancestorForks(new Map(index.map((item) => [item.id, item])), activeId);
  return { parentId: ancestors.get(questionId)?.parentId ?? activeId, questionId };
}

export function answerVersions(index: ConversationSummary[], activeId: string) {
  const byId = new Map(index.map((item) => [item.id, item]));
  const ancestors = ancestorForks(byId, activeId);
  const versions = new Map<string, string[]>();
  for (const { id, fork } of index.slice().reverse()) {
    if (!fork) continue;
    const ancestor = ancestors.get(fork.questionId);
    if (fork.parentId !== (ancestor?.parentId ?? activeId)) continue;
    const group = versions.get(fork.questionId) ?? (byId.has(fork.parentId) ? [fork.parentId] : []);
    group.push(id === ancestor?.versionId ? activeId : id);
    versions.set(fork.questionId, group);
  }
  return versions;
}

export function validTurnDetails(message: ChatMessage, earlier: Pick<Set<string>, 'has'>): boolean {
  const { replyToId, elapsedMs, researchMs } = message;
  if (replyToId !== undefined && (message.role !== 'user' || !earlier.has(replyToId))) return false;
  if (elapsedMs === undefined) return researchMs === undefined;
  return message.role === 'assistant' && Number.isSafeInteger(elapsedMs) && elapsedMs >= 0 &&
    (researchMs === undefined || (Number.isSafeInteger(researchMs) && researchMs >= 0 && researchMs <= elapsedMs));
}

export function quotedTurn(history: ChatMessage[], question?: ChatMessage): ChatMessage[] {
  if (!question?.replyToId) return [];
  const index = history.findIndex((item) => item.id === question.replyToId);
  const target = history[index];
  if (!target || target.status !== 'complete') throw new Error('引用的消息已不可用，请取消引用后重试。');
  const parent = history[index - 1];
  return target.role === 'assistant' && parent?.role === 'user' ? [parent, target] : [target];
}
