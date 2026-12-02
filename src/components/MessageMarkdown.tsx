import Ionicons from '@expo/vector-icons/Ionicons';
import MarkdownIt from 'markdown-it';
import { memo, useMemo, useState } from 'react';
import { Alert, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Markdown from 'react-native-markdown-display';
import type { ASTNode, RenderRules } from 'react-native-markdown-display';

import { colors, fonts } from '../theme';
import type { WebCitation } from '../types';

const parserOptions = { html: false, linkify: false, typographer: false, breaks: true };
const parser = new MarkdownIt(parserOptions);
const monospace = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' });

function createCitationParser(content: string, citations: WebCitation[]) {
  const markdown = new MarkdownIt(parserOptions);
  markdown.core.ruler.push('web_citations', (state) => {
    const inlineBlocks = state.tokens.filter((token) => token.type === 'inline' && token.map && token.children);
    const sourceLinks = new state.Token('inline', '', 0);
    sourceLinks.children = [];
    for (const [index, { url, title, end }] of citations.entries()) {
      // Attach links after parsed inline content so they cannot split Markdown syntax.
      const line = end === undefined ? -1 : content.slice(0, end).split(/\r\n?|\n/).length - 1;
      const block = inlineBlocks.find(({ map }) => map && map[0] <= line && line < map[1]);
      const prefix = new state.Token('text', '', 0);
      prefix.content = ' ';
      const link = new state.Token('link_open', 'a', 1);
      link.attrSet('href', url);
      link.attrSet('title', title);
      const label = new state.Token('text', '', 0);
      label.content = block ? `[来源 ${index + 1}]` : `[来源 ${index + 1}] ${title}`;
      (block?.children ?? sourceLinks.children).push(prefix, link, label, new state.Token('link_close', 'a', -1));
    }
    if (sourceLinks.children.length > 0) {
      const open = new state.Token('paragraph_open', 'p', 1);
      const close = new state.Token('paragraph_close', 'p', -1);
      open.block = close.block = true;
      state.tokens.push(open, sourceLinks, close);
    }
  });
  return markdown;
}

function renderCode(node: ASTNode) {
  return (
    <ScrollView key={node.key} horizontal nestedScrollEnabled accessibilityLabel="回复代码块" style={styles.codeContainer}>
      <Text selectable style={styles.code}>{node.content.replace(/\n$/, '')}</Text>
    </ScrollView>
  );
}

const rules: RenderRules = {
  textgroup: (node, children, _parents, inheritedStyles) => (
    <Text key={node.key} selectable style={inheritedStyles.textgroup}>{children}</Text>
  ),
  fence: renderCode,
  code_block: renderCode,
  table: (node, children) => {
    const columns = node.children[0]?.children[0]?.children.length ?? 1;
    return (
      <ScrollView key={node.key} horizontal nestedScrollEnabled accessibilityLabel="回复表格" style={styles.tableContainer}>
        <View style={[styles.table, { width: columns * 135 }]}>{children}</View>
      </ScrollView>
    );
  },
  image: (node) => (
    <Text key={node.key} selectable style={styles.imageDescription}>
      {node.attributes.alt || '图片链接'}
    </Text>
  ),
};

function openLink(url: string): boolean {
  if (/^https?:\/\//i.test(url)) {
    Linking.openURL(url).catch(() => Alert.alert('链接打开失败', '请检查链接和网络后重试。'));
  }
  return false;
}

function WebSources({ citations }: { citations: WebCitation[] }) {
  const [expanded, setExpanded] = useState(false);
  const sources = useMemo(() => Array.from(new Map(citations.map(({ url, title }) => [url, title])), ([url, title]) => ({
    url, title, domain: new URL(url).hostname,
  })), [citations]);
  return (
    <View style={styles.sources}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} style={styles.sourceToggle} onPress={() => setExpanded((value) => !value)}>
        <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={16} color={colors.primary} />
        <Text style={styles.sourceTitle}>网页来源（{sources.length}）</Text>
      </Pressable>
      {expanded ? sources.map(({ url, title, domain }) => (
        <Pressable key={url} accessibilityRole="link" style={styles.sourceRow} onPress={() => openLink(url)}>
          <View style={styles.sourceText}>
            <Text style={styles.sourceTitle} numberOfLines={2}>{title || domain}</Text>
            {title && title !== domain ? <Text style={styles.sourceDomain} numberOfLines={1}>{domain}</Text> : null}
          </View>
          <Ionicons name="open-outline" size={16} color={colors.primary} />
        </Pressable>
      )) : null}
    </View>
  );
}

