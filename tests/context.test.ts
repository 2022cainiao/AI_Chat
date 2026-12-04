import assert from 'node:assert/strict';
import test from 'node:test';

import { prepareContext } from '../src/lib/context';
import { createProviderState } from '../src/lib/providers';
import type { ChatMessage } from '../src/types';

function message(id: string, role: ChatMessage['role'], content: string): ChatMessage {
  return { id, role, content, status: 'complete' };
}

test('keeps the current question intact and preserves complete recent turns', () => {
  const messages: ChatMessage[] = [];
  for (let turn = 0; turn < 20; turn += 1) {
    messages.push(message(`user-${turn}`, 'user', `Question ${turn} asks about a topic.`));
    messages.push(message(`assistant-${turn}`, 'assistant', `Answer ${turn} explains the topic.`));
  }
  messages.push(message('current', 'user', 'Please compare the latest two answers.'));

  const context = prepareContext(messages, createProviderState().profiles.openai);
  const outgoingIds = context.messages.map((item) => item.id);
  assert.equal(outgoingIds.at(-1), 'current');
  assert.ok(outgoingIds.includes('user-19'));
  assert.ok(outgoingIds.includes('assistant-19'));
  assert.equal(context.messages.find((item) => item.id === 'current')?.content, 'Please compare the latest two answers.');
});

test('bounds a large active transcript to the configured input budget', () => {
  const messages: ChatMessage[] = [];
  for (let index = 0; index < 1000; index += 1) {
    messages.push(message(`turn-${index}-user`, 'user', `Record ${index} includes a repeated but useful description of a long running project.`));
    messages.push(message(`turn-${index}-assistant`, 'assistant', `Response ${index} gives additional detail about the same project and its current decisions.`));
  }
  messages.push(message('latest', 'user', 'Summarize the recent decision.'));

  const context = prepareContext(messages, createProviderState().profiles.openai);
  assert.ok(context.summary.estimatedTokens <= 10200);
  assert.ok(context.summary.omittedMessages > 0);
  assert.equal(context.messages.at(-1)?.id, 'latest');
});

test('keeps the referenced turn and the latest related correction ahead of unrelated recent history', () => {
  const original = message('react-question', 'user', 'React 18 的 API 写法');
  const response = message('react-answer', 'assistant', 'React API 的示例');
  const correction = message('react-correction', 'user', '更正：改用 React 19');
  const followUp = message('follow-up', 'user', '那 React 的写法还能用吗？');
  const unrelated = Array.from({ length: 14 }, (_, index) => [
    message(`travel-${index}`, 'user', '旅行路线'),
    message(`travel-answer-${index}`, 'assistant', '路线说明 '.repeat(500)),
  ]).flat();
  const settings = { ...createProviderState().profiles.openai, inputBudgetTokens: 2000 };
  const messages = prepareContext([original, response, correction, ...unrelated, followUp], settings).messages;
  assert.deepEqual(messages.filter(({ id }) => !id.startsWith('travel')), [original, response, correction, followUp]);
});

test('preserves a version-only correction next to the referenced topic without attaching an unrelated correction', () => {
  const original = message('react-question', 'user', 'React 18 的 API 写法');
  const response = message('react-answer', 'assistant', 'React API 的示例');
  const correction = message('react-correction', 'user', '更正，改用 19');
  const unrelatedCorrection = message('python-correction', 'user', '更正，改用 3.12');
  const followUp = message('follow-up', 'user', '那 React 的写法还能用吗？');
  const recent = Array.from({ length: 14 }, (_, index) => [
    message(`travel-${index}`, 'user', '旅行路线'),
    message(`travel-answer-${index}`, 'assistant', '路线说明 '.repeat(500)),
  ]).flat();
  const settings = { ...createProviderState().profiles.openai, inputBudgetTokens: 2000 };
  const history = [original, response, correction, message('python', 'user', 'Python 的安装步骤'), unrelatedCorrection];
  const { messages } = prepareContext([...history, ...recent, followUp], settings);
  assert.deepEqual(messages.filter(({ id }) => !id.startsWith('travel')), [original, response, correction, followUp]);
});

test('rejects a current message that exceeds its input allowance instead of trimming it', () => {
  const settings = createProviderState().profiles.openai;
  settings.inputBudgetTokens = 2000;
  const current = message('latest', 'user', 'important '.repeat(3000));
  assert.throws(() => prepareContext([current], settings), /超过此模型的输入预算/);
});

test('includes web evidence in the budget without trimming the current question', () => {
  const settings = { ...createProviderState().profiles.openai, inputBudgetTokens: 2000 };
  const current = message('latest', 'user', '最新补丁改了什么？');
  const evidence = '官方公告 ' + 'patch '.repeat(100);
  const plain = prepareContext([current], settings);
  const withEvidence = prepareContext([current], settings, undefined, evidence);
  assert.deepEqual(withEvidence.messages, [current]);
  assert.ok(withEvidence.summary.estimatedTokens > plain.summary.estimatedTokens);
  assert.throws(() => prepareContext([current], settings, undefined, 'patch '.repeat(2000)), /网页资料超出输入预算/);
});
