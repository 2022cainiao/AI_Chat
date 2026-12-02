import assert from 'node:assert/strict';
import test from 'node:test';

import { createMessageParser } from '../src/lib/message-markdown';

const source = { url: 'https://example.org/report', title: '[1] 新闻报道的完整标题' };

test('excludes unpositioned search titles from the answer body, including saved Exa citations', () => {
  const content = '## 结论\n\n公告仍处于征求意见阶段 [1]。';
  const withCitations = createMessageParser(content, [source]).render(content);
  assert.equal(withCitations, createMessageParser(content).render(content));
  assert.match(withCitations, /征求意见阶段 \[1\]/);
  assert.doesNotMatch(withCitations, /完整标题|example\.org|来源 1/);
});

test('renders positioned citations alongside their paragraph and keeps other sources out of the body', () => {
  const content = '已公布 **实施细则**。\n\n```txt\n未匹配到正文的引用\n```';
  const citations = [
    source,
    { url: 'https://example.org/official', title: '官方公告', end: content.indexOf('\n') },
    { url: 'https://example.org/other', title: '补充材料', end: content.indexOf('正文') },
  ];
  const rendered = createMessageParser(content, citations).render(content);
  assert.match(rendered, /<strong>实施细则<\/strong>。 <a href="https:\/\/example\.org\/official" title="官方公告">\[来源 2\]<\/a><\/p>/);
  assert.doesNotMatch(rendered, /example\.org\/(report|other)|完整标题|补充材料/);
});
