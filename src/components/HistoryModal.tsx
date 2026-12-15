import Ionicons from '@expo/vector-icons/Ionicons';
import { ActivityIndicator, Alert, FlatList, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { BackupImportResult } from '../lib/backup-format';
import { MAX_CONVERSATION_TITLE_LENGTH } from '../lib/history-rename';
import { normalizeHistoryQuery } from '../lib/history-search';
import type { HistorySearchResult } from '../lib/history-search';
import type { ChatDraftStore } from '../lib/chat-drafts';
import { fonts, themedStyles } from '../theme';
import type { ChatHistory, ConversationSummary } from '../types';

type Props = {
  visible: boolean;
  busy: boolean;
  history: ChatHistory;
  drafts: ChatDraftStore;
  onSelect: (id: string | null, messageIds?: string[]) => void;
  onDelete: (ids: readonly string[]) => Promise<{ cleanupPending: boolean }>;
  onSearchMessages: (query: string, signal: AbortSignal) => Promise<HistorySearchResult>;
  onRename: (id: string, title: string) => Promise<void>;
  onExport: (ids: readonly string[]) => Promise<void>;
  onImport: () => Promise<BackupImportResult | null>;
  onClose: () => void;
};

type Selection = { mode: 'export' | 'delete'; ids: ReadonlySet<string> };

export function HistoryModal({ visible, busy, history, drafts, onSelect, onDelete, onSearchMessages, onRename, onExport, onImport, onClose }: Props) {
  const { colors, styles, inputProps } = useStyles();
  const [backupTask, setBackupTask] = useState<'export' | 'import' | null>(null);
  const backupInProgress = useRef(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [deleteConfirmation, setDeleteConfirmation] = useState<readonly string[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [deleteNotice, setDeleteNotice] = useState('');
  const deletionInProgress = useRef(false);
  const [query, setQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [messageResults, setMessageResults] = useState<HistorySearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const searchRequest = useRef<AbortController | null>(null);
  const [editing, setEditing] = useState<ConversationSummary | null>(null);
  const [title, setTitle] = useState('');
  const [renameError, setRenameError] = useState('');
  const [savingTitle, setSavingTitle] = useState(false);
  const titleSaveInProgress = useRef(false);
  const pending = busy || backupTask !== null || savingTitle || deleting;
  const needle = normalizeHistoryQuery(query);
  const rows = useMemo(() => history.conversations
    .filter((item) => !needle || normalizeHistoryQuery(item.title).includes(needle) || messageResults?.ids.has(item.id))
    .sort((left, right) => right.updatedAt - left.updatedAt), [history.conversations, needle, messageResults]);
  const hiddenDeleteSelection = selection?.mode === 'delete' && needle
    ? selection.ids.size - rows.filter(({ id }) => selection.ids.has(id)).length
    : 0;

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
    setSearchFocused(false);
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
    if (backupInProgress.current || titleSaveInProgress.current || deletionInProgress.current) return;
    Keyboard.dismiss();
    if (editing) {
      setEditing(null);
      return;
    }
    if (deleteConfirmation) {
      setDeleteConfirmation(null);
      return;
    }
    if (selection) {
      setSelection(null);
      changeQuery('');
      setSearchFocused(false);
      return;
    }
    changeQuery('');
    setSearchFocused(false);
    setDeleteNotice('');
    onClose();
  }

  function select(id: string | null) {
    onSelect(id, id ? messageResults?.matches.get(id)?.messageIds : undefined);
    close();
  }

  async function exportBackup() {
    if (pending || backupInProgress.current || selection?.mode !== 'export' || !selection.ids.size) return;
    backupInProgress.current = true;
    Keyboard.dismiss();
    changeQuery(query);
    setBackupTask('export');
    try {
      await onExport([...selection.ids]);
      setSelection(null);
      changeQuery('');
    } catch (error) {
      Alert.alert('备份失败', error instanceof Error ? error.message : '请检查手机存储空间后重试。');
    } finally {
      backupInProgress.current = false;
      setBackupTask(null);
    }
  }

  function toggleSelection(id: string) {
    setSelection((current) => {
      if (current === null) return null;
      const ids = new Set(current.ids);
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      return { ...current, ids };
    });
  }

  async function importBackup() {
    if (pending || backupInProgress.current) return;
    backupInProgress.current = true;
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
      backupInProgress.current = false;
      setBackupTask(null);
    }
  }

  function confirmDelete(ids: readonly string[]) {
    Keyboard.dismiss();
    searchRequest.current?.abort();
    setSearchFocused(false);
    setDeleteNotice('');
    setDeleteError('');
    setDeleteConfirmation(ids);
  }

  async function deleteSelected() {
    if (!deleteConfirmation?.length || pending || deletionInProgress.current) return;
    deletionInProgress.current = true;
    setDeleting(true);
    setDeleteError('');
    try {
      const { cleanupPending } = await onDelete(deleteConfirmation);
      setDeleteNotice(cleanupPending ? '对话已从历史移除，部分本地文件仍待清理。' : `已删除 ${deleteConfirmation.length} 段对话。`);
      setDeleteConfirmation(null);
      setSelection(null);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : '删除失败，请检查手机存储后重试。');
    } finally {
      deletionInProgress.current = false;
      setDeleting(false);
    }
  }

  const pageTitle = editing ? '重命名对话'
    : deleteConfirmation ? '确认删除'
      : selection?.mode === 'delete' ? '选择要删除的对话'
        : selection?.mode === 'export' ? '选择要导出的对话' : '历史对话';
  const showBackups = !searchFocused && (!needle || backupTask !== null);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={close}>
      <SafeAreaView style={styles.page}>
        <KeyboardAvoidingView style={styles.panel} behavior={Platform.OS === 'web' ? undefined : 'padding'}>
          <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.title}>{pageTitle}</Text>
            <Pressable style={styles.iconButton} accessibilityRole="button" accessibilityLabel={editing || deleteConfirmation || selection ? '取消' : '关闭历史对话'} onPress={close} disabled={backupTask !== null || savingTitle || deleting} hitSlop={6}>
              <Ionicons name="close" size={24} color={colors.text} />
            </Pressable>
          </View>
          {editing ? (
            <View style={styles.actionForm}>
              <Text style={styles.name}>对话标题</Text>
              <TextInput {...inputProps}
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
          ) : deleteConfirmation ? (
            <View style={styles.actionForm} accessibilityViewIsModal>
              <Text style={styles.name} accessibilityLiveRegion="polite">
                将永久删除 {deleteConfirmation.length} 段对话及其草稿、附件和记忆。其他对话或草稿使用的图片会保留。
              </Text>
              {deleteError ? <Text accessibilityRole="alert" style={styles.dangerText}>{deleteError}</Text> : null}
              <View style={styles.backupActions}>
                <Pressable accessibilityRole="button" style={styles.backupAction} onPress={close} disabled={deleting}>
                  <Text style={styles.backupActionText}>取消</Text>
                </Pressable>
                <Pressable accessibilityRole="button" style={[styles.selectionButton, styles.deleteButton, styles.flex, pending && styles.disabled]} onPress={deleteSelected} disabled={pending}>
                  {deleting ? <ActivityIndicator size="small" color={colors.onDanger} /> : null}
                  <Text style={[styles.selectionButtonText, styles.onDanger]}>{deleting ? '正在删除…' : '确认删除'}</Text>
                </Pressable>
              </View>
            </View>
          ) : <>
            {!selection && !searchFocused && !needle ? (
              <Pressable
                accessibilityRole="button" accessibilityState={{ disabled: pending }} disabled={pending}
                style={({ pressed }) => [styles.newChat, pressed && styles.pressed, pending && styles.disabled]} onPress={() => select(null)}
              >
                <Ionicons name="add" size={24} color={colors.onPrimary} />
                <Text style={styles.newChatText}>{drafts.has(null) ? '继续新对话草稿' : '新建对话'}</Text>
              </Pressable>
            ) : null}
            <View style={styles.searchSection}>
              <View style={styles.searchRow}>
                <Ionicons name="search" size={20} color={colors.muted} />
                <TextInput {...inputProps}
                  value={query} onChangeText={changeQuery} accessibilityLabel="搜索历史对话标题" placeholder="搜索标题"
                  placeholderTextColor={colors.muted} style={styles.searchInput} returnKeyType="search" onSubmitEditing={searchMessages}
                  onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)} autoCorrect={false} maxLength={200}
                />
                {query ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="清空搜索" onPress={() => changeQuery('')} style={styles.iconButton}>
                    <Ionicons name="close-circle" size={20} color={colors.muted} />
                  </Pressable>
                ) : null}
                {searchFocused ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="结束输入" style={styles.iconButton} onPress={() => {
                    Keyboard.dismiss();
                    setSearchFocused(false);
                  }}>
                    <Ionicons name="checkmark" size={22} color={colors.primary} />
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
            {!selection && !searchFocused ? (
              <View style={styles.backupSection}>
                <View style={styles.historyActions}>
                  {showBackups ? <>
                    <Pressable style={[styles.backupAction, styles.historyAction]} accessibilityRole="button" onPress={() => setSelection({ mode: 'export', ids: new Set() })} disabled={pending || Platform.OS === 'web' || history.conversations.length === 0}>
                      <Ionicons name="archive-outline" size={18} color={colors.primary} />
                      <Text style={[styles.backupActionText, styles.historyActionText]}>导出备份</Text>
                    </Pressable>
                    <Pressable style={[styles.backupAction, styles.historyAction]} accessibilityRole="button" onPress={importBackup} disabled={pending || Platform.OS === 'web'}>
                      {backupTask === 'import' ? <ActivityIndicator size="small" color={colors.primary} /> : <Ionicons name="download-outline" size={18} color={colors.primary} />}
                      <Text style={[styles.backupActionText, styles.historyActionText]}>恢复备份</Text>
                    </Pressable>
                  </> : null}
                  <Pressable
                    accessibilityRole="button" style={[styles.backupAction, styles.historyAction, styles.batchDelete, !showBackups && styles.loneHistoryAction,
                      (pending || history.conversations.length === 0) && styles.disabled]}
                    disabled={pending || history.conversations.length === 0} onPress={() => {
                      Keyboard.dismiss();
                      setSearchFocused(false);
                      setSelection({ mode: 'delete', ids: new Set() });
                    }}
                  >
                    <Ionicons name="trash-outline" size={18} color={colors.danger} />
                    <Text style={[styles.backupActionText, styles.historyActionText, styles.dangerText]}>批量删除</Text>
                  </Pressable>
                </View>
                {showBackups ? <Text style={styles.backupHint}>
                  {Platform.OS === 'web'
                    ? '备份和恢复请在手机端使用。'
                    : '备份上限 100 MB，恢复会跳过同一文件中已恢复的对话。'}
                </Text> : null}
              </View>
            ) : null}
            {selection ? (
              <View style={styles.selectionToolbar}>
                <Pressable accessibilityRole="button" style={styles.searchAction} disabled={pending || searching || rows.length === 0} onPress={() => {
                  setSelection((current) => current && { ...current, ids: new Set([...current.ids, ...rows.map(({ id }) => id)]) });
                }}>
                  <Text style={styles.backupActionText}>{needle ? '全选搜索结果' : '全选所有对话'}</Text>
                </Pressable>
                {selection.ids.size > 0 ? (
                  <Pressable accessibilityRole="button" style={styles.searchAction} disabled={pending} onPress={() => setSelection({ ...selection, ids: new Set() })}>
                    <Text style={styles.backupActionText}>清空选择</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
            {busy ? <Text style={styles.hint}>{selection?.mode === 'export' ? '回复结束或停止生成后可以导出。' : '回复结束或停止生成后，可以切换和删除对话。'}</Text> : null}
            {!selection && deleteNotice ? <Text accessibilityLiveRegion="polite" style={styles.hint}>{deleteNotice}</Text> : null}
            <FlatList
              data={rows}
              extraData={selection}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              keyExtractor={(item) => item.id}
              contentContainerStyle={styles.list}
              ListEmptyComponent={searching ? undefined : <Text style={styles.empty} accessibilityLiveRegion="polite">
                {needle ? (messageResults ? '没有匹配的对话。' : '没有匹配的标题。') : '开始聊天后，对话会保存在这里。'}
              </Text>}
              renderItem={({ item }) => {
                const checked = selection?.ids.has(item.id) ?? false;
                const match = messageResults?.matches.get(item.id);
                return (
                <View style={[styles.row, (selection ? checked : history.activeId === item.id) && styles.active]}>
                  <Pressable
                    style={styles.conversation} disabled={pending} onPress={() => selection ? toggleSelection(item.id) : select(item.id)}
                    accessibilityRole={selection ? 'checkbox' : 'button'} accessibilityLabel={selection ? item.title : undefined}
                    accessibilityState={selection ? { checked, disabled: pending } : undefined}
                  >
                    <Ionicons name={selection ? (checked ? 'checkbox-outline' : 'square-outline') : 'chatbubble-outline'} size={21} color={colors.primary} />
                    <View style={styles.info}>
                      <Text style={styles.name} numberOfLines={1}>{drafts.has(item.id) ? '［草稿］' : ''}{item.title}</Text>
                      {match ? <Text style={styles.date} numberOfLines={2}>{match.messageIds.length} 条匹配 · {match.snippet}</Text> : null}
                      <Text style={styles.date}>{new Date(item.updatedAt).toLocaleDateString()} · {item.messageCount} 条消息</Text>
                    </View>
                  </Pressable>
                  {!selection ? <>
                    <Pressable style={styles.iconButton} accessibilityRole="button" accessibilityLabel={`重命名对话 ${item.title}`} onPress={() => editTitle(item)} disabled={pending}>
                      <Ionicons name="pencil-outline" size={19} color={colors.muted} />
                    </Pressable>
                    <Pressable style={styles.iconButton} accessibilityRole="button" accessibilityLabel={`删除对话 ${item.title}`} onPress={() => confirmDelete([item.id])} disabled={pending} hitSlop={6}>
                      <Ionicons name="trash-outline" size={19} color={colors.muted} />
                    </Pressable>
                  </> : null}
                </View>
                );
              }}
            />
            {selection ? (
              <View style={styles.selectionFooter}>
                {selection.mode === 'export' ? <Text style={styles.backupHint}>ZIP 未加密，包含所选对话的文字、文件内容、图片和会话记忆。</Text> : null}
                {hiddenDeleteSelection > 0 ? <Text style={styles.backupHint} accessibilityLiveRegion="polite">已选中 {hiddenDeleteSelection} 段不在当前搜索结果中的对话。</Text> : null}
                <Pressable accessibilityRole="button" style={[styles.selectionButton, selection.mode === 'delete' && styles.deleteButton, (pending || selection.ids.size === 0) && styles.disabled]}
                  onPress={selection.mode === 'delete' ? () => confirmDelete([...selection.ids]) : exportBackup} disabled={pending || selection.ids.size === 0}>
                  {backupTask === 'export' ? <ActivityIndicator size="small" color={colors.onPrimary} /> : null}
                  <Text accessibilityLiveRegion="polite" style={[styles.selectionButtonText, selection.mode === 'delete' && styles.onDanger]}>
                    {backupTask === 'export' ? '正在导出…' : `${selection.mode === 'delete' ? '删除所选' : '导出所选'}（${selection.ids.size}）`}
                  </Text>
                </Pressable>
              </View>
            ) : null}
          </>}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const useStyles = themedStyles((colors) => StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  panel: { flex: 1, width: '100%', maxWidth: 760, alignSelf: 'center' },
  flex: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border, backgroundColor: colors.surface },
  iconButton: { width: 44, height: 44, borderRadius: 14, backgroundColor: colors.background, justifyContent: 'center', alignItems: 'center' },
  title: { flex: 1, fontFamily: fonts.semibold, fontSize: 20, color: colors.text },
  searchSection: { marginHorizontal: 20, marginTop: 12 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, borderRadius: 13 },
  searchInput: { flex: 1, minWidth: 0, minHeight: 44, fontFamily: fonts.regular, fontSize: 16, color: colors.text },
  searchActions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 12 },
  searchAction: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4 },
  searchFeedback: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted },
  actionForm: { padding: 20, gap: 12 },
  renameInput: { minHeight: 48, paddingHorizontal: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, borderRadius: 13, color: colors.text, fontFamily: fonts.regular, fontSize: 16 },
  historyActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
  historyAction: { flexBasis: 88, flexGrow: 1, paddingHorizontal: 6, paddingVertical: 6, gap: 4 },
  loneHistoryAction: { flexGrow: 0, minWidth: 108 },
  historyActionText: { flexShrink: 1 },
  newChat: { flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', minHeight: 52, marginHorizontal: 20, marginTop: 12, padding: 10, borderRadius: 14, backgroundColor: colors.primary },
  newChatText: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: 16, color: colors.onPrimary },
  batchDelete: { backgroundColor: colors.dangerSoft },
  backupSection: { marginHorizontal: 20, marginVertical: 12 },
  backupActions: { flexDirection: 'row', gap: 10 },
  backupAction: { flex: 1, minHeight: 46, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 13 },
  backupActionText: { fontFamily: fonts.medium, fontSize: 13, color: colors.primary },
  backupHint: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted, marginTop: 8, marginHorizontal: 2 },
  selectionToolbar: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, paddingHorizontal: 20, marginVertical: 4 },
  selectionFooter: { paddingHorizontal: 20, paddingBottom: 12, gap: 8 },
  selectionButton: { minHeight: 48, borderRadius: 13, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primary },
  selectionButtonText: { fontFamily: fonts.semibold, fontSize: 15, color: colors.onPrimary },
  deleteButton: { backgroundColor: colors.danger },
  onDanger: { color: colors.onDanger },
  dangerText: { color: colors.danger },
  pressed: { opacity: 0.85 },
  disabled: { opacity: 0.5 },
  hint: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, paddingHorizontal: 22, paddingBottom: 12 },
  list: { paddingHorizontal: 20, paddingTop: 6, paddingBottom: 24 },
  row: { flexDirection: 'row', alignItems: 'center', paddingLeft: 14, paddingRight: 6, borderRadius: 14, marginBottom: 8, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  active: { backgroundColor: colors.primarySoft, borderColor: colors.primary },
  conversation: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 13, paddingRight: 6 },
  info: { flex: 1 },
  name: { fontFamily: fonts.medium, fontSize: 15, color: colors.text },
  date: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 6 },
  empty: { fontFamily: fonts.regular, textAlign: 'center', color: colors.muted, marginTop: 60 },
}));
