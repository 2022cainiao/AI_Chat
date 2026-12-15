import Ionicons from '@expo/vector-icons/Ionicons';
import { setStringAsync } from 'expo-clipboard';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentRef } from 'react';
import {
  ActivityIndicator, Alert, FlatList, Image, Keyboard, KeyboardAvoidingView, Modal,
  Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { pickImage, removeImage } from '../services/images';
import { colors, fonts } from '../theme';
import { PROVIDER_NAMES, sameSearchSource } from '../lib/providers';
import type { ChatMessage, Conversation, ProviderId, ProviderSettings, ReplyRetryMode, SearchOverride, SearchPreference, SearchSource, WebSearchChannel } from '../types';
import type { Reask } from '../lib/chat-turns';
import type { SearchOption } from '../lib/chat-route';
import { ReaskSheet, SearchPicker, VerifySheet } from './ChatActions';
import { mergeChatDraft } from '../lib/chat-drafts';
import type { ChatDraft } from '../lib/chat-drafts';
import { ProviderIcon } from './ProviderIcon';
import { MessageMarkdown } from './MessageMarkdown';
import { contextNotice, prepareContext } from '../lib/context';
import { FEATURED_QUESTION_MODES, QUESTION_MODE_GROUPS, QUESTION_MODES } from '../lib/question-modes';
import type { QuestionMode } from '../lib/question-modes';
import { getWebSearchEndpoint, limitWebSearchInput, WEB_SEARCH_CHANNEL_NAMES } from '../lib/web-search';
import type { SearchSettings } from '../lib/web-search';
import { resolveReplySearch } from '../lib/search-intent';
import type { ExaProgress } from '../lib/exa-research';

type Props = {
  conversation?: Conversation;
  draft?: ChatDraft;
  onDraftChange: (draft: ChatDraft) => void;
  configured: boolean;
  model: string;
  keyLabel?: string;
  selectedKeyMissing: boolean;
  provider: ProviderId;
  settings: SearchSettings & Pick<ProviderSettings, 'inputBudgetTokens' | 'autoMemory'>;
  exa?: { used: number | null; limit: number };
  exaProgress?: ExaProgress & { replyId: string };
  searchPreference?: SearchPreference;
  searchChannel?: WebSearchChannel;
  retryChannel?: WebSearchChannel;
  searchSource: SearchSource;
  keyId?: string;
  delegates: SearchOption[];
  activeReply?: { id: string; startedAt: number; channel?: WebSearchChannel; searching?: boolean };
  versions: Map<string, string[]>;
  initialQuestionId?: string;
  onVersion: (id: string, questionId: string) => void;
  onReask: (options: Reask) => Promise<void>;
  onVerify: (replyId: string, focus: string, source: SearchSource) => boolean;
  reopenChat: number;
  busy: boolean;
  retainedReplyId?: string;
  canReuseSearchEvidence: boolean;
  error: string;
  onSettings: () => void;
  onModels: (questionId?: string) => void;
  onHistory: () => void;
  onDismissError: () => void;
  onSearchPreferenceChange: (enabled: SearchPreference) => Promise<void>;
  onSend: (draft: ChatDraft, override?: SearchOverride) => boolean;
  onStop: () => void;
  onRetry: (mode?: ReplyRetryMode) => void;
};

const MODE_ICONS = {
  game: 'game-controller-outline', code: 'code-slash-outline',
  travel: 'map-outline', entertainment: 'ticket-outline', knowledge: 'bulb-outline', news: 'newspaper-outline',
} as const;
const LATEST_MESSAGE_DISTANCE = 100;
const INPUT_VERTICAL_PADDING = 20;
const INPUT_LINE_HEIGHT = 26;
const KEEP_VISIBLE_MESSAGE = { minIndexForVisible: 0 };
const FOLLOW_LATEST_MESSAGE = { ...KEEP_VISIBLE_MESSAGE, autoscrollToTopThreshold: LATEST_MESSAGE_DISTANCE };
const EMPTY_DRAFT: ChatDraft = { text: '' };

function duration(ms: number) {
  return `${(ms / 1000).toFixed(1)} 秒`;
}

function ReplyTimer({ startedAt, channel, searching }: NonNullable<Props['activeReply']>) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const phase = searching === undefined ? '' : searching ? '正在搜索网页 · ' : '正在整理回复 · ';
  return <Text style={styles.messageModel}>{channel ? `${WEB_SEARCH_CHANNEL_NAMES[channel]} · ` : ''}{phase}已用 {Math.max(0, Math.floor((now - startedAt) / 1000))} 秒</Text>;
}

function QuotePreview({ message, onRemove }: { message: ChatMessage; onRemove?: () => void }) {
  return (
    <View style={styles.quote}>
      <Text style={[styles.messageModel, styles.flex]} numberOfLines={2}>
        {message.role === 'user' ? '我' : message.model || '助手'} · {message.image ? '[图片] ' : ''}{message.content}
      </Text>
      {onRemove ? (
        <Pressable accessibilityLabel="取消引用" hitSlop={10} onPress={onRemove}>
          <Ionicons name="close-circle" size={21} color={colors.muted} />
        </Pressable>
      ) : null}
    </View>
  );
}

