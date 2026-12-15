import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { modelChoices, PROVIDER_NAMES } from '../lib/providers';
import type { ProviderConfigView } from '../lib/providers';
import { fonts, themedStyles } from '../theme';
import type { ModelSelection } from '../types';
import { ProviderIcon } from './ProviderIcon';

type Props = {
  visible: boolean;
  providers: ProviderConfigView;
  activeModel: ModelSelection;
  busy: boolean;
  reanswer?: boolean;
  onGetChatModels: (signal: AbortSignal) => Promise<string[]>;
  onFavorite: (selection: ModelSelection, favorite: boolean) => Promise<void>;
  onActivate: (selection: ModelSelection) => Promise<void>;
  onSettings: () => void;
  onClose: () => void;
};

export function ProviderPicker({ visible, providers, activeModel, busy, reanswer, onGetChatModels, onFavorite, onActivate, onSettings, onClose }: Props) {
  const { colors, styles, inputProps } = useStyles();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [available, setAvailable] = useState<string[]>();
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    if (visible) {
      setError('');
      setQuery('');
      setAvailable(undefined);
      setLoading(false);
    }
    return () => request.current?.abort();
  }, [visible]);

  async function loadModels() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError('');
    try {
      const ids = await onGetChatModels(controller.signal);
      if (!controller.signal.aborted) setAvailable(ids);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '无法获取模型列表。');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  const models = modelChoices(providers, activeModel);
  const activeKey = providers.credentials[activeModel.provider].keys.find((entry) => entry.id === activeModel.keyId);
  const disabled = busy || saving || loading;
  const browsing = available && activeKey;

  function backToSaved() {
    Keyboard.dismiss();
    setAvailable(undefined);
  }

  const manageModels = (
    <Pressable style={styles.settings} accessibilityRole="button" accessibilityLabel="管理服务商和模型" onPress={onSettings} disabled={saving}>
      <Ionicons name="settings-outline" size={18} color={colors.primary} />
      <Text style={styles.settingsText}>管理服务商和模型</Text>
    </Pressable>
  );

  async function favorite(selection: ModelSelection, value: boolean) {
    setSaving(true);
    setError('');
    try {
      await onFavorite(selection, value);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存收藏失败，请重试。');
    } finally {
      setSaving(false);
    }
  }

  function star(selection: ModelSelection, selected: boolean) {
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={`${selected ? '取消收藏' : '收藏'} ${selection.model}`}
        accessibilityState={{ selected }} disabled={disabled} style={styles.close} onPress={() => favorite(selection, !selected)}>
        <Ionicons name={selected ? 'star' : 'star-outline'} size={21} color={selected ? colors.primary : colors.muted} />
      </Pressable>
    );
  }

  async function activate(selection: ModelSelection) {
    setSaving(true);
    setError('');
    try {
      await onActivate(selection);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '切换失败，请重试。');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={() => { if (!saving) onClose(); }}>
      <KeyboardAvoidingView style={styles.overlay} behavior={Platform.OS === 'web' ? undefined : 'padding'}>
        <Pressable accessibilityLabel="关闭模型切换" style={StyleSheet.absoluteFill} onPress={onClose} disabled={saving} />
        <SafeAreaView edges={['bottom']} style={styles.sheet}>
          <View style={styles.header}>
            {browsing ? <>
              <Pressable style={styles.close} accessibilityRole="button" accessibilityLabel="返回已保存的模型和 Key" disabled={saving} onPress={backToSaved}>
                <Ionicons name="arrow-back" size={21} color={colors.primary} />
              </Pressable>
              <TextInput {...inputProps} accessibilityLabel="搜索模型" style={styles.input} value={query} onChangeText={setQuery}
                autoCapitalize="none" autoCorrect={false} placeholder="搜索模型 ID" placeholderTextColor={colors.muted} />
            </> : <Text style={styles.title}>{reanswer ? '换模型回答' : '切换模型和 Key'}</Text>}
            <Pressable style={styles.close} accessibilityLabel="关闭模型选择" onPress={onClose} disabled={saving}>
              <Ionicons name="close" size={22} color={colors.text} />
            </Pressable>
          </View>
          {busy ? <Text style={styles.hint}>正在生成回复，请先停止生成再切换。</Text> : null}
          {reanswer ? <Text style={styles.hint}>{browsing ? '点选后发送上下文，在新分支回答。' : '点选后将把原问题和此前的上下文发给所选模型，在新分支中回答。核查问题会重新联网。'}</Text> : null}
          {activeKey && !browsing ? (
            <Pressable style={styles.settings} disabled={disabled} onPress={loadModels}>
              {loading ? <ActivityIndicator color={colors.primary} /> : <Ionicons name="list" size={18} color={colors.primary} />}
              <Text style={styles.settingsText}>获取当前 Key 的其他模型</Text>
            </Pressable>
          ) : null}
          {available && activeKey ? (
            <FlatList style={styles.choices} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" keyExtractor={(id) => id}
              data={available.filter((id) => id.toLowerCase().includes(query.trim().toLowerCase()))}
              ListEmptyComponent={<Text style={styles.hint}>没有匹配的模型。</Text>}
              ListFooterComponent={manageModels}
              renderItem={({ item }) => (
                <View style={[styles.row, item === activeModel.model && styles.selected]}>
                  <Pressable accessibilityRole="button" style={styles.choice} onPress={() => activate({ ...activeModel, model: item })} disabled={disabled}>
                    <Text style={[styles.name, styles.info]}>{item}</Text>
                  </Pressable>
                  {star({ ...activeModel, model: item }, Boolean(activeKey.favorites?.includes(item)))}
                </View>
              )}
            />
          ) : <ScrollView style={styles.choices}>
          {models.map(({ provider, model, keyId, label, favorite }) => {
            const configured = Boolean(keyId && model);
            const selected = configured && activeModel.provider === provider && activeModel.model === model && activeModel.keyId === keyId;
            return (
              <View key={JSON.stringify([provider, model, keyId])} style={[styles.row, selected && styles.selected, !configured && styles.unconfigured]}>
              <Pressable accessibilityLabel={`使用 ${PROVIDER_NAMES[provider]} ${label} ${model}`}
                accessibilityRole="radio" aria-checked={selected}
                disabled={disabled || !configured}
                style={styles.choice}
                onPress={() => activate({ provider, model, keyId })}
              >
                <ProviderIcon provider={provider} size={30} />
                <View style={styles.info}>
                  <Text style={styles.name} numberOfLines={2}>{label || PROVIDER_NAMES[provider]}</Text>
                  <Text style={styles.model} numberOfLines={2}>{configured ? `${PROVIDER_NAMES[provider]} · ${model}` : '请先填写并保存配置'}</Text>
                </View>
                {selected ? <Ionicons name="checkmark-circle" size={23} color={colors.primary} /> : null}
              </Pressable>
              {configured ? star({ provider, model, keyId }, favorite) : null}
              </View>
            );
          })}
          </ScrollView>}
          {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
          {saving ? <ActivityIndicator style={styles.loader} color={colors.primary} /> : null}
          {!browsing ? manageModels : null}
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const useStyles = themedStyles((colors) => StyleSheet.create({
  overlay: { flex: 1, backgroundColor: colors.scrim, justifyContent: 'flex-end' },
  sheet: { width: '100%', maxWidth: 640, alignSelf: 'center', maxHeight: '90%', paddingHorizontal: 16, paddingTop: 10, backgroundColor: colors.background, borderTopLeftRadius: 26, borderTopRightRadius: 26 },
  choices: { flexGrow: 0, flexShrink: 1, marginTop: 8 },
  input: { flex: 1, minWidth: 0, minHeight: 44, paddingHorizontal: 12, backgroundColor: colors.surface, borderRadius: 12, fontSize: 16, color: colors.text },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { flexShrink: 1, fontFamily: fonts.semibold, color: colors.text, fontSize: 20 },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  hint: { fontFamily: fonts.regular, color: colors.muted, fontSize: 13, lineHeight: 21, marginTop: 6, marginBottom: 18 },
  row: { flexDirection: 'row', alignItems: 'center', paddingRight: 6, borderWidth: 1, borderColor: colors.border, borderRadius: 17, marginBottom: 12, backgroundColor: colors.surface },
  choice: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, minHeight: 54 },
  selected: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
  unconfigured: { opacity: 0.65 },
  info: { flex: 1 },
  name: { fontFamily: fonts.medium, fontSize: 16, color: colors.text },
  model: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 19, color: colors.muted, marginTop: 5 },
  error: { fontFamily: fonts.regular, color: colors.danger, fontSize: 13, lineHeight: 21, marginVertical: 8 },
  loader: { marginVertical: 8 },
  settings: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 48, marginBottom: 4 },
  settingsText: { flexShrink: 1, fontFamily: fonts.medium, fontSize: 14, color: colors.primary },
}));
