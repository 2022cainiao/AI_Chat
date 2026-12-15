import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import type { ReactNode } from 'react';
import {
  ActivityIndicator, Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { SearchOption } from '../lib/chat-route';
import { messageImages } from '../lib/attachments';
import type { Reask } from '../lib/chat-turns';
import { sameSearchSource } from '../lib/providers';
import { QUESTION_MODES } from '../lib/question-modes';
import { WEB_SEARCH_CHANNEL_NAMES } from '../lib/web-search';
import { fonts, themedStyles } from '../theme';
import type { ChatMessage, SearchOverride, SearchPreference, SearchSource, WebSearchChannel } from '../types';

function ActionSheet({ title, pending, onClose, children }: {
  title: string; pending: boolean; onClose: () => void; children: ReactNode;
}) {
  const { colors, styles } = useStyles();
  return (
    <Modal transparent animationType="fade" onRequestClose={() => { if (!pending) onClose(); }}>
      <KeyboardAvoidingView style={styles.overlay} behavior={Platform.OS === 'web' ? undefined : 'padding'}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityLabel="关闭" disabled={pending} onPress={onClose} />
        <SafeAreaView edges={['bottom']} style={styles.sheet}>
          <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.title}>{title}</Text>
            <Pressable style={styles.close} disabled={pending} accessibilityLabel="关闭" onPress={onClose}>
              <Ionicons name="close" color={colors.text} size={22} />
            </Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.body}>
            {children}
            {pending ? <ActivityIndicator color={colors.primary} /> : null}
          </ScrollView>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const PREFERENCES = [
  { value: false, title: '关闭', hint: '只使用对话和模型知识' },
  { value: true, title: '智能', hint: '根据问题决定是否搜索' },
  { value: 'required', title: '强制', hint: '要求联网核实，搜索未确认时提示失败' },
] as const;

function SearchSources({ choices, source, saved, disabled, onChange }: {
  choices: SearchOption[];
  source: SearchSource;
  saved: SearchSource;
  disabled?: boolean;
  onChange: (source: SearchSource) => void;
}) {
  const { styles } = useStyles();
  return <>
    <Text style={styles.label}>本次搜索来源</Text>
    {choices.map((item) => (
      <Pressable key={JSON.stringify(item.source)} accessibilityRole="radio" aria-checked={sameSearchSource(item.source, source)}
        disabled={disabled || !item.available} onPress={() => onChange(item.source)}
        style={[styles.row, sameSearchSource(item.source, source) && styles.selected, !item.available && styles.disabled]}>
        <Text style={styles.label}>{item.label}{sameSearchSource(item.source, saved) ? ' · 默认' : ''}{item.available ? '' : ' · 不可用'}</Text>
      </Pressable>
    ))}
  </>;
}

export function VerifySheet({ reply, saved, choices, onVerify, onSettings, onClose }: {
  reply: ChatMessage;
  saved: SearchSource;
  choices: SearchOption[];
  onVerify: (replyId: string, focus: string, source: SearchSource) => boolean;
  onSettings: () => void;
  onClose: () => void;
}) {
  const { colors, styles, inputProps } = useStyles();
  const [focus, setFocus] = useState('');
  const [source, setSource] = useState(saved);
  const [error, setError] = useState('');
  const available = choices.some((item) => item.available && sameSearchSource(source, item.source));

  function submit() {
    try {
      if (onVerify(reply.id, focus, source)) onClose();
      else setError('请等待当前操作完成。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法开始核查，请检查联网配置。');
    }
  }

  return (
    <ActionSheet title="继续核查" pending={false} onClose={onClose}>
      <Text style={styles.hint} numberOfLines={3}>{reply.content}</Text>
      <TextInput {...inputProps} style={styles.editor} accessibilityLabel="核查重点" placeholder="想核实哪一点？留空则检查关键事实和遗漏"
        placeholderTextColor={colors.muted} multiline maxLength={500} value={focus} onChangeText={setFocus} />
      <SearchSources choices={choices} source={source} saved={saved} onChange={setSource} />
      {typeof source === 'object' ? <Text style={styles.hint}>将把核查重点和脱敏的问答摘录发给所选搜索服务。</Text> : null}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {available ? <Pressable style={styles.primary} onPress={submit}>
        <Text style={styles.primaryText}>联网核查并追加回答</Text>
      </Pressable> : <Pressable style={styles.row} onPress={onSettings}><Text style={styles.linkText}>配置联网来源</Text></Pressable>}
    </ActionSheet>
  );
}

export function SearchPicker({ selected, defaults, choices, onSave, onApply, onSettings, onClose }: {
  selected?: SearchOverride;
  defaults: SearchOverride;
  choices: SearchOption[];
  onSave: (preference: SearchPreference) => Promise<void>;
  onApply: (value?: SearchOverride) => void;
  onSettings: () => void;
  onClose: () => void;
}) {
  const { styles } = useStyles();
  const [preference, setPreference] = useState<SearchPreference>((selected ?? defaults).preference);
  const [source, setSource] = useState<SearchSource>((selected ?? defaults).source);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const available = choices.some((item) => item.available && sameSearchSource(source, item.source));
  const canApply = !pending && (!preference || available);
  const canSave = canApply && (!preference || sameSearchSource(source, defaults.source));

  async function save() {
    setPending(true);
    try {
      await onSave(preference);
      onApply();
    } catch (cause) {
      setPending(false);
      setError(cause instanceof Error ? cause.message : '联网模式保存失败，请重试。');
    }
  }

  return (
    <ActionSheet title="联网搜索" pending={pending} onClose={onClose}>
      <View style={styles.tabs}>
        {PREFERENCES.map(({ value, title }) => (
          <Pressable key={title} accessibilityRole="radio" aria-checked={value === preference} disabled={pending}
            style={[styles.tab, value === preference && styles.selected]} onPress={() => setPreference(value)}>
            <Text style={styles.label}>{title}</Text>
          </Pressable>
        ))}
      </View>
      <Text style={styles.hint}>{PREFERENCES.find(({ value }) => value === preference)?.hint}。问题中明确要求不联网时会关闭本次搜索。</Text>
      {preference ? <>
        <SearchSources choices={choices} source={source} saved={defaults.source} disabled={pending} onChange={setSource} />
        <Pressable style={styles.link} disabled={pending} onPress={onSettings}>
          <Text style={styles.linkText}>管理默认来源与 Key</Text>
        </Pressable>
      </> : null}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      <Pressable style={[styles.primary, !canApply && styles.disabled]} disabled={!canApply} onPress={() => onApply({ preference, source })}>
        <Text style={styles.primaryText}>仅本次生效</Text>
      </Pressable>
      {canSave ? <Pressable style={styles.row} onPress={save}><Text style={styles.label}>记住此 Key 的联网模式</Text></Pressable> : null}
      {selected ? <Pressable style={styles.link} disabled={pending} onPress={() => onApply()}><Text style={styles.linkText}>取消本次设置</Text></Pressable> : null}
    </ActionSheet>
  );
}

export function ReaskSheet({ question, editing, model, searchChannel, canReuse, onReask, onModels, onClose }: {
  question: ChatMessage;
  editing: boolean;
  model: string;
  searchChannel?: WebSearchChannel;
  canReuse: boolean;
  onReask: (options: Reask) => Promise<void>;
  onModels: () => void;
  onClose: () => void;
}) {
  const { colors, styles, inputProps } = useStyles();
  const [text, setText] = useState(question.content);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const empty = !text.trim() && !question.image && !question.file;

  async function submit(search?: Reask['search']) {
    setPending(true);
    try {
      await onReask({ questionId: question.id, text: editing ? text : undefined, search });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '重新提问失败，请重试。');
      setPending(false);
    }
  }

  return (
    <ActionSheet title={editing ? '编辑问题' : '重新回答'} pending={pending} onClose={onClose}>
      {question.questionMode ? <Text style={styles.label}>{QUESTION_MODES[question.questionMode].label}</Text> : null}
      {question.image ? <View style={styles.images}>
        {messageImages(question).map((image, index) => (
          <Image key={index} source={{ uri: image.uri }} style={styles.image} resizeMode="contain" accessibilityLabel={`沿用第 ${index + 1} 张图片`} />
        ))}
      </View> : null}
      {question.file ? <Text style={styles.hint}>沿用文件「{question.file.name}」全文</Text> : null}
      {editing ? (
        <TextInput {...inputProps} accessibilityLabel="修改原问题" autoFocus multiline value={text} onChangeText={setText} editable={!pending}
          style={styles.editor} maxLength={32000} placeholder="补充问题" placeholderTextColor={colors.muted} />
      ) : question.content ? <Text numberOfLines={4} style={styles.label}>{question.content}</Text> : null}
      <Text style={styles.hint}>从这条问题创建分支，保留原对话。当前模型为 {model || '未配置'}。{question.verification && !editing
        ? '重新生成或换模型核查将发起新的联网搜索。' : '按 Key 的默认联网设置回答。'}</Text>
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      <Pressable disabled={pending || empty} style={[styles.primary, empty && styles.disabled]} onPress={() => submit()}>
        <Text style={styles.primaryText}>{editing ? '发送修改后的问题' : '重新生成'}</Text>
      </Pressable>
      {!editing ? <>
        <Pressable style={styles.row} disabled={pending} onPress={onModels}><Text style={styles.label}>换模型回答</Text></Pressable>
        {canReuse ? <Pressable style={styles.row} disabled={pending} onPress={() => submit('evidence')}><Text style={styles.label}>用已有网页资料回答</Text></Pressable> : null}
        {searchChannel ? <Pressable style={styles.row} disabled={pending} onPress={() => submit('required')}><Text style={styles.label}>重新联网回答 · {WEB_SEARCH_CHANNEL_NAMES[searchChannel]}</Text></Pressable> : null}
      </> : null}
    </ActionSheet>
  );
}