function Versions({ ids, activeId, onVersion }: { ids: string[]; activeId: string; onVersion: (id: string) => void }) {
  const index = ids.indexOf(activeId);
  if (ids.length < 2 || index < 0) return null;
  return (
    <View style={styles.versionRow}>
      <Pressable style={styles.versionButton} accessibilityLabel="上一个分支" disabled={!index} onPress={() => onVersion(ids[index - 1])}>
        <Ionicons name="chevron-back" size={16} color={index ? colors.primary : colors.border} />
      </Pressable>
      <Text style={styles.messageModel}>分支 {index + 1}/{ids.length}</Text>
      <Pressable style={styles.versionButton} accessibilityLabel="下一个分支" disabled={!ids[index + 1]} onPress={() => onVersion(ids[index + 1])}>
        <Ionicons name="chevron-forward" size={16} color={ids[index + 1] ? colors.primary : colors.border} />
      </Pressable>
    </View>
  );
}

function QuestionModeOptions({ modes, selected, onSelect }: {
  modes: readonly QuestionMode[];
  selected?: QuestionMode;
  onSelect: (mode: QuestionMode) => void;
}) {
  return (
    <View style={styles.modeGrid}>
      {modes.map((mode) => (
        <Pressable key={mode} accessibilityRole="button" accessibilityState={{ selected: selected === mode }}
          onPress={() => onSelect(mode)} style={[styles.modeCard, selected === mode && styles.modeCardSelected]}>
          <Ionicons name={MODE_ICONS[mode]} size={20} color={colors.primary} />
          <Text style={styles.modeTitle}>{QUESTION_MODES[mode].label}</Text>
          <Text style={styles.modeDetail}>{QUESTION_MODES[mode].detail}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function webSearchLabel(message: ChatMessage): string {
  switch (message.webSearch?.status) {
    case 'searched': {
      const { channel, pageRead } = message.webSearch;
      const label = channel ? `已联网搜索 · ${WEB_SEARCH_CHANNEL_NAMES[channel]}` : '已联网搜索';
      if (!message.webSearch.citations?.length) return `${label} · 未返回网页来源`;
      if (message.webSearch?.coverage === 'partial') return `${label} · ${channel === 'exa' ? '仍有待核实项' : '清单未核全'}`;
      if (pageRead === 'fresh') return `${label} · 已读取原页`;
      if (pageRead === 'limited') return `${label} · 原页资料有限`;
      if (pageRead === 'unavailable') return `${label} · 本次仅采用搜索摘录`;
      return label;
    }
    case 'skipped': return '本次未执行网页搜索';
    case 'failed': return '联网搜索未完成';
    case 'pending': return message.status === 'streaming' ? '正在准备回复…' : '联网查询已停止';
    default: return '';
  }
}

const EXA_PHASE_LABELS = { planning: '正在整理查询…', searching: '正在搜索网页…', reviewing: '正在核对资料…', reading: '正在读取原页…' };
const EXA_ACTIVITY_LABELS = {
  searching: { running: '正在搜索', done: '已搜索', failed: '搜索失败', stopped: '搜索已停止' },
  reading: { running: '正在读取', done: '已读取', failed: '未读到原页', stopped: '读取已停止' },
};

function ExaSearchActivity({ progress }: { progress: ExaProgress }) {
  const [expanded, setExpanded] = useState(false);
  const { phase, activities } = progress;
  if (!phase && !activities.length) return null;
  const label = phase ? EXA_PHASE_LABELS[phase] : `搜索活动（${activities.length} 项）`;
  const active = activities.at(-1);
  return (
    <View>
      {activities.length ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded }} style={styles.searchActivity} onPress={() => setExpanded(!expanded)}>
          <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={15} color={colors.primary} />
          <Text style={styles.searchText} accessibilityLiveRegion="polite">{label}</Text>
        </Pressable>
      ) : <Text style={styles.messageModel} accessibilityLiveRegion="polite">{label}</Text>}
      {expanded ? activities.map(({ kind, label: detail, status }, index) => (
        <Text key={index} style={styles.messageModel} numberOfLines={3}>
          {EXA_ACTIVITY_LABELS[kind][status]} · {detail.replace(/\s+/g, ' ')}
        </Text>
      )) : active?.status === 'running' ? (
        <Text style={styles.messageModel} numberOfLines={2}>{active.label.replace(/\s+/g, ' ')}</Text>
      ) : null}
    </View>
  );
}

function CopyReplyButton({ content, onError }: { content: string; onError: (message: string) => void }) {
  const [status, setStatus] = useState<'idle' | 'copying' | 'copied'>('idle');

  useEffect(() => {
    if (status !== 'copied') return;
    const timer = setTimeout(() => setStatus('idle'), 2000);
    return () => clearTimeout(timer);
  }, [status]);

  async function copyReply() {
    setStatus('copying');
    try {
      if (Platform.OS === 'web') {
        await navigator.clipboard.writeText(content);
      } else if (!(await setStringAsync(content))) {
        throw new Error('Clipboard write failed');
      }
      setStatus('copied');
    } catch {
      setStatus('idle');
      onError('复制失败，请检查剪贴板权限后重试。');
    }
  }

  const copied = status === 'copied';
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={copied ? '已复制整条回复' : '复制整条回复'}
      disabled={status === 'copying'} onPress={copyReply} style={styles.copyReply}>
      <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={16} color={colors.primary} />
      <Text accessibilityLiveRegion="polite" style={styles.retryText}>{copied ? '已复制' : '复制'}</Text>
    </Pressable>
  );
}

export function ChatScreen(props: Props) {
  const { conversation, configured, model, busy, error, settings, exa, searchPreference } = props;
  const [draft, setDraft] = useState<ChatDraft>(() => props.draft ?? EMPTY_DRAFT);
  const currentDraft = useRef(draft);
  const [picking, setPicking] = useState(false);
  const [preview, setPreview] = useState<string>();
  const [inputFocused, setInputFocused] = useState(false);
  const [contentHeight, setContentHeight] = useState(0);
  const [contextPreview, setContextPreview] = useState('');
  const [modePickerOpen, setModePickerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [action, setAction] = useState<{ question: ChatMessage; editing: boolean }>();
  const [verifyReply, setVerifyReply] = useState<ChatMessage>();
  const [actionError, setActionError] = useState('');
  const [showLatest, setShowLatest] = useState(false);
  const mounted = useRef(true);
  const { text, image, mode, replyToId } = draft;
  const owner = draft.search?.owner;
  const temporary = owner && owner.keyId === props.keyId && owner.provider === props.provider && owner.model === model
    ? draft.search?.override : undefined;
  const selectedMode = mode === undefined ? undefined : QUESTION_MODES[mode];
  const source = temporary?.source ?? props.searchSource;
  const searchChoices: SearchOption[] = [
    { source: 'current', label: '当前聊天模型', available: Boolean(getWebSearchEndpoint(settings)) },
    { source: 'exa', label: 'Exa', available: Boolean(exa) },
    ...props.delegates,
  ];
  const usingExa = source === 'exa';
  const searchProvider = typeof source === 'object' ? source.provider : props.provider;
  const nativeSearchAvailable = source === 'current' && Boolean(getWebSearchEndpoint(settings));
  const delegate = typeof source === 'object' ? props.delegates.find((item) => sameSearchSource(item.source, source)) : undefined;
  const searchAvailable = configured && (usingExa ? Boolean(exa) : nativeSearchAvailable || Boolean(delegate));
  const defaultPreference = searchPreference ?? selectedMode?.useSearch ?? false;
  const searchEnabled = temporary?.preference ?? defaultPreference;
  const sourceLabel = delegate?.label.split(' · ')[0] ?? (usingExa ? 'Exa'
    : getWebSearchEndpoint(settings)?.relay ? WEB_SEARCH_CHANNEL_NAMES.relay : PROVIDER_NAMES[props.provider]);
  const searchLabel = searchEnabled ? `${sourceLabel} · ${searchEnabled === 'required' ? '强制' : '智能'}` : '联网关闭';
  const replySearch = resolveReplySearch(searchProvider, usingExa, searchEnabled, text);
  const exaRemaining = !usingExa || exa?.used == null ? undefined : Math.max(0, exa.limit - exa.used);
  const exaNearLimit = exa && exaRemaining !== undefined && exaRemaining <= Math.ceil(exa.limit * 0.2);
  const hasMessages = Boolean(conversation?.messages.length);
  // The latest message is at offset zero, even before older rows are measured.
  const messages = useMemo(() => conversation?.messages.slice().reverse() ?? [], [conversation?.messages]);
  const byId = useMemo(() => new Map(messages.map((item) => [item.id, item])), [messages]);
  const quote = replyToId ? byId.get(replyToId) : undefined;

  const { width, fontScale } = useWindowDimensions();
  const minInputHeight = INPUT_VERTICAL_PADDING + Math.ceil(INPUT_LINE_HEIGHT * Math.max(1, fontScale));
  const inputHeight = text ? Math.max(minInputHeight, contentHeight) : minInputHeight;
  const imageWidth = Math.min(300, width - 116);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const list = useRef<FlatList<ChatMessage>>(null);
  const awayFromLatest = useRef(false);
  const initialQuestion = useRef(props.initialQuestionId);
  const scrollRetry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scrollAttempts = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const questionId = initialQuestion.current;
    const index = questionId ? messages.findIndex((message) => message.id === questionId) : -1;
    if (index > 1) {
      list.current?.scrollToIndex({ index, animated: false, viewPosition: 0.8 });
    } else {
      jumpToLatest(false);
    }
    initialQuestion.current = undefined;
    return () => clearTimeout(scrollRetry.current);
  }, [props.reopenChat]);

  useEffect(() => {
    setSearchOpen(false);
    setActionError('');
  }, [configured, settings.baseUrl, settings.model, settings.provider, settings.relayWebSearch, props.keyId, props.searchSource, props.delegates]);

  useEffect(() => {
    if (busy || (!text.trim() && !image)) {
      setContextPreview('');
      return;
    }
    const timer = setTimeout(() => {
      try {
        const nextMessage: ChatMessage = {
          id: 'draft', role: 'user', content: text.trim(), image, status: 'complete', replyToId,
        };
        setContextPreview(contextNotice(
          prepareContext([...(conversation?.messages ?? []), nextMessage], limitWebSearchInput(settings, nativeSearchAvailable && replySearch !== 'off'), conversation?.memory).summary,
          '下次',
        ));
      } catch (cause) {
        setContextPreview(cause instanceof Error ? cause.message : '');
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [busy, conversation?.messages, conversation?.memory, image, settings, text, nativeSearchAvailable, replySearch, replyToId]);

  function updateDraft(update: Partial<ChatDraft> | null) {
    const next = update === null ? EMPTY_DRAFT : mergeChatDraft(currentDraft.current, update);
    currentDraft.current = next;
    setDraft(next);
    props.onDraftChange(next);
  }

  async function chooseImage() {
    setPicking(true);
    try {
      const selected = await pickImage();
      if (selected) {
        if (!mounted.current) {
          await removeImage(selected).catch(() => undefined);
          return;
        }
        const previousImage = currentDraft.current.image;
        updateDraft({ image: selected });
        if (previousImage) {
          void removeImage(previousImage).catch(() => {
            Alert.alert('图片清理失败', '原附图未能清理，请检查手机存储空间。');
          });
        }
      }
    } catch (cause) {
      Alert.alert('图片读取失败', cause instanceof Error ? cause.message : '请检查相册权限后重试。');
    } finally {
      if (mounted.current) setPicking(false);
    }
  }

  function clearImage() {
    const previous = currentDraft.current.image;
    updateDraft({ image: undefined });
    if (previous) {
      void removeImage(previous).catch(() => undefined);
    }
  }

  function selectMode(next: QuestionMode | undefined) {
    updateDraft({ mode: next });
    setModePickerOpen(false);
  }

  function openModePicker() {
    Keyboard.dismiss();
    setModePickerOpen(true);
  }

  function toggleSearch() {
    setActionError('');
    Keyboard.dismiss();
    if (configured) setSearchOpen(true);
    else props.onSettings();
  }

  function send() {
    setActionError('');
    if (!configured) {
      props.onSettings();
      return;
    }
    try {
      if (props.onSend(draft, temporary)) {
        updateDraft(null);
        setContentHeight(0);
        setModePickerOpen(false);
        jumpToLatest(false);
      }
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : '无法发送消息，请检查 API 配置。');
    }
  }

  function jumpToLatest(animated: boolean) {
    clearTimeout(scrollRetry.current);
    list.current?.scrollToOffset({ offset: 0, animated });
    if (!animated) {
      awayFromLatest.current = false;
      setShowLatest(false);
    }
  }

  function retry(mode: ReplyRetryMode = 'ordinary') {
    setActionError('');
    try {
      props.onRetry(mode);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : '无法重试，请检查 API 配置。');
    }
  }

  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.headerBar}>
        <View style={styles.header}>
          <Pressable style={styles.iconButton} accessibilityRole="button" accessibilityLabel="打开对话菜单" disabled={picking} onPress={() => {
            Keyboard.dismiss();
            props.onHistory();
          }}>
            <Ionicons name="menu-outline" size={25} color={colors.text} />
          </Pressable>
          <View style={styles.headerTitle}>
            <Text style={styles.brand}>AI Chat</Text>
            <Pressable style={styles.modelButton} onPress={() => props.onModels()}
              accessibilityLabel={`切换模型或 API Key${configured && props.keyLabel ? `，当前使用 ${props.keyLabel}` : ''}`}>
              <ProviderIcon provider={props.provider} size={14} />
              <View style={styles.modelDetails}>
                <Text style={styles.model} numberOfLines={1}>{configured ? model : props.selectedKeyMissing ? '重新选择 API Key' : '配置模型'}</Text>
                {configured && props.keyLabel ? <Text style={styles.model} numberOfLines={1}>{props.keyLabel}</Text> : null}
              </View>
              <Ionicons name="chevron-down" size={12} color={colors.muted} />
            </Pressable>
          </View>
          <Pressable style={styles.iconButton} accessibilityLabel="打开 API 配置" onPress={props.onSettings}>
            <Ionicons name="options-outline" size={23} color={colors.text} />
          </Pressable>
        </View>
      </View>

      {actionError || error ? (
        <Pressable accessibilityRole="button" accessibilityHint="点按关闭提示" style={styles.errorBanner} onPress={() => {
          if (actionError) setActionError('');
          else props.onDismissError();
        }}>
          <Text accessibilityLiveRegion="polite" style={styles.errorText}>{actionError || error}</Text>
          <Ionicons name="close" size={18} color={colors.danger} />
        </Pressable>
      ) : null}

      {/* Edge-to-edge Android windows can report the keyboard without resizing the chat area. */}
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'web' ? undefined : 'padding'}>
        <View style={styles.flex}>
          <FlatList
            ref={list} data={messages} keyExtractor={(item) => item.id}
            onScrollToIndexFailed={({ index, averageItemLength }) => {
              if (scrollAttempts.current++ >= 4) return;
              list.current?.scrollToOffset({ offset: index * averageItemLength, animated: false });
              scrollRetry.current = setTimeout(() => list.current?.scrollToIndex({ index, animated: false, viewPosition: 0.8 }), 120);
            }}
            onScrollBeginDrag={() => clearTimeout(scrollRetry.current)}
            inverted={hasMessages}
            maintainVisibleContentPosition={hasMessages && Platform.OS !== 'web'
              ? (showLatest ? KEEP_VISIBLE_MESSAGE : FOLLOW_LATEST_MESSAGE) : undefined}
            scrollEventThrottle={32}
            onScroll={({ nativeEvent }) => {
              const away = Math.abs(nativeEvent.contentOffset.y) > LATEST_MESSAGE_DISTANCE;
              if (away === awayFromLatest.current) return;
              awayFromLatest.current = away;
              setShowLatest(away);
            }}
            onContentSizeChange={() => {
              if (Platform.OS === 'web' && busy && !awayFromLatest.current) list.current?.scrollToOffset({ offset: 0, animated: false });
            }}
            style={styles.flex} contentContainerStyle={[styles.messages, hasMessages && styles.invertedMessages]}
            keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
            ListEmptyComponent={
              <View style={styles.empty}>
                <Text accessibilityRole="header" style={styles.emptyTitle}>今天想查什么？</Text>
                <QuestionModeOptions modes={FEATURED_QUESTION_MODES} selected={mode} onSelect={(next) => {
                  selectMode(next);
                  input.current?.focus();
                }} />
                <Pressable accessibilityRole="button" style={styles.allModes} onPress={openModePicker}>
                  <Text style={styles.configureText}>全部提问场景</Text>
                  <Ionicons name="chevron-forward" size={16} color={colors.primary} />
                </Pressable>
                {!configured ? (
                  <Pressable style={styles.configure} onPress={props.onSettings}>
                    <Ionicons name="key-outline" size={17} color={colors.primary} />
                    <Text style={styles.configureText}>配置我的 API</Text>
                    <Ionicons name="arrow-forward" size={17} color={colors.primary} />
                  </Pressable>
                ) : null}
              </View>
            }
            renderItem={({ item, index }) => {
              const reference = item.replyToId ? byId.get(item.replyToId) : undefined;
              const question = item.role === 'user' ? item : messages[index + 1];
              const canReask = !busy && !picking && question?.role === 'user' && question.status === 'complete';
              const versions = item.role === 'assistant' && question ? props.versions.get(question.id) : undefined;
              return (
              <View style={[styles.messageRow, item.role === 'user' && styles.userRow]}>
                {item.role === 'assistant' ? (
                  <View style={styles.avatar}>
                    {item.provider ? <ProviderIcon provider={item.provider} size={19} /> : <Ionicons name="sparkles-outline" size={17} color={colors.primary} />}
                  </View>
                ) : null}
                <View style={[styles.bubble, item.role === 'user' ? styles.userBubble : styles.assistantBubble]}>
                  {item.role === 'assistant' && item.provider && item.model ? (
                    <Text style={styles.messageModel}>{PROVIDER_NAMES[item.provider]} · {item.model}</Text>
                  ) : null}
                  {props.activeReply?.id === item.id ? <ReplyTimer {...props.activeReply} />
                    : item.elapsedMs !== undefined ? <Text style={styles.messageModel}>
                      {item.researchMs !== undefined ? `检索 ${duration(item.researchMs)} · ` : ''}总计 {duration(item.elapsedMs)}
                    </Text> : null}
                  {reference ? <QuotePreview message={reference} /> : null}
                  {item.verification ? <Text style={styles.retryText}>继续核查</Text> : null}
                  {item.questionMode ? <Text style={styles.messageModel}>{QUESTION_MODES[item.questionMode].label}</Text> : null}
                  {props.exaProgress?.replyId === item.id ? <ExaSearchActivity progress={props.exaProgress} /> : null}
                  {item.webSearch && !(item.webSearch.status === 'pending' && (item.content ||
                    (props.exaProgress?.replyId === item.id && props.exaProgress.phase) ||
                    (props.activeReply?.id === item.id && props.activeReply.searching !== undefined)))
                    ? <Text style={styles.messageModel}>{webSearchLabel(item)}</Text> : null}
                  {props.retainedReplyId === item.id && !props.exaProgress?.phase ? (
                    <View style={styles.waiting}><ActivityIndicator size="small" color={colors.primary} /><Text style={styles.waitingText} accessibilityLiveRegion="polite">正在重试此回复…</Text></View>
                  ) : null}
                  {item.image ? (
                    <Pressable onPress={() => setPreview(item.image?.uri)} accessibilityLabel="查看已发送的图片">
                      <Image
                        source={{ uri: item.image.uri }} resizeMode="contain"
                        style={[styles.messageImage, {
                          width: imageWidth,
                          height: Math.min(380, Math.max(100, imageWidth * item.image.height / item.image.width)),
                        }]}
                      />
                    </Pressable>
                  ) : null}
                  {item.context && contextNotice(item.context) ? (
                    <Text style={styles.contextNotice}>{contextNotice(item.context)}</Text>
                  ) : null}
                  {item.content ? (
                    item.role === 'assistant'
                      ? <MessageMarkdown content={item.content} citations={item.webSearch?.citations} canCopyCode={item.status === 'complete'} />
                      : <Text selectable style={styles.messageText}>{item.content}</Text>
                  ) : null}
                  {item.status === 'streaming' && !item.content && item.webSearch?.status !== 'pending' ? (
                    <View style={styles.waiting}><ActivityIndicator size="small" color={colors.primary} /><Text style={styles.waitingText}>正在思考…</Text></View>
                  ) : null}
                  {item.error ? <Text selectable style={styles.messageError}>{item.error}</Text> : null}
                  {item.status !== 'streaming' ? (
                    <View style={styles.retryActions}>
                      {item.role === 'assistant' && item.content.trim() ? (
                        <CopyReplyButton content={item.content} onError={setActionError} />
                      ) : null}
                      {item.status === 'complete' ? (
                        <Pressable accessibilityRole="button" accessibilityLabel="引用这条消息" style={styles.copyReply} onPress={() => {
                          updateDraft({ replyToId: item.id });
                          input.current?.focus();
                        }}>
                          <Ionicons name="return-down-forward-outline" size={16} color={colors.primary} />
                          <Text style={styles.retryText}>引用</Text>
                        </Pressable>
                      ) : null}
                      {canReask ? (
                        <Pressable accessibilityRole="button" style={styles.copyReply} onPress={() => {
                          Keyboard.dismiss();
                          setAction({ question, editing: item.role === 'user' });
                        }}>
                          <Ionicons name={item.role === 'user' ? 'create-outline' : 'refresh'} size={16} color={colors.primary} />
                          <Text style={styles.retryText}>{item.role === 'user' ? '编辑' : '重新回答'}</Text>
                        </Pressable>
                      ) : null}
                      {canReask && item.role === 'assistant' && item.status === 'complete' && item.content.trim() ? (
                        <Pressable accessibilityRole="button" accessibilityLabel="继续核查这条回答" style={styles.copyReply} onPress={() => {
                          Keyboard.dismiss();
                          setVerifyReply(item);
                        }}>
                          <Ionicons name="search-outline" size={16} color={colors.primary} />
                          <Text style={styles.retryText}>核查</Text>
                        </Pressable>
                      ) : null}
                      {versions && conversation && !busy && !picking ? (
                        <Versions ids={versions} activeId={conversation.id} onVersion={(id) => props.onVersion(id, question.id)} />
                      ) : null}
                    </View>
                  ) : null}
                  {!busy && index === 0 && ['error', 'cancelled'].includes(item.status) ? (
                    <View style={styles.retryActions}>
                      {props.canReuseSearchEvidence ? (
                        <Pressable accessibilityRole="button" style={styles.retry} onPress={() => retry('evidence')}>
                          <Ionicons name="refresh" size={15} color={colors.primary} /><Text style={styles.retryText}>用已有资料重试</Text>
                        </Pressable>
                      ) : null}
                      {!question?.verification ? <Pressable accessibilityRole="button" style={styles.retry} onPress={() => retry()}>
                        <Ionicons name="refresh" size={15} color={colors.primary} /><Text style={styles.retryText}>{item.webSearch ? '普通重试' : '重试'}</Text>
                      </Pressable> : null}
                      {item.webSearch && props.retryChannel ? (
                        <Pressable accessibilityRole="button" style={styles.retry} onPress={() => retry('search')}>
                          <Ionicons name="globe-outline" size={15} color={colors.primary} /><Text style={styles.retryText}>{props.canReuseSearchEvidence ? '重新搜索' : '联网重试'} · {WEB_SEARCH_CHANNEL_NAMES[props.retryChannel]}</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              </View>
              );
            }}
          />
          {hasMessages && showLatest ? (
            <Pressable accessibilityRole="button" accessibilityLabel="回到最新消息" style={styles.latestButton} onPress={() => jumpToLatest(!busy)}>
              <Ionicons name="arrow-down" size={19} color={colors.primary} />
            </Pressable>
          ) : null}
        </View>

        <View style={styles.composerArea}>
          {contextPreview ? <Text accessibilityRole="alert" style={styles.contextPreview}>{contextPreview}</Text> : null}
          {selectedMode && !text && !image ? <Text style={styles.promptExample}>{selectedMode.example}</Text> : null}
          <View style={[styles.composer, inputFocused && styles.composerFocused]}>
            {quote ? <QuotePreview message={quote} onRemove={() => updateDraft({ replyToId: undefined })} /> : null}
            {image ? (
              <View style={styles.attachment}>
                <Pressable onPress={() => setPreview(image.uri)}><Image source={{ uri: image.uri }} style={styles.attachmentImage} /></Pressable>
                <View style={styles.attachmentInfo}><Text style={styles.attachmentTitle}>已选择图片</Text><Text style={styles.attachmentHint}>可以补充问题后发送</Text></View>
                <Pressable accessibilityLabel="移除待发送图片" onPress={clearImage} hitSlop={10}><Ionicons name="close-circle" size={22} color={colors.muted} /></Pressable>
              </View>
            ) : null}
            <View style={styles.inputRow}>
              <Pressable style={styles.imageButton} accessibilityLabel="从相册选择图片" onPress={chooseImage} disabled={picking}>
                {picking ? <ActivityIndicator size="small" color={colors.muted} /> : <Ionicons name="image-outline" size={22} color={colors.muted} />}
              </Pressable>
              <TextInput
                ref={input}
                style={[styles.textInput, { height: inputHeight }]} value={text} multiline disableFullscreenUI
                onChangeText={(value) => {
                  updateDraft({ text: value });
                  setActionError('');
                  if (!value) {
                    setContentHeight(0);
                  }
                }}
                onContentSizeChange={({ nativeEvent }) => {
                  setContentHeight(Math.min(150, nativeEvent.contentSize.height));
                }}
                placeholder={busy ? '可先输入下一条问题' : '输入问题'} placeholderTextColor={colors.muted}
                accessibilityLabel="聊天消息" maxLength={32000}
                onFocus={() => setInputFocused(true)} onBlur={() => setInputFocused(false)}
                selectionColor={colors.primary}
              />
              <Pressable
                style={[styles.sendButton, !busy && (!text.trim() && !image || picking) && styles.disabled]}
                accessibilityLabel={busy ? '停止生成' : '发送消息'} onPress={busy ? props.onStop : send}
                disabled={!busy && ((!text.trim() && !image) || picking)}
              >
                <Ionicons name={busy ? 'stop' : 'arrow-up'} size={21} color={colors.onPrimary} />
              </Pressable>
            </View>
          </View>
          <View style={styles.composerFooter}>
            {hasMessages || mode ? (
              <Pressable accessibilityRole="button" accessibilityLabel={selectedMode ? `提问场景，当前为${selectedMode.label}` : '选择提问场景'}
                style={[styles.searchToggle, mode && styles.searchActive]} onPress={openModePicker}>
                <Ionicons name="options-outline" size={17} color={colors.primary} />
                <Text style={styles.searchText}>{selectedMode?.label ?? '提问场景'}</Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button" accessibilityLabel={`选择联网模式，当前${searchLabel}`} accessibilityState={{ disabled: busy }}
              style={[styles.searchToggle, searchEnabled && searchAvailable && styles.searchActive]} disabled={busy}
              onPress={toggleSearch}
            >
              <Ionicons name="globe-outline" size={17} color={searchAvailable ? colors.primary : colors.muted} />
              <Text numberOfLines={1} style={[styles.searchText, !searchAvailable && styles.footer]}>
                {temporary ? '本次 · ' : ''}{searchEnabled && !searchAvailable ? '联网暂不可用' : searchLabel}
              </Text>
              <Ionicons name="chevron-down" size={12} color={colors.muted} />
            </Pressable>
            <Text style={styles.searchHelp} accessibilityLiveRegion="polite">
              {quote?.role === 'assistant' && delegate && replySearch !== 'off'
                ? '委托搜索会附上脱敏的引用摘录。'
                : searchEnabled && replySearch === 'off'
                ? '本次将直接回答。'
                : replySearch !== 'off' && exaRemaining === 0 ? '本月 Exa 用量已达本机上限。'
                  : replySearch !== 'off' && exaNearLimit ? `Exa 本机额度剩余 ${exaRemaining} 次。`
                    : 'AI 可能会出错，请核实重要信息。'}
            </Text>
          </View>
        </View>
      </KeyboardAvoidingView>

      {verifyReply ? (
        <VerifySheet reply={verifyReply} saved={props.searchSource} choices={searchChoices}
          onVerify={(id, focus, selected) => {
            const sent = props.onVerify(id, focus, selected);
            if (sent) jumpToLatest(false);
            return sent;
          }}
          onClose={() => setVerifyReply(undefined)}
          onSettings={() => { setVerifyReply(undefined); props.onSettings(); }}
        />
      ) : null}
      {searchOpen ? (
        <SearchPicker selected={temporary} defaults={{ preference: defaultPreference, source: props.searchSource }}
          choices={searchChoices}
          onApply={(override) => {
            updateDraft({ search: override ? { override, owner: { provider: props.provider, keyId: props.keyId, model } } : undefined });
            setSearchOpen(false);
          }}
          onClose={() => setSearchOpen(false)}
          onSave={props.onSearchPreferenceChange}
          onSettings={() => { setSearchOpen(false); props.onSettings(); }}
        />
      ) : null}
      {action ? (
        <ReaskSheet {...action} model={model} searchChannel={messages[1]?.id === action.question.id ? props.retryChannel : props.searchChannel}
          canReuse={props.canReuseSearchEvidence && messages[1]?.id === action.question.id}
          onReask={props.onReask}
          onModels={() => { setAction(undefined); props.onModels(action.question.id); }}
          onClose={() => setAction(undefined)}
        />
      ) : null}

      <Modal visible={modePickerOpen} animationType="slide" onRequestClose={() => setModePickerOpen(false)}>
        <SafeAreaView style={styles.page}>
          <ScrollView contentContainerStyle={styles.modeSheet}>
            <View style={styles.modeSheetHeader}>
              <Text accessibilityRole="header" style={styles.emptyTitle}>选择提问场景</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="关闭场景选择" style={styles.iconButton} onPress={() => setModePickerOpen(false)}>
                <Ionicons name="close" size={24} color={colors.text} />
              </Pressable>
            </View>
            {QUESTION_MODE_GROUPS.map(({ label, modes }) => (
              <View key={label} style={styles.modeGroup}>
                <Text accessibilityRole="header" style={styles.modeTitle}>{label}</Text>
                <QuestionModeOptions modes={modes} selected={mode} onSelect={selectMode} />
              </View>
            ))}
            {mode ? (
              <Pressable accessibilityRole="button" style={styles.configure} onPress={() => selectMode(undefined)}>
                <Text style={styles.configureText}>使用普通问答</Text>
              </Pressable>
            ) : null}
          </ScrollView>
        </SafeAreaView>
      </Modal>

      <Modal visible={Boolean(preview)} transparent animationType="fade" onRequestClose={() => setPreview(undefined)}>
        <SafeAreaView style={styles.preview}>
          <Pressable style={styles.previewClose} accessibilityLabel="关闭图片预览" onPress={() => setPreview(undefined)}>
            <Ionicons name="close" size={28} color={colors.onPrimary} />
          </Pressable>
          {preview ? <Image source={{ uri: preview }} style={styles.previewImage} resizeMode="contain" /> : null}
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  page: { flex: 1, backgroundColor: colors.background },
  headerBar: { borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, paddingVertical: 12, maxWidth: 980, width: '100%', alignSelf: 'center' },
  iconButton: { width: 44, height: 44, borderRadius: 14, backgroundColor: colors.background, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { flex: 1, alignItems: 'center', paddingHorizontal: 16, gap: 5 },
  brand: { fontFamily: fonts.bold, fontSize: 18, color: colors.text },
  modelButton: { flexDirection: 'row', gap: 5, alignItems: 'center', maxWidth: '100%', minHeight: 22 },
  modelDetails: { flexShrink: 1, alignItems: 'center' },
  model: { flexShrink: 1, fontFamily: fonts.regular, fontSize: 12, color: colors.muted },
  errorBanner: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.dangerSoft, padding: 12 },
  errorText: { flex: 1, fontFamily: fonts.regular, color: colors.danger, fontSize: 13 },
  messages: { flexGrow: 1, paddingHorizontal: 16, paddingTop: 24, paddingBottom: 12, maxWidth: 800, width: '100%', alignSelf: 'center' },
  invertedMessages: { paddingTop: 12, paddingBottom: 24 },
  latestButton: {
    position: 'absolute', right: 16, bottom: 8, width: 44, height: 44, borderRadius: 22,
    alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface,
    borderWidth: 1, borderColor: colors.border,
  },
  empty: { flex: 1, justifyContent: 'center', gap: 16, paddingBottom: 16 },
  emptyTitle: { fontFamily: fonts.semibold, fontSize: 23, color: colors.text },
  modeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  modeGroup: { gap: 8 },
  modeCard: { flexBasis: '46%', flexGrow: 1, padding: 12, gap: 5, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 14 },
  modeCardSelected: { backgroundColor: colors.primarySoft, borderColor: colors.primary },
  modeTitle: { fontFamily: fonts.semibold, fontSize: 15, color: colors.text },
  modeDetail: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted },
  modeSheet: { gap: 16, padding: 20, maxWidth: 680, width: '100%', alignSelf: 'center' },
  modeSheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  allModes: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: 4, gap: 6 },
  configure: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 9, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 12 },
  configureText: { fontFamily: fonts.medium, color: colors.primary, fontSize: 14 },
  messageRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginBottom: 26 },
  userRow: { justifyContent: 'flex-end' },
  avatar: { width: 30, height: 30, borderRadius: 11, backgroundColor: colors.primarySoft, justifyContent: 'center', alignItems: 'center', marginTop: 8 },
  bubble: { maxWidth: '86%', paddingHorizontal: 17, paddingVertical: 14, borderRadius: 20, gap: 12 },
  userBubble: { backgroundColor: colors.userBubble, borderTopRightRadius: 6 },
  assistantBubble: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderTopLeftRadius: 6, flexShrink: 1 },
  messageText: { fontFamily: fonts.regular, fontSize: 16, lineHeight: 28, color: colors.text },
  messageModel: { fontFamily: fonts.medium, fontSize: 11, lineHeight: 17, color: colors.muted },
  quote: { flexDirection: 'row', alignItems: 'center', gap: 8, borderLeftWidth: 3, borderLeftColor: colors.primary, padding: 8, minWidth: 130, backgroundColor: colors.inset, borderRadius: 6 },
  versionRow: { flexDirection: 'row', alignItems: 'center' },
  versionButton: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
  searchActivity: { flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', minHeight: 36 },
  contextNotice: { fontFamily: fonts.regular, fontSize: 11, lineHeight: 18, color: colors.muted, backgroundColor: colors.background, borderRadius: 8, padding: 8 },
  contextPreview: { fontFamily: fonts.regular, fontSize: 11, lineHeight: 18, color: colors.muted, paddingHorizontal: 8, paddingBottom: 8 },
  messageImage: { maxWidth: '100%', borderRadius: 12, backgroundColor: colors.inset },
  waiting: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  waitingText: { fontFamily: fonts.regular, color: colors.muted, fontSize: 13 },
  messageError: { fontFamily: fonts.regular, color: colors.danger, fontSize: 13, lineHeight: 21 },
  copyReply: { minHeight: 44, minWidth: 44, alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 5 },
  retry: { flexDirection: 'row', gap: 5, alignItems: 'center', alignSelf: 'flex-start', paddingVertical: 3 },
  retryActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  retryText: { fontFamily: fonts.medium, color: colors.primary, fontSize: 13 },
  composerArea: { paddingHorizontal: 16, paddingTop: 12, maxWidth: 800, width: '100%', alignSelf: 'center', backgroundColor: colors.background },
  promptExample: { fontFamily: fonts.regular, fontSize: 13, lineHeight: 20, color: colors.muted, marginHorizontal: 8, marginBottom: 8 },
  composer: { padding: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 22, backgroundColor: colors.surface, boxShadow: '0 4px 20px rgba(41, 56, 48, 0.04)' },
  composerFocused: { borderColor: colors.primary },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 4 },
  textInput: { flex: 1, minWidth: 0, fontFamily: fonts.regular, fontSize: 16, color: colors.text, paddingHorizontal: 6, paddingVertical: INPUT_VERTICAL_PADDING / 2, textAlignVertical: 'top', lineHeight: INPUT_LINE_HEIGHT, outlineWidth: 0 },
  imageButton: { width: 44, height: 46, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  sendButton: { width: 44, height: 44, marginBottom: 1, borderRadius: 15, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  disabled: { backgroundColor: colors.disabled },
  attachment: { flexDirection: 'row', alignItems: 'center', gap: 11, backgroundColor: colors.background, borderRadius: 14, padding: 10, marginBottom: 8 },
  attachmentImage: { width: 48, height: 48, borderRadius: 7 },
  attachmentInfo: { flex: 1 },
  attachmentTitle: { fontFamily: fonts.medium, color: colors.text, fontSize: 12 },
  attachmentHint: { fontFamily: fonts.regular, color: colors.muted, fontSize: 11, marginTop: 5 },
  composerFooter: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4 },
  footer: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted },
  searchToggle: { minHeight: 44, maxWidth: '100%', paddingHorizontal: 8, flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 12 },
  searchActive: { backgroundColor: colors.primarySoft },
  searchText: { flexShrink: 1, fontFamily: fonts.medium, fontSize: 12, color: colors.primary },
  searchHelp: { flexGrow: 1, flexBasis: 120, fontFamily: fonts.regular, fontSize: 11, color: colors.muted, paddingHorizontal: 4, paddingVertical: 4 },
  preview: { flex: 1, backgroundColor: colors.overlay },
  previewClose: { alignSelf: 'flex-end', padding: 20 },
  previewImage: { flex: 1, width: '100%', marginBottom: 24 },
});
