import Ionicons from '@expo/vector-icons/Ionicons';
import { ActivityIndicator, Alert, FlatList, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { BackupImportResult } from '../lib/backup-format';
import { MAX_CONVERSATION_TITLE_LENGTH } from '../lib/history-rename';
import { normalizeHistoryQuery } from '../lib/history-search';
import { colors, fonts } from '../theme';
import type { ChatHistory, ConversationSummary } from '../types';

type Props = {
  visible: boolean;
  busy: boolean;
  history: ChatHistory;
  onSelect: (id: string | null) => void;
  onDelete: (id: string) => Promise<void>;
  onSearchMessages: (query: string, signal: AbortSignal) => Promise<{ ids: Set<string>; unreadable: number }>;
  onRename: (id: string, title: string) => Promise<void>;
  onExport: () => Promise<void>;
  onImport: () => Promise<BackupImportResult | null>;
  onClose: () => void;
};

export function HistoryModal({ visible, busy, history, onSelect, onDelete, onSearchMessages, onRename, onExport, onImport, onClose }: Props) {
  const [backupTask, setBackupTask] = useState<'export' | 'import' | null>(null);
  const [query, setQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [messageResults, setMessageResults] = useState<{ ids: Set<string>; unreadable: number } | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const searchRequest = useRef<AbortController | null>(null);
  const [editing, setEditing] = useState<ConversationSummary | null>(null);
  const [title, setTitle] = useState('');
  const [renameError, setRenameError] = useState('');
  const [savingTitle, setSavingTitle] = useState(false);
  const titleSaveInProgress = useRef(false);
  const pending = busy || backupTask !== null || savingTitle;
  const needle = normalizeHistoryQuery(query);
  const rows = useMemo(() => history.conversations
    .filter((item) => !needle || normalizeHistoryQuery(item.title).includes(needle) || messageResults?.ids.has(item.id))
    .sort((left, right) => right.updatedAt - left.updatedAt), [history.conversations, needle, messageResults]);

  useEffect(() => () => searchRequest.current?.abort(), []);

  function changeQuery(value: string) {
    searchRequest.current?.abort();
    searchRequest.current = null;
    setSearching(false);
    setSearchError('');
    setMessageResults(null);
    setQuery(value);
  }

  async function searchMessages() {
    if (!needle || searchRequest.current || pending) return;
    Keyboard.dismiss();
    const controller = new AbortController();
    searchRequest.current = controller;
    setMessageResults(null);
    setSearchError('');
    setSearching(true);
    try {
      const result = await onSearchMessages(query, controller.signal);
      if (!controller.signal.aborted) setMessageResults(result);
    } catch {
      if (!controller.signal.aborted) setSearchError('正文搜索失败，请重试。');
    } finally {
      if (searchRequest.current === controller) {
        searchRequest.current = null;
        setSearching(false);
      }
    }
  }

  function editTitle(item: ConversationSummary) {
    setTitle(item.title);
    setRenameError('');
    setEditing(item);
  }

  async function saveTitle() {
    if (!editing || pending || titleSaveInProgress.current || !title.trim() || title.trim().length > MAX_CONVERSATION_TITLE_LENGTH) return;
    titleSaveInProgress.current = true;
    setSavingTitle(true);
    setRenameError('');
    try {
      await onRename(editing.id, title);
      Keyboard.dismiss();
      setEditing(null);
    } catch (error) {
      setRenameError(error instanceof Error ? error.message : '标题保存失败，请重试。');
    } finally {
      titleSaveInProgress.current = false;
      setSavingTitle(false);
    }
  }

  function close() {
    if (backupTask !== null || titleSaveInProgress.current) return;
    Keyboard.dismiss();
    if (editing) {
      setEditing(null);
      return;
    }
    changeQuery('');
    setSearchFocused(false);
    onClose();
  }

  function select(id: string | null) {
    onSelect(id);
    close();
  }

  async function exportBackup() {
    setBackupTask('export');
    try {
      await onExport();
    } catch (error) {
      Alert.alert('备份失败', error instanceof Error ? error.message : '请检查手机存储空间后重试。');
    } finally {
      setBackupTask(null);
    }
  }

  async function importBackup() {
    changeQuery(query);
    setBackupTask('import');
    try {
      const result = await onImport();
      if (result === null) return;
      const { restored, skipped } = result;
      if (restored > 0) {
        Alert.alert('恢复完成', `已恢复 ${restored} 段对话${skipped ? `，跳过 ${skipped} 段已恢复的对话` : ''}。`);
      } else if (skipped > 0) {
        Alert.alert('这份备份已恢复', `已跳过本机仍有的 ${skipped} 段对话。`);
      } else {
        Alert.alert('没有可恢复的对话', '所选备份没有聊天记录。');
      }
    } catch (error) {
      Alert.alert('恢复失败', error instanceof Error ? error.message : '请确认备份文件有效后重试。');
    } finally {
      setBackupTask(null);
    }
  }

  function confirmDelete(id: string) {
    Alert.alert('删除对话', '这段对话及其未被其他会话使用的本地图片将被删除。', [
      { text: '取消', style: 'cancel' },
      {
        text: '删除', style: 'destructive',
        onPress: () => {
          onDelete(id).catch(() => Alert.alert('删除失败', '请检查手机存储空间后重试。'));
        },
      },
    ]);
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={close}>
      <SafeAreaView style={styles.page}>
        <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={styles.header}>
            <Text style={styles.title}>{editing ? '重命名对话' : '历史对话'}</Text>
            <Pressable style={styles.iconButton} accessibilityLabel={editing ? '取消重命名' : '关闭历史对话'} onPress={close} disabled={backupTask !== null || savingTitle} hitSlop={6}>
              <Ionicons name="close" size={24} color={colors.text} />
            </Pressable>
          </View>
          {editing ? (
            <View style={styles.renameForm}>
              <Text style={styles.name}>对话标题</Text>
              <TextInput
                autoFocus selectTextOnFocus value={title} onChangeText={setTitle} editable={!savingTitle}
                maxLength={Math.max(MAX_CONVERSATION_TITLE_LENGTH, editing.title.length)}
                accessibilityLabel="对话标题" placeholder={`输入标题，最多 ${MAX_CONVERSATION_TITLE_LENGTH} 字符`}
                placeholderTextColor={colors.muted} style={styles.renameInput} returnKeyType="done" onSubmitEditing={saveTitle}
              />
              {renameError ? <Text accessibilityRole="alert" style={styles.searchFeedback}>{renameError}</Text> : null}
              <View style={styles.backupActions}>
                <Pressable accessibilityRole="button" style={styles.backupAction} onPress={close} disabled={savingTitle}>
                  <Text style={styles.backupActionText}>取消</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button" style={[styles.backupAction, styles.active]} onPress={saveTitle}
                  disabled={pending || !title.trim() || title.trim().length > MAX_CONVERSATION_TITLE_LENGTH}
                >
                  {savingTitle ? <ActivityIndicator size="small" color={colors.primary} /> : <Text style={styles.backupActionText}>保存标题</Text>}
                </Pressable>
              </View>
            </View>
          ) : <>
            <View style={styles.searchSection}>
              <View style={styles.searchRow}>
                <Ionicons name="search" size={20} color={colors.muted} />
                <TextInput
                  value={query} onChangeText={changeQuery} accessibilityLabel="搜索历史对话标题" placeholder="搜索标题"
                  placeholderTextColor={colors.muted} style={styles.searchInput} returnKeyType="search" onSubmitEditing={searchMessages}
                  onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)} autoCorrect={false} maxLength={200}
                />
                {query ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="清空搜索" onPress={() => changeQuery('')} style={styles.iconButton}>
                    <Ionicons name="close-circle" size={20} color={colors.muted} />
                  </Pressable>
                ) : null}
              </View>
              {needle ? (
                <View style={styles.searchActions}>
                  <Pressable accessibilityRole="button" style={styles.searchAction} onPress={searchMessages} disabled={searching || pending}>
                    {searching ? <ActivityIndicator size="small" color={colors.primary} /> : null}
                    <Text style={styles.backupActionText}>{searching ? '正在搜索正文' : '搜索消息正文'}</Text>
                  </Pressable>
                  <Text accessibilityLiveRegion="polite" style={styles.searchFeedback}>
                    {searchError || (messageResults?.unreadable ? `${messageResults.unreadable} 段对话未能读取` : '')}
                  </Text>
                </View>
              ) : null}
            </View>
            {!searchFocused && (!needle || backupTask !== null) ? <>
              <Pressable style={styles.newChat} onPress={() => select(null)} disabled={pending}>
                <Ionicons name="add" size={22} color={colors.primary} />
                <Text style={styles.newChatText}>新建对话</Text>
              </Pressable>
              <View style={styles.backupSection}>
                <View style={styles.backupActions}>
                  <Pressable style={styles.backupAction} onPress={exportBackup} disabled={pending || Platform.OS === 'web'}>
                    {backupTask === 'export' ? <ActivityIndicator size="small" color={colors.primary} /> : <Ionicons name="archive-outline" size={19} color={colors.primary} />}
                    <Text style={styles.backupActionText}>导出备份</Text>
                  </Pressable>
                  <Pressable style={styles.backupAction} onPress={importBackup} disabled={pending || Platform.OS === 'web'}>
                    {backupTask === 'import' ? <ActivityIndicator size="small" color={colors.primary} /> : <Ionicons name="download-outline" size={19} color={colors.primary} />}
                    <Text style={styles.backupActionText}>恢复备份</Text>
                  </Pressable>
                </View>
                <Text style={styles.backupHint}>
                  {Platform.OS === 'web'
                    ? '备份和恢复请在手机端使用。'
                    : 'ZIP 未加密，含聊天、图片和会话记忆。请保存到可信位置。备份上限 100 MB，恢复会跳过同一文件中已恢复的对话。'}
                </Text>
              </View>
            </> : null}
            {busy ? <Text style={styles.hint}>回复结束或停止生成后，可以切换和删除对话。</Text> : null}
            <FlatList
              data={rows}
              keyboardShouldPersistTaps="handled"
              keyExtractor={(item) => item.id}
              contentContainerStyle={styles.list}
              ListEmptyComponent={searching ? undefined : <Text style={styles.empty} accessibilityLiveRegion="polite">
                {needle ? (messageResults ? '没有匹配的对话。' : '没有匹配的标题。') : '开始聊天后，对话会保存在这里。'}
              </Text>}
              renderItem={({ item }) => (
                <View style={[styles.row, history.activeId === item.id && styles.active]}>
                  <Pressable style={styles.conversation} disabled={pending} onPress={() => select(item.id)}>
                    <Ionicons name="chatbubble-outline" size={21} color={colors.primary} />
                    <View style={styles.info}>
                      <Text style={styles.name} numberOfLines={1}>{item.title}</Text>
                      <Text style={styles.date}>{new Date(item.updatedAt).toLocaleDateString()} · {item.messageCount} 条消息</Text>
                    </View>
                  </Pressable>
                  <Pressable style={styles.iconButton} accessibilityRole="button" accessibilityLabel={`重命名对话 ${item.title}`} onPress={() => editTitle(item)} disabled={pending}>
                    <Ionicons name="pencil-outline" size={19} color={colors.muted} />
                  </Pressable>
                  <Pressable style={styles.iconButton} accessibilityLabel={`删除对话 ${item.title}`} onPress={() => confirmDelete(item.id)} disabled={pending} hitSlop={6}>
                    <Ionicons name="trash-outline" size={19} color={colors.muted} />
                  </Pressable>
                </View>
              )}
            />
          </>}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  flex: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 12, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  iconButton: { width: 44, height: 44, borderRadius: 14, backgroundColor: colors.background, justifyContent: 'center', alignItems: 'center' },
  title: { fontFamily: fonts.semibold, fontSize: 20, color: colors.text },
  searchSection: { marginHorizontal: 20, marginTop: 12 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, borderRadius: 13 },
  searchInput: { flex: 1, minHeight: 44, fontFamily: fonts.regular, fontSize: 15, color: colors.text },
  searchActions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 12 },
  searchAction: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4 },
  searchFeedback: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted },
  renameForm: { padding: 20, gap: 12 },
  renameInput: { minHeight: 48, paddingHorizontal: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, borderRadius: 13, color: colors.text, fontFamily: fonts.regular, fontSize: 16 },
  newChat: { flexDirection: 'row', gap: 10, alignItems: 'center', backgroundColor: colors.primarySoft, marginHorizontal: 20, marginTop: 12, marginBottom: 20, padding: 14, borderRadius: 16, borderWidth: 1, borderColor: colors.border },
  newChatText: { fontFamily: fonts.semibold, fontSize: 15, color: colors.primary },
  backupSection: { marginHorizontal: 20, marginTop: -8, marginBottom: 12 },
  backupActions: { flexDirection: 'row', gap: 10 },
  backupAction: { flex: 1, minHeight: 46, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 13 },
  backupActionText: { fontFamily: fonts.medium, fontSize: 13, color: colors.primary },
  backupHint: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted, marginTop: 8, marginHorizontal: 2 },
  hint: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, paddingHorizontal: 22, paddingBottom: 12 },
  list: { paddingHorizontal: 20, paddingBottom: 24 },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, borderRadius: 16, marginBottom: 10, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  active: { backgroundColor: colors.primarySoft, borderColor: colors.primary },
  conversation: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 18, paddingRight: 12 },
  info: { flex: 1 },
  name: { fontFamily: fonts.medium, fontSize: 15, color: colors.text },
  date: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 6 },
  empty: { fontFamily: fonts.regular, textAlign: 'center', color: colors.muted, marginTop: 60 },
});