const useStyles = themedStyles((colors) => StyleSheet.create({
  overlay: { flex: 1, backgroundColor: colors.scrim, justifyContent: 'flex-end' },
  sheet: { width: '100%', maxWidth: 640, alignSelf: 'center', maxHeight: '90%', paddingHorizontal: 16, paddingTop: 10, borderTopLeftRadius: 24, borderTopRightRadius: 24, backgroundColor: colors.background },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: 20, color: colors.text },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  body: { gap: 10, paddingVertical: 12 },
  tabs: { flexDirection: 'row', gap: 8 },
  tab: { flex: 1, justifyContent: 'center', alignItems: 'center', minHeight: 46, borderRadius: 12, backgroundColor: colors.surface },
  row: { minHeight: 48, padding: 12, backgroundColor: colors.surface, borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
  selected: { backgroundColor: colors.primarySoft, borderColor: colors.primary, borderWidth: 1 },
  disabled: { opacity: 0.45 },
  label: { fontFamily: fonts.medium, fontSize: 15, color: colors.text },
  hint: { fontFamily: fonts.regular, fontSize: 13, lineHeight: 20, color: colors.muted },
  link: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  linkText: { fontFamily: fonts.medium, fontSize: 14, color: colors.primary },
  error: { fontFamily: fonts.regular, fontSize: 14, color: colors.danger },
  primary: { minHeight: 48, padding: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primary, borderRadius: 12 },
  primaryText: { fontFamily: fonts.semibold, fontSize: 15, color: colors.onPrimary },
  images: { flexDirection: 'row', gap: 8 },
  image: { width: 82, height: 82, borderRadius: 10 },
  editor: { minHeight: 96, maxHeight: 200, padding: 12, backgroundColor: colors.surface, color: colors.text, textAlignVertical: 'top', fontSize: 16, borderRadius: 12 },
}));