export const MessageMarkdown = memo(function MessageMarkdown({ content, citations }: { content: string; citations?: WebCitation[] }) {
  const markdown = useMemo(() => citations?.length ? createCitationParser(content, citations) : parser, [content, citations]);
  return (
    <View style={styles.container}>
      <Markdown markdownit={markdown} rules={rules} style={markdownStyles} onLinkPress={openLink}>
        {content}
      </Markdown>
      {citations?.length ? <WebSources citations={citations} /> : null}
    </View>
  );
});

const markdownStyles = StyleSheet.create({
  body: { fontFamily: fonts.regular, fontSize: 16, lineHeight: 28, color: colors.text },
  paragraph: { marginTop: 0, marginBottom: 12 },
  heading1: { fontFamily: fonts.semibold, fontSize: 23, lineHeight: 32, marginTop: 8, marginBottom: 12 },
  heading2: { fontFamily: fonts.semibold, fontSize: 21, lineHeight: 30, marginTop: 8, marginBottom: 10 },
  heading3: { fontFamily: fonts.semibold, fontSize: 18, lineHeight: 28, marginTop: 6, marginBottom: 8 },
  heading4: { fontFamily: fonts.semibold, fontSize: 17, lineHeight: 27, marginBottom: 8 },
  heading5: { fontFamily: fonts.semibold, fontSize: 16, lineHeight: 26, marginBottom: 8 },
  heading6: { fontFamily: fonts.semibold, fontSize: 16, lineHeight: 26, marginBottom: 8 },
  strong: { fontFamily: fonts.semibold },
  em: { fontStyle: 'italic' },
  bullet_list: { marginBottom: 8 },
  ordered_list: { marginBottom: 8 },
  list_item: { marginBottom: 3 },
  bullet_list_icon: { marginLeft: 0, marginRight: 9, color: colors.primary },
  ordered_list_icon: { marginLeft: 0, marginRight: 8, color: colors.primary },
  blockquote: { backgroundColor: colors.primarySoft, borderLeftWidth: 3, borderColor: colors.primary, borderRadius: 6, marginLeft: 0, paddingHorizontal: 12, paddingTop: 10, marginBottom: 12 },
  code_inline: { fontFamily: monospace, fontSize: 14, backgroundColor: colors.inset, color: colors.text, borderWidth: 0, paddingHorizontal: 3, paddingVertical: 1 },
  tr: { flexDirection: 'row', borderBottomWidth: 1, borderColor: colors.border },
  th: { flex: 0, flexBasis: 135, flexGrow: 0, flexShrink: 0, width: 135, padding: 10, backgroundColor: colors.primarySoft },
  td: { flex: 0, flexBasis: 135, flexGrow: 0, flexShrink: 0, width: 135, padding: 10 },
  link: { color: colors.primary, textDecorationLine: 'underline' },
  hr: { height: 1, backgroundColor: colors.border, marginVertical: 12 },
});

const styles = StyleSheet.create({
  container: { minWidth: 0, maxWidth: '100%', flexShrink: 1 },
  codeContainer: { maxWidth: '100%', backgroundColor: colors.inset, borderRadius: 10, marginVertical: 6 },
  code: { fontFamily: monospace, color: colors.text, fontSize: 13, lineHeight: 22, padding: 12 },
  tableContainer: { maxWidth: '100%', marginBottom: 12 },
  table: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, overflow: 'hidden' },
  imageDescription: { fontFamily: fonts.regular, color: colors.muted, fontSize: 14 },
  sources: { borderTopWidth: 1, borderColor: colors.border },
  sourceToggle: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 },
  sourceRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderTopWidth: 1, borderColor: colors.border },
  sourceText: { minWidth: 0, flex: 1, gap: 3 },
  sourceTitle: { fontFamily: fonts.medium, fontSize: 13, color: colors.primary },
  sourceDomain: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted },
});
