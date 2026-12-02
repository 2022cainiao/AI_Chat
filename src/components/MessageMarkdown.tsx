import MarkdownIt from 'markdown-it';
import { memo } from 'react';
import { Alert, Linking, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import Markdown from 'react-native-markdown-display';
import type { ASTNode, RenderRules } from 'react-native-markdown-display';

import { colors, fonts } from '../theme';

const parser = new MarkdownIt({ html: false, linkify: false, typographer: false, breaks: true });
const monospace = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' });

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

export const MessageMarkdown = memo(function MessageMarkdown({ content }: { content: string }) {
  return (
    <View style={styles.container}>
      <Markdown markdownit={parser} rules={rules} style={markdownStyles} onLinkPress={openLink}>
        {content}
      </Markdown>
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
});
