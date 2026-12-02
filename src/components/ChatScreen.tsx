import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, FlatList, Image, KeyboardAvoidingView, Modal,
  Platform, Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { pickImage, removeImage } from '../services/images';
import { colors, fonts } from '../theme';
import { PROVIDER_NAMES } from '../lib/providers';
import type { ChatMessage, Conversation, ImageAttachment, ProviderId, ProviderSettings } from '../types';
import { ProviderIcon } from './ProviderIcon';
import { MessageMarkdown } from './MessageMarkdown';
import { contextNotice, prepareContext } from '../lib/context';

type Props = {
  conversation?: Conversation;
  configured: boolean;
  model: string;
  provider: ProviderId;
  settings: ProviderSettings;
  busy: boolean;
  error: string;
  onSettings: () => void;
  onModels: () => void;
  onHistory: () => void;
  onDismissError: () => void;
  onSend: (text: string, image?: ImageAttachment) => boolean;
  onStop: () => void;
  onRetry: () => void;
};

export function ChatScreen(props: Props) {
  const { conversation, configured, model, busy, error, settings } = props;
  const [text, setText] = useState('');
  const [image, setImage] = useState<ImageAttachment>();
  const [picking, setPicking] = useState(false);
  const [preview, setPreview] = useState<string>();
  const [inputFocused, setInputFocused] = useState(false);
  const [inputHeight, setInputHeight] = useState(46);
  const [contextPreview, setContextPreview] = useState('');
  const { width } = useWindowDimensions();
  const imageWidth = Math.min(300, width - 116);
  const list = useRef<FlatList<ChatMessage>>(null);
  const followOutput = useRef(true);
  const draftImage = useRef(image);
  draftImage.current = image;

  useEffect(() => {
    if (busy || (!text.trim() && !image)) {
      setContextPreview('');
      return;
    }
    const timer = setTimeout(() => {
      try {
        const nextMessage: ChatMessage = {
          id: 'draft', role: 'user', content: text.trim(), image, status: 'complete',
        };
        setContextPreview(contextNotice(
          prepareContext([...(conversation?.messages ?? []), nextMessage], settings, conversation?.memory).summary,
          '下次',
        ));
      } catch (cause) {
        setContextPreview(cause instanceof Error ? cause.message : '');
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [busy, conversation?.messages, conversation?.memory, image, settings, text]);

  useEffect(() => () => {
    if (draftImage.current) {
      void removeImage(draftImage.current).catch(() => undefined);
    }
  }, []);

  async function chooseImage() {
    setPicking(true);
    try {
      const selected = await pickImage();
      if (selected) {
        if (image) {
          await removeImage(image);
        }
        setImage(selected);
      }
    } catch (cause) {
      Alert.alert('图片读取失败', cause instanceof Error ? cause.message : '请检查相册权限后重试。');
    } finally {
      setPicking(false);
    }
  }

  function clearImage() {
    if (image) {
      void removeImage(image).catch(() => undefined);
    }
    setImage(undefined);
  }

  function send() {
    if (!configured) {
      props.onSettings();
      return;
    }
    try {
      if (props.onSend(text, image)) {
        draftImage.current = undefined;
        setText('');
        setInputHeight(46);
        setImage(undefined);
        followOutput.current = true;
      }
    } catch (cause) {
      Alert.alert('无法发送消息', cause instanceof Error ? cause.message : '请先完成 API 配置。');
    }
  }

  function retry() {
    try {
      props.onRetry();
    } catch (cause) {
      Alert.alert('检查 API 配置', cause instanceof Error ? cause.message : '请先完成 API 配置。');
    }
  }

  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.headerBar}>
        <View style={styles.header}>
          <Pressable style={styles.iconButton} accessibilityLabel="打开历史对话" onPress={props.onHistory} disabled={picking}>
            <Ionicons name="menu-outline" size={25} color={colors.text} />
          </Pressable>
          <View style={styles.headerTitle}>
            <Text style={styles.brand}>AI Chat</Text>
            <Pressable style={styles.modelButton} onPress={props.onModels} accessibilityLabel="切换当前模型">
              <ProviderIcon provider={props.provider} size={14} />
              <Text style={styles.model} numberOfLines={1}>{configured ? model : '配置模型'}</Text>
              <Ionicons name="chevron-down" size={12} color={colors.muted} />
            </Pressable>
          </View>
          <Pressable style={styles.iconButton} accessibilityLabel="打开 API 配置" onPress={props.onSettings}>
            <Ionicons name="options-outline" size={23} color={colors.text} />
          </Pressable>
        </View>
      </View>

      {error ? (
        <Pressable style={styles.errorBanner} onPress={props.onDismissError}>
          <Text style={styles.errorText}>{error}</Text>
          <Ionicons name="close" size={18} color={colors.danger} />
        </Pressable>
      ) : null}

      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <FlatList
          ref={list} data={conversation?.messages ?? []} keyExtractor={(item) => item.id}
          style={styles.flex} contentContainerStyle={styles.messages}
          keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
          onScroll={({ nativeEvent }) => {
            followOutput.current = nativeEvent.contentSize.height - nativeEvent.layoutMeasurement.height - nativeEvent.contentOffset.y < 120;
          }}
          scrollEventThrottle={100}
          onContentSizeChange={() => {
            if (followOutput.current) {
              list.current?.scrollToEnd({ animated: false });
            }
          }}
          ListEmptyComponent={
            <View style={styles.empty}>
              <View style={styles.emptyIcon}><Ionicons name="chatbubbles-outline" size={34} color={colors.primary} /></View>
              <Text style={styles.emptyTitle}>有什么想聊的？</Text>
              <Text style={styles.emptyDescription}>聊一个问题，或发张图片一起看看。</Text>
              {!configured ? (
                <Pressable style={styles.configure} onPress={props.onSettings}>
                  <Ionicons name="key-outline" size={17} color={colors.primary} />
                  <Text style={styles.configureText}>配置我的 API</Text>
                  <Ionicons name="arrow-forward" size={17} color={colors.primary} />
                </Pressable>
              ) : null}
            </View>
          }
          renderItem={({ item, index }) => (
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
                    ? <MessageMarkdown content={item.content} />
                    : <Text selectable style={styles.messageText}>{item.content}</Text>
                ) : null}
                {item.status === 'streaming' && !item.content ? (
                  <View style={styles.waiting}><ActivityIndicator size="small" color={colors.primary} /><Text style={styles.waitingText}>正在思考…</Text></View>
                ) : null}
                {item.error ? <Text selectable style={styles.messageError}>{item.error}</Text> : null}
                {!busy && index === (conversation?.messages.length ?? 0) - 1 && ['error', 'cancelled'].includes(item.status) ? (
                  <Pressable style={styles.retry} onPress={retry}>
                    <Ionicons name="refresh" size={15} color={colors.primary} /><Text style={styles.retryText}>重试</Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          )}
        />

        <View style={styles.composerArea}>
          {contextPreview ? <Text accessibilityRole="alert" style={styles.contextPreview}>{contextPreview}</Text> : null}
          <View style={[styles.composer, inputFocused && styles.composerFocused]}>
            {image ? (
              <View style={styles.attachment}>
                <Pressable onPress={() => setPreview(image.uri)}><Image source={{ uri: image.uri }} style={styles.attachmentImage} /></Pressable>
                <View style={styles.attachmentInfo}><Text style={styles.attachmentTitle}>已选择图片</Text><Text style={styles.attachmentHint}>可以补充问题后发送</Text></View>
                <Pressable accessibilityLabel="移除待发送图片" onPress={clearImage} hitSlop={10}><Ionicons name="close-circle" size={22} color={colors.muted} /></Pressable>
              </View>
            ) : null}
            <View style={styles.inputRow}>
              <Pressable style={styles.imageButton} accessibilityLabel="从相册选择图片" onPress={chooseImage} disabled={busy || picking}>
                {picking ? <ActivityIndicator size="small" color={colors.muted} /> : <Ionicons name="image-outline" size={22} color={busy ? colors.border : colors.muted} />}
              </Pressable>
              <TextInput
                style={[styles.textInput, { height: inputHeight }]} value={text} multiline
                onChangeText={(value) => {
                  setText(value);
                  if (!value) {
                    setInputHeight(46);
                  }
                }}
                onContentSizeChange={({ nativeEvent }) => {
                  setInputHeight(Math.min(150, Math.max(46, nativeEvent.contentSize.height)));
                }}
                placeholder="输入问题，或添加图片…" placeholderTextColor={colors.muted}
                editable={!busy} accessibilityLabel="聊天消息" maxLength={32000}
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
          <Text style={styles.footer}>AI 可能会出错，请核实重要信息。</Text>
        </View>
      </KeyboardAvoidingView>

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
  model: { flexShrink: 1, fontFamily: fonts.regular, fontSize: 12, color: colors.muted },
  errorBanner: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.dangerSoft, padding: 12 },
  errorText: { flex: 1, fontFamily: fonts.regular, color: colors.danger, fontSize: 13 },
  messages: { flexGrow: 1, paddingHorizontal: 16, paddingTop: 24, paddingBottom: 12, maxWidth: 800, width: '100%', alignSelf: 'center' },
  empty: { flex: 1, minHeight: 260, alignItems: 'center', justifyContent: 'center', paddingBottom: 45 },
  emptyIcon: { width: 76, height: 76, borderRadius: 26, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center', marginBottom: 26 },
  emptyTitle: { fontFamily: fonts.semibold, fontSize: 27, color: colors.text },
  emptyDescription: { fontFamily: fonts.regular, color: colors.muted, fontSize: 15, marginTop: 12, lineHeight: 25 },
  configure: { flexDirection: 'row', alignItems: 'center', gap: 9, marginTop: 26, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 12 },
  configureText: { fontFamily: fonts.medium, color: colors.primary, fontSize: 14 },
  messageRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginBottom: 26 },
  userRow: { justifyContent: 'flex-end' },
  avatar: { width: 30, height: 30, borderRadius: 11, backgroundColor: colors.primarySoft, justifyContent: 'center', alignItems: 'center', marginTop: 8 },
  bubble: { maxWidth: '86%', paddingHorizontal: 17, paddingVertical: 14, borderRadius: 20, gap: 12 },
  userBubble: { backgroundColor: colors.userBubble, borderTopRightRadius: 6 },
  assistantBubble: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderTopLeftRadius: 6, flexShrink: 1 },
  messageText: { fontFamily: fonts.regular, fontSize: 16, lineHeight: 28, color: colors.text },
  messageModel: { fontFamily: fonts.medium, fontSize: 11, lineHeight: 17, color: colors.muted },
  contextNotice: { fontFamily: fonts.regular, fontSize: 11, lineHeight: 18, color: colors.muted, backgroundColor: colors.background, borderRadius: 8, padding: 8 },
  contextPreview: { fontFamily: fonts.regular, fontSize: 11, lineHeight: 18, color: colors.muted, paddingHorizontal: 8, paddingBottom: 8 },
  messageImage: { maxWidth: '100%', borderRadius: 12, backgroundColor: colors.inset },
  waiting: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  waitingText: { fontFamily: fonts.regular, color: colors.muted, fontSize: 13 },
  messageError: { fontFamily: fonts.regular, color: colors.danger, fontSize: 13, lineHeight: 21 },
  retry: { flexDirection: 'row', gap: 5, alignItems: 'center', alignSelf: 'flex-start', paddingVertical: 3 },
  retryText: { fontFamily: fonts.medium, color: colors.primary, fontSize: 13 },
  composerArea: { paddingHorizontal: 16, paddingTop: 12, maxWidth: 800, width: '100%', alignSelf: 'center', backgroundColor: colors.background },
  composer: { padding: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 22, backgroundColor: colors.surface, boxShadow: '0 4px 20px rgba(41, 56, 48, 0.04)' },
  composerFocused: { borderColor: colors.primary },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 4 },
  textInput: { flex: 1, minWidth: 0, fontFamily: fonts.regular, fontSize: 16, color: colors.text, paddingHorizontal: 6, paddingVertical: 10, minHeight: 46, maxHeight: 160, textAlignVertical: 'top', lineHeight: 26, outlineWidth: 0 },
  imageButton: { width: 44, height: 46, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  sendButton: { width: 44, height: 44, marginBottom: 1, borderRadius: 15, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  disabled: { backgroundColor: colors.disabled },
  attachment: { flexDirection: 'row', alignItems: 'center', gap: 11, backgroundColor: colors.background, borderRadius: 14, padding: 10, marginBottom: 8 },
  attachmentImage: { width: 48, height: 48, borderRadius: 7 },
  attachmentInfo: { flex: 1 },
  attachmentTitle: { fontFamily: fonts.medium, color: colors.text, fontSize: 12 },
  attachmentHint: { fontFamily: fonts.regular, color: colors.muted, fontSize: 11, marginTop: 5 },
  footer: { fontFamily: fonts.regular, fontSize: 11, textAlign: 'center', color: colors.muted, paddingVertical: 12 },
  preview: { flex: 1, backgroundColor: colors.overlay },
  previewClose: { alignSelf: 'flex-end', padding: 20 },
  previewImage: { flex: 1, width: '100%', marginBottom: 24 },
});
