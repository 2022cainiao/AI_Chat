import MarkdownIt from 'markdown-it';

import type { WebCitation } from '../types';

const parserOptions = { html: false, linkify: false, typographer: false, breaks: true };
const parser = new MarkdownIt(parserOptions);

export function createMessageParser(content: string, citations?: readonly WebCitation[]) {
  if (!citations?.some(({ end }) => end !== undefined)) return parser;

  const markdown = new MarkdownIt(parserOptions);
  markdown.core.ruler.push('web_citations', (state) => {
    const inlineBlocks = state.tokens.filter((token) => token.type === 'inline' && token.map && token.children);
    for (const [index, { url, title, end }] of citations.entries()) {
      if (end === undefined) continue;
      const line = content.slice(0, end).split(/\r\n?|\n/).length - 1;
      const children = inlineBlocks.find(({ map }) => map && map[0] <= line && line < map[1])?.children;
      if (!children) continue;

      // Append to parsed inline content so a citation cannot split Markdown syntax.
      const prefix = new state.Token('text', '', 0);
      prefix.content = ' ';
      const link = new state.Token('link_open', 'a', 1);
      link.attrSet('href', url);
      link.attrSet('title', title);
      const label = new state.Token('text', '', 0);
      label.content = `[来源 ${index + 1}]`;
      children.push(prefix, link, label, new state.Token('link_close', 'a', -1));
    }
  });
  return markdown;
}
