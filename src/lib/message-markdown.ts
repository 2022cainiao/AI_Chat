import MarkdownIt from 'markdown-it';

import type { WebCitation } from '../types';
import { sourceUrl } from './web-search';

const parserOptions = { html: false, linkify: false, typographer: false, breaks: true };
const parser = new MarkdownIt(parserOptions);

export function createMessageParser(content: string, citations?: readonly WebCitation[]) {
  if (!citations?.length) return parser;
  const numberedSources = new Map<string, WebCitation>();
  for (const citation of citations) {
    const number = /^\[([1-9]\d*)\]\s/u.exec(citation.title)?.[1];
    if (number && citation.end === undefined && sourceUrl(citation.url)) numberedSources.set(number, citation);
  }
  if (!numberedSources.size && !citations.some(({ end }) => end !== undefined)) return parser;

  const markdown = new MarkdownIt(parserOptions);
  if (numberedSources.size) markdown.core.ruler.after('inline', 'numbered_search_citations', (state) => {
    for (const block of state.tokens) {
      if (!block.children) continue;
      let insideLink = false;
      block.children = block.children.flatMap((token) => {
        if (token.type === 'link_open') insideLink = true;
        if (token.type === 'link_close') insideLink = false;
        if (insideLink || token.type !== 'text') return [token];
        const children: typeof block.children = [];
        let end = 0;
        function appendText(content: string) {
          if (!content) return;
          const text = new state.Token('text', '', 0);
          text.content = content;
          children.push(text);
        }
        for (const match of token.content.matchAll(/\[([1-9]\d*)\]/gu)) {
          const citation = numberedSources.get(match[1]);
          if (!citation) continue;
          appendText(token.content.slice(end, match.index));
          const link = new state.Token('link_open', 'a', 1);
          link.attrSet('href', citation.url);
          link.attrSet('title', citation.title);
          children.push(link);
          appendText(match[0]);
          children.push(new state.Token('link_close', 'a', -1));
          end = match.index + match[0].length;
        }
        if (!end) return [token];
        appendText(token.content.slice(end));
        return children;
      });
    }
  });
  markdown.core.ruler.push('web_citations', (state) => {
    const inlineBlocks = state.tokens.filter((token) => token.type === 'inline' && token.map && token.children);
    for (const [index, { url, title, end }] of citations.entries()) {
      if (end === undefined || !sourceUrl(url)) continue;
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
