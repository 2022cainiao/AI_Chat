import assert from 'node:assert/strict';
import test from 'node:test';
import { needsCurrentInformation, resolveReplySearch } from '../src/lib/search-intent';

test('explicit forced mode requires search confirmation even for ordinary or DeepSeek prompts', () => {
  for (const provider of ['openai', 'deepseek'] as const) {
    for (const exa of [true, false]) {
      assert.equal(resolveReplySearch(provider, exa, 'required', '什么是闭包？'), 'required');
      assert.equal(resolveReplySearch(provider, exa, 'required', '请不要联网，直接回答'), 'off');
      assert.equal(resolveReplySearch(provider, exa, false, '联网查今天的比分'), 'off');
    }
  }
});

test('recognizes explicit no-search instructions anywhere in a message', () => {
  const questions = [
    '请直接回答并且不要联网',
    '今天 NBA 战绩请不要联网',
    '今天 NBA 战绩麻烦别联网',
    '请总结资料但别上网查',
    '今天 NBA 战绩不要联网',
    '今天 NBA 战绩，请不要联网',
    '请不要联网，告诉我最新的比分',
    '请联网查今天的比分但不要联网',
    '解释这个，这次不用上网查',
    '不要搜索网页',
    '请不要联网直接回答什么是闭包？',
    '请不要联网帮我回答今天 NBA 战绩？',
    '请不要联网帮我判断这段代码安全吗？',
    '不用联网回答今天谁赢了？',
    '只用下面的材料回答。不要联网',
    "Please answer directly and don't browse",
    "Today's NBA scores please don't search the web",
    "Today's NBA scores. Please make sure you don't browse.",
    'Please summarize the material but do not go online to check',
    'Search the web for the latest NBA results but don’t browse',
    "Explain this, don't browse, and use only the excerpt",
    'Explain this.\nPlease do not search the web',
    "Don't search.",
  ];

  for (const question of questions) {
    assert.equal(needsCurrentInformation(question), false, question);
    assert.equal(resolveReplySearch('openai', false, true, question), 'off', question);
    assert.equal(resolveReplySearch('openai', true, true, question), 'off', question);
    assert.equal(resolveReplySearch('deepseek', false, true, question), 'off', question);
    assert.equal(resolveReplySearch('deepseek', true, true, question), 'off', question);
    assert.equal(resolveReplySearch('openai', false, 'required', question), 'off', question);
  }
});

test('keeps questions, quotations, terms and double negatives out of no-search commands', () => {
  const questions = [
    '是不是不用联网就能查',
    '不要联网吗？',
    '不要联网是什么意思？',
    '请解释不要联网模式',
    '请区别上网查和离线查',
    '我不是请你不要联网',
    '不能不要联网',
    "Don't browse for sources?",
    '他说“不要联网”',
    '翻译这句话：“不要联网”',
    '“不要联网”是什么意思？',
    "Explain the term 'don't browse'",
    'Explain `please do not search the web`',
    "I didn't say don't browse",
  ];

  for (const question of questions) {
    assert.equal(resolveReplySearch('deepseek', false, true, question), 'auto', question);
  }

  for (const question of [
    '今天的比分不用联网就能知道吗',
    '我不是说不要联网查今天的比分',
    "What's today's NBA record if you don't browse?",
  ]) {
    assert.equal(needsCurrentInformation(question), true, question);
    assert.equal(resolveReplySearch('openai', false, true, question), 'required', question);
  }
});

test('allows an explicit web search when the prohibition targets chat history', () => {
  const question = "Don't search the chat history. Search the web for today's NBA scores.";
  assert.equal(needsCurrentInformation(question), true);
  assert.equal(resolveReplySearch('openai', false, true, question), 'required');
  assert.equal(resolveReplySearch('openai', true, true, question), 'required');
});

test('quoted phrases do not require web search', () => {
  const question = '「不要联网查」是什么意思？';
  assert.equal(resolveReplySearch('openai', false, true, question), 'off');
  assert.equal(resolveReplySearch('openai', true, true, question), 'auto');
  assert.equal(needsCurrentInformation('「今天的 NBA 比分」是什么意思？'), false);
});

test('preserves local editing behavior', () => {
  assert.equal(resolveReplySearch('openai', false, true, '翻译这句话：今天的 NBA 比分'), 'off');
  assert.equal(resolveReplySearch('openai', true, true, '翻译这句话：今天的 NBA 比分'), 'auto');
  for (const separator of ['', '\n', '\r\n']) {
    const question = `翻译这句话：${separator}不要联网。`;
    assert.equal(resolveReplySearch('openai', true, true, question), 'auto', question);
  }
});

test('handles long messages, including unclosed quotes', () => {
  const instruction = '资料'.repeat(50_000) + '请总结并且不要联网';
  const quotation = '引用：' + '「'.repeat(50_000) + '请不要联网';
  assert.equal(resolveReplySearch('openai', true, true, instruction), 'off');
  assert.equal(resolveReplySearch('openai', true, true, quotation), 'auto');
});

test('recognizes dated sports results and preserves provider routing', () => {
  const questions = [
    'NBA 今日战绩',
    '昨天的战绩',
    "today's NBA record",
    "yesterday's NBA results",
  ];

  for (const question of questions) {
    assert.equal(needsCurrentInformation(question), true, question);
    assert.equal(resolveReplySearch('openai', false, true, question), 'required', question);
    assert.equal(resolveReplySearch('openai', true, true, question), 'auto', question);
    assert.equal(resolveReplySearch('deepseek', false, true, question), 'auto', question);
  }
});

test('preserves disabled search and explicit-search retry behavior', () => {
  assert.equal(resolveReplySearch('openai', true, false, '请不要联网', true), 'off');
  assert.equal(resolveReplySearch('openai', true, true, '请不要联网', true), 'required');
  assert.equal(resolveReplySearch('deepseek', false, true, '请不要联网', true), 'auto');
  assert.equal(resolveReplySearch('openai', false, true, '请联网查开拓者下一场比赛'), 'required');
  assert.equal(resolveReplySearch('deepseek', false, true, '请联网查开拓者下一场比赛'), 'auto');
});
