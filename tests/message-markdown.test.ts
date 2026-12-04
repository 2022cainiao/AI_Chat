import assert from 'node:assert/strict';
import test from 'node:test';

import { createMessageParser } from '../src/lib/message-markdown';

const source = { url: 'https://example.org/report', title: '[1] 新闻报道的完整标题' };

test('links the short number of a saved Exa citation where it occurs in the answer', () => {
  const content = '## 结论\n\n公告仍处于征求意见阶段 [1]。';
  const withCitations = createMessageParser(content, [source]).render(content);
  assert.match(withCitations, /征求意见阶段 <a href="https:\/\/example\.org\/report"[^>]*>\[1\]<\/a>。/);
  assert.doesNotMatch(withCitations, />\[1\] 新闻报道的完整标题/);
});

test('links only existing citation numbers and preserves code, escaped brackets and existing links', () => {
  const content = '公告 **已生效[1][2]**，[3] 无结果。`items[1]`，\\[1]，[原链接 [1]](https://example.com)\n\n```js\nitems[1]\n```';
  const citations = [source, { url: 'https://example.org/official', title: '[2] 官方公告' }];
  const rendered = createMessageParser(content, citations).render(content);
  assert.match(rendered, /<strong>已生效<a[^>]*>\[1\]<\/a><a[^>]*>\[2\]<\/a><\/strong>/);
  assert.equal((rendered.match(/href=/g) ?? []).length, 3);
  assert.match(rendered, /\[3\] 无结果/);
  assert.match(rendered, /<code>items\[1\]<\/code>/);
  assert.match(rendered, /<a href="https:\/\/example\.com">原链接 \[1\]<\/a>/);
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
