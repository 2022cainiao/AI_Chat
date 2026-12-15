import assert from 'node:assert/strict';
import test from 'node:test';

import { answerVersions, forkLink, forkQuestion } from '../src/lib/chat-turns';
import { parseStoredConversation } from '../src/lib/history-records';
import { chatRoute, delegateOptions } from '../src/lib/chat-route';
import { getProviderConfigView, restoreProviderState, saveProviderKey } from '../src/lib/providers';
import { buildDelegatedSearchQuery } from '../src/lib/web-search';
import type { Conversation, ConversationSummary } from '../src/types';

const chat: Conversation = {
  id: 'main', title: '原对话', updatedAt: 100,
  messages: [
    { id: 'first', role: 'user', content: '今天 NBA 比分', status: 'complete' },
    { id: 'answer', role: 'assistant', content: '助手的猜测', status: 'complete' },
    { id: 'second', role: 'user', content: '这个呢', status: 'complete', questionMode: 'news', replyToId: 'answer',
      image: { id: 'pic', uri: 'file:///chat.jpg', width: 20, height: 20, mimeType: 'image/jpeg' } },
    { id: 'reply', role: 'assistant', content: '原回答', status: 'complete' },
    { id: 'last', role: 'user', content: '改聊别的', status: 'complete' },
  ],
  memory: { updatedAt: 80, summarizedThrough: 'last', facts: [] },
};

test('forks only the prefix and the edited question, preserving its image, mode and reference', () => {
  const edited = forkQuestion(chat, { questionId: 'second', text: '  核对一下  ' });
  assert.notEqual(edited.id, chat.id);
  assert.equal(edited.memory, undefined);
  assert.deepEqual(edited.messages, [...chat.messages.slice(0, 2), { ...chat.messages[2], content: '核对一下' }]);
  assert.equal(chat.messages[2].content, '这个呢');
  assert.equal(chat.messages[3].content, '原回答');
  assert.deepEqual(forkQuestion(chat, { questionId: 'first' }).messages, [chat.messages[0]]);
  assert.throws(() => forkQuestion(chat, { questionId: 'answer' }), /原问题/);
  assert.throws(() => forkQuestion(chat, { questionId: 'first', text: ' ' }), /输入问题/);
});

test('branches a file-only question and excludes file contents from delegated search planning', () => {
  const file = { name: '记录.txt', text: '仅用于回答的内容' };
  const question = { ...chat.messages[0], content: '', file };
  const branch = forkQuestion({ ...chat, messages: [question] }, { questionId: question.id });
  assert.match(branch.title, /记录\.txt/);
  assert.deepEqual(parseStoredConversation(branch).messages[0].file, file);
  const edited = forkQuestion(branch, { questionId: question.id, text: '查找比赛结果' });
  assert.deepEqual(edited.messages[0].file, file);
  assert.deepEqual(buildDelegatedSearchQuery(edited.messages, []), { question: '查找比赛结果' });
});

test('links sibling versions of one question across restarts and skips deleted versions', () => {
  const main: ConversationSummary = { id: 'main', title: '', updatedAt: 1, messageCount: 5 };
  const first = { ...main, id: 'one', fork: forkLink([main], main.id, 'first') };
  const second = { ...main, id: 'two', fork: forkLink([first, main], first.id, 'first') };
  const other = { ...main, id: 'other', fork: forkLink([first, main], first.id, 'different') };
  const index = [other, second, first, main];
  assert.deepEqual(answerVersions(index, main.id).get('first'), ['main', 'one', 'two']);
  assert.deepEqual(answerVersions(index, first.id).get('different'), ['one', 'other']);
  assert.deepEqual(answerVersions(index, other.id).get('first'), ['main', 'other', 'two']);
  assert.deepEqual(forkLink(index, other.id, 'first'), first.fork);
  assert.deepEqual(answerVersions(index.slice(0, -1), second.id).get('first'), ['one', 'two']);
  assert.equal(answerVersions(index, second.id).has('different'), false);
});

test('validates quote direction and timing and scopes delegated searches to the quoted user question', () => {
  const messages = [...chat.messages, { ...chat.messages[2], id: 'follow', content: '核实一下' }];
  assert.deepEqual(buildDelegatedSearchQuery(messages, ['助手的猜测']), {
    question: '核实一下', recentUserQuestions: ['今天 NBA 比分'], quotedAssistant: '[已隐藏]',
  });
  assert.doesNotThrow(() => parseStoredConversation(chat));
  for (const invalid of [{ replyToId: 'second' }, { replyToId: 'last' }, { elapsedMs: 2 }]) {
    assert.throws(() => parseStoredConversation({ ...chat, messages: [{ ...chat.messages[0], ...invalid }] }));
  }
  assert.throws(() => parseStoredConversation({ ...chat, messages: [{ ...chat.messages[1], researchMs: 3, elapsedMs: 1 }] }));
});

test('uses a one-shot search source or alternate chat model without writing either into saved settings', () => {
  const initial = restoreProviderState({ apiKey: 'private-openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-example' });
  initial.profiles.deepseek.model = 'deepseek-flash';
  initial.credentials.openai.keys[0].searchPreference = 'required';
  const saved = saveProviderKey(initial, initial.profiles.deepseek, { id: 'ds', label: '备用', apiKey: 'private-deepseek' }, false);
  const state = restoreProviderState(saved);
  const original = { provider: 'openai', keyId: 'legacy', model: 'gpt-example' } as const;
  const alternative = { provider: 'deepseek', keyId: 'ds', model: 'deepseek-flash' } as const;
  const options = delegateOptions(getProviderConfigView(state), original.provider, original.keyId, 'current');
  assert.deepEqual(options.map(({ source }) => source), [alternative]);
  assert.doesNotMatch(JSON.stringify(options), /private-/);
  const attempt = chatRoute(state, original, alternative);
  assert.equal(attempt.searchChannel, 'deepseek');
  assert.equal(attempt.settings.apiKey, 'private-openai');
  assert.equal(attempt.delegateSettings?.apiKey, 'private-deepseek');
  assert.equal(chatRoute(state, alternative).settings.model, alternative.model);
  assert.equal(chatRoute(state, original).searchChannel, 'openai');
  assert.equal(chatRoute(state, original).key?.searchPreference, 'required');
  assert.equal(chatRoute(state, original, { ...alternative, keyId: 'missing' }).searchChannel, undefined);
});
