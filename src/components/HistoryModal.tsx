import Ionicons from '@expo/vector-icons/Ionicons';
import { Alert, FlatList, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { colors, fonts } from '../theme';
import type { ChatHistory } from '../types';

type Props = {
  visible: boolean;
  busy: boolean;
  history: ChatHistory;
  onSelect: (id: string | null) => void;
  onDelete: (id: string) => Promise<void>;
  onClose: () => void;
};

export function HistoryModal({ visible, busy, history, onSelect, onDelete, onClose }: Props) {
  function select(id: string | null) {
    onSelect(id);
    onClose();
  }

  function confirmDelete(id: string) {
    Alert.alert('删除对话', '这段对话和其中的本地图片将被删除。', [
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
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.page}>
        <View style={styles.header}>
          <Text style={styles.title}>历史对话</Text>
          <Pressable style={styles.iconButton} accessibilityLabel="关闭历史对话" onPress={onClose} hitSlop={6}>
            <Ionicons name="close" size={24} color={colors.text} />
          </Pressable>
        </View>
        <Pressable style={styles.newChat} onPress={() => select(null)} disabled={busy}>
          <Ionicons name="add" size={22} color={colors.primary} />
          <Text style={styles.newChatText}>新建对话</Text>
        </Pressable>
        {busy ? <Text style={styles.hint}>回复结束或停止生成后，可以切换和删除对话。</Text> : null}
        <FlatList
          data={[...history.conversations].sort((left, right) => right.updatedAt - left.updatedAt)}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.list}
          ListEmptyComponent={<Text style={styles.empty}>开始聊天后，对话会保存在这里。</Text>}
          renderItem={({ item }) => (
            <View style={[styles.row, history.activeId === item.id && styles.active]}>
              <Pressable style={styles.conversation} disabled={busy} onPress={() => select(item.id)}>
                <Ionicons name="chatbubble-outline" size={21} color={colors.primary} />
                <View style={styles.info}>
                  <Text style={styles.name} numberOfLines={1}>{item.title}</Text>
                  <Text style={styles.date}>{new Date(item.updatedAt).toLocaleDateString()} · {item.messageCount} 条消息</Text>
                </View>
              </Pressable>
              <Pressable style={styles.iconButton} accessibilityLabel={`删除对话 ${item.title}`} onPress={() => confirmDelete(item.id)} disabled={busy} hitSlop={6}>
                <Ionicons name="trash-outline" size={19} color={colors.muted} />
              </Pressable>
            </View>
          )}
        />
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 12, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  iconButton: { width: 44, height: 44, borderRadius: 14, backgroundColor: colors.background, justifyContent: 'center', alignItems: 'center' },
  title: { fontFamily: fonts.semibold, fontSize: 20, color: colors.text },
  newChat: { flexDirection: 'row', gap: 10, alignItems: 'center', backgroundColor: colors.primarySoft, margin: 20, padding: 18, borderRadius: 16, borderWidth: 1, borderColor: colors.border },
  newChatText: { fontFamily: fonts.semibold, fontSize: 15, color: colors.primary },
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
