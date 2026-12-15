import assert from 'node:assert/strict';
import test from 'node:test';
import { needsCurrentInformation, resolveReplySearch } from '../src/lib/search-intent';

test('recognizes explicit no-search instructions anywhere in a message', () => {
  const questions = [
    '今天 NBA 战绩，请不要联网',
    '请不要联网，告诉我最新的比分',
    '解释这个，这次不用上网查',
    '不要搜索网页',
    '不用联网直接回答',
    '请不要联网直接回答什么是闭包？',
    '不用联网回答今天谁赢了？',
    '只用下面的材料回答。不要联网',
    'Explain this, please don\'t browse',
    "Explain this, don't browse, and use only the excerpt",
    'Explain this.\nPlease do not search the web',
  ];

  for (const question of questions) {
    assert.equal(resolveReplySearch('openai', false, true, question), 'off');
    assert.equal(resolveReplySearch('openai', true, true, question), 'off');
    assert.equal(resolveReplySearch('deepseek', false, true, question), 'off');
    assert.equal(resolveReplySearch('deepseek', true, true, question), 'off');
  }
});

test('keeps questions, quoted mentions, translation and terminology out of no-search commands', () => {
  const questions = [
    '是不是不用联网就能查',
    '不要联网吗？',
    '不要联网是什么意思？',
    "Don't browse?",
    '他说“不要联网”',
    '翻译这句话：“不要联网”',
    '“不要联网”是什么意思？',
    '不要联网是什么意思？',
    'Explain the term "don\'t browse"',
    "Translate 'don't browse'",
  ];

  for (const question of questions) {
    assert.equal(resolveReplySearch('openai', true, true, question), 'auto');
  }

  assert.equal(resolveReplySearch('openai', false, true, '翻译这句话：今天的 NBA 比分'), 'off');
  assert.equal(resolveReplySearch('openai', true, true, '翻译这句话：今天的 NBA 比分'), 'auto');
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
