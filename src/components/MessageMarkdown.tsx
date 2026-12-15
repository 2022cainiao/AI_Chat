import Ionicons from '@expo/vector-icons/Ionicons';
import { setStringAsync } from 'expo-clipboard';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Markdown from 'react-native-markdown-display';
import type { ASTNode, RenderRules } from 'react-native-markdown-display';

import { fonts, themedStyles } from '../theme';
import { createMessageParser } from '../lib/message-markdown';
import { summarizeWebSources } from '../lib/web-search';
import type { WebCitation } from '../types';

const monospace = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' });

function CodeBlock({ content, canCopyCode }: { content: string; canCopyCode: boolean }) {
  const { colors, styles } = useStyles();
  const [status, setStatus] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle');
  const copying = useRef(false);

  useEffect(() => {
    if (status !== 'copied') return;
    const timer = setTimeout(() => setStatus('idle'), 2000);
    return () => clearTimeout(timer);
  }, [status]);

  async function copyCode() {
    if (copying.current) return;
    copying.current = true;
    setStatus('copying');
    try {
      if (Platform.OS === 'web') {
        await navigator.clipboard.writeText(content);
      } else if (!(await setStringAsync(content))) {
        throw new Error('Clipboard write failed');
      }
      setStatus('copied');
    } catch {
      setStatus('failed');
    } finally {
      copying.current = false;
    }
  }

  const copied = status === 'copied';
  return (
    <View style={styles.codeContainer}>
      {canCopyCode ? (
        <View style={styles.codeHeader}>
          <Pressable accessibilityRole="button" accessibilityLabel={copied ? '代码已复制' : '复制此代码块'}
            accessibilityState={{ disabled: status === 'copying' }} disabled={status === 'copying'}
            onPress={copyCode} style={styles.copyCode}>
            <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={15} color={colors.primary} />
            <Text accessibilityLiveRegion="polite" style={styles.copyCodeText}>
              {copied ? '已复制' : status === 'copying' ? '复制中…' : '复制代码'}
            </Text>
          </Pressable>
        </View>
      ) : null}
      {canCopyCode && status === 'failed' ? (
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.copyError}>
          复制失败，请检查剪贴板权限后重试。
        </Text>
      ) : null}
      <ScrollView horizontal nestedScrollEnabled accessibilityLabel="回复代码块" style={styles.codeScroll}>
        <Text selectable style={styles.code}>{content.replace(/\n$/, '')}</Text>
      </ScrollView>
    </View>
  );
}

const rules = (styles: ReturnType<typeof useStyles>['styles']): RenderRules => ({
  textgroup: (node, children, _parents, inheritedStyles) => (
    <Text key={node.key} selectable style={inheritedStyles.textgroup}>{children}</Text>
  ),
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
});

function openLink(url: string): boolean {
  if (/^https?:\/\//i.test(url)) {
    Linking.openURL(url).catch(() => Alert.alert('链接打开失败', '请检查链接和网络后重试。'));
  }
  return false;
}

function WebSources({ citations }: { citations: WebCitation[] }) {
  const { colors, styles } = useStyles();
  const [expanded, setExpanded] = useState(false);
  const sources = useMemo(() => summarizeWebSources(citations), [citations]);
  if (!sources.length) return null;
  return (
    <View style={styles.sources}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} style={styles.sourceToggle} onPress={() => setExpanded((value) => !value)}>
        <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={16} color={colors.primary} />
        <Text style={styles.sourceTitle}>网页来源（{sources.length}）</Text>
      </Pressable>
      {expanded ? sources.map(({ url, title, domain, path }) => (
        <Pressable key={url} accessibilityRole="link" style={styles.sourceRow} onPress={() => openLink(url)}>
          <View style={styles.sourceText}>
            <Text style={styles.sourceTitle} numberOfLines={2}>{title && title !== domain ? title : path || domain}</Text>
            {(title && title !== domain) || path ? <Text style={styles.sourceDomain} numberOfLines={1}>{domain}</Text> : null}
          </View>
          <Ionicons name="open-outline" size={16} color={colors.primary} />
        </Pressable>
      )) : null}
    </View>
  );
}

export const MessageMarkdown = memo(function MessageMarkdown({ content, citations, canCopyCode = false }: {
  content: string;
  citations?: WebCitation[];
  canCopyCode?: boolean;
}) {
  const { styles } = useStyles();
  const { styles: markdownStyles } = useMarkdownStyles();
  const positionedContent = citations?.some(({ end }) => end !== undefined) ? content : '';
  const markdown = useMemo(() => createMessageParser(positionedContent, citations), [positionedContent, citations]);
  const renderRules = useMemo<RenderRules>(() => {
    const renderCode = (node: ASTNode) => <CodeBlock key={node.key} content={node.content} canCopyCode={canCopyCode} />;
    return { ...rules(styles), fence: renderCode, code_block: renderCode };
  }, [canCopyCode, styles]);
  return (
    <View style={styles.container}>
      <Markdown markdownit={markdown} rules={renderRules} style={markdownStyles} onLinkPress={openLink}>
        {content}
      </Markdown>
      {citations?.length ? <WebSources citations={citations} /> : null}
    </View>
  );
});

const useMarkdownStyles = themedStyles((colors) => StyleSheet.create({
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
}));

const useStyles = themedStyles((colors) => StyleSheet.create({
  container: { minWidth: 0, maxWidth: '100%', flexShrink: 1 },
  codeContainer: { maxWidth: '100%', backgroundColor: colors.inset, borderRadius: 10, marginVertical: 6 },
  codeHeader: { alignItems: 'flex-end', borderBottomWidth: 1, borderColor: colors.border, paddingHorizontal: 4 },
  copyCode: { minHeight: 44, minWidth: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 8 },
  copyCodeText: { fontFamily: fonts.medium, fontSize: 13, color: colors.primary },
  copyError: { fontFamily: fonts.regular, fontSize: 13, lineHeight: 20, color: colors.danger, paddingHorizontal: 12, paddingTop: 8 },
  codeScroll: { maxWidth: '100%' },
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
}));
