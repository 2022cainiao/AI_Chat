import assert from 'node:assert/strict';
import test from 'node:test';

import { FEATURED_QUESTION_MODES, isQuestionMode, QUESTION_MODE_GROUPS, QUESTION_MODES, questionInstructions } from '../src/lib/question-modes';

test('applies time and evidence guidance to time-sensitive question modes', () => {
  const now = new Date(2026, 11, 2, 9, 10);
  for (const mode of ['game', 'travel', 'entertainment', 'news'] as const) {
    assert.equal(QUESTION_MODES[mode].useSearch, true);
    const online = questionInstructions(mode, true, now);
    assert.match(online, /2026-12-02 09:10（UTC[+-]\d{2}:\d{2}）/);
    assert.match(online, /网页引用/);
    assert.match(questionInstructions(mode, false, now), /无法实时核实/);
  }
  assert.match(questionInstructions('news', true, now), /事件发生时间与报道发布时间/);
});

test('prioritizes game and code while retaining all existing modes', () => {
  assert.deepEqual(FEATURED_QUESTION_MODES.slice(0, 2), ['game', 'code']);
  assert.deepEqual(QUESTION_MODE_GROUPS[0].modes, ['game', 'entertainment']);
  assert.deepEqual(QUESTION_MODE_GROUPS[1].modes, ['code', 'knowledge']);
  assert.deepEqual(QUESTION_MODE_GROUPS.flatMap(({ modes }) => [...modes]).sort(), Object.keys(QUESTION_MODES).sort());
  assert.equal(isQuestionMode('game'), true);
  assert.equal(isQuestionMode('code'), true);
  assert.match(questionInstructions('game', true), /平台、版本或赛季/);
  assert.equal(QUESTION_MODES.code.useSearch, false);
  assert.match(questionInstructions('code', false), /最小可运行示例/);
  assert.match(questionInstructions('code', true), /官方文档和发布说明/);
});

test('keeps straightforward questions concise and validates saved scene IDs', () => {
  assert.equal(questionInstructions(undefined, true), '');
  assert.equal(QUESTION_MODES.knowledge.useSearch, false);
  assert.match(questionInstructions('knowledge', false), /先用一句话直接回答/);
  assert.doesNotMatch(questionInstructions('knowledge', false), /UTC|网页搜索/);
  assert.equal(isQuestionMode('news'), true);
  assert.equal(isQuestionMode('toString'), false);
  assert.equal(isQuestionMode(''), false);
  assert.equal(isQuestionMode(null), false);
});
