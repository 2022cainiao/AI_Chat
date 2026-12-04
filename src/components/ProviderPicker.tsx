import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { PROVIDERS, PROVIDER_NAMES } from '../lib/providers';
import type { ProviderConfigView } from '../lib/providers';
import { colors, fonts } from '../theme';
import type { ModelSelection } from '../types';
import { ProviderIcon } from './ProviderIcon';

type Props = {
  visible: boolean;
  providers: ProviderConfigView;
  activeModel: ModelSelection;
  busy: boolean;
  onActivate: (selection: ModelSelection) => Promise<void>;
  onSettings: () => void;
  onClose: () => void;
};

export function ProviderPicker({ visible, providers, activeModel, busy, onActivate, onSettings, onClose }: Props) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (visible) {
      setError('');
    }
  }, [visible]);

  const models = PROVIDERS.flatMap((provider) => {
    const defaultModel = { provider, model: providers.profiles[provider].model };
    return provider === activeModel.provider && activeModel.model && activeModel.model !== defaultModel.model
      ? [activeModel, defaultModel] : [defaultModel];
  });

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
      <View style={styles.overlay}>
        <Pressable accessibilityLabel="关闭模型切换" style={StyleSheet.absoluteFill} onPress={onClose} disabled={saving} />
        <SafeAreaView edges={['bottom']} style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title}>切换模型</Text>
            <Pressable style={styles.close} accessibilityLabel="关闭模型选择" onPress={onClose} disabled={saving}>
              <Ionicons name="close" size={22} color={colors.text} />
            </Pressable>
          </View>
          <Text style={styles.hint}>{busy ? '正在生成回复，请先停止生成再切换。' : '当前对话会记住所选模型。下一条消息会带上当前对话的历史。'}</Text>
          {models.map(({ provider, model }) => {
            const configured = providers.hasKey[provider] && Boolean(model);
            const selected = activeModel.provider === provider && activeModel.model === model;
            return (
              <Pressable
                key={`${provider}:${model}`} accessibilityLabel={`使用 ${PROVIDER_NAMES[provider]} ${model}`}
                accessibilityRole="radio" aria-checked={selected}
                disabled={busy || saving || !configured}
                style={[styles.row, selected && styles.selected, !configured && styles.unconfigured]}
                onPress={() => activate({ provider, model })}
              >
                <ProviderIcon provider={provider} size={30} />
                <View style={styles.info}>
                  <Text style={styles.name}>{PROVIDER_NAMES[provider]}</Text>
                  <Text style={styles.model} numberOfLines={2}>{model || '请先填写并保存配置'}</Text>
                </View>
                {selected ? <Ionicons name="checkmark-circle" size={23} color={colors.primary} /> : null}
              </Pressable>
            );
          })}
          {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
          {saving ? <ActivityIndicator style={styles.loader} color={colors.primary} /> : null}
          <Pressable style={styles.settings} accessibilityLabel="管理服务商和模型" onPress={onSettings} disabled={saving}>
            <Ionicons name="options-outline" size={18} color={colors.primary} />
            <Text style={styles.settingsText}>管理服务商和模型</Text>
          </Pressable>
        </SafeAreaView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: '#1B26225C', justifyContent: 'flex-end' },
  sheet: { paddingHorizontal: 22, paddingTop: 16, backgroundColor: colors.background, borderTopLeftRadius: 26, borderTopRightRadius: 26 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontFamily: fonts.semibold, color: colors.text, fontSize: 20 },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  hint: { fontFamily: fonts.regular, color: colors.muted, fontSize: 13, lineHeight: 21, marginTop: 6, marginBottom: 18 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 17, borderWidth: 1, borderColor: colors.border, borderRadius: 17, marginBottom: 12, backgroundColor: colors.surface },
  selected: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
  unconfigured: { opacity: 0.65 },
  info: { flex: 1 },
  name: { fontFamily: fonts.medium, fontSize: 16, color: colors.text },
  model: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 19, color: colors.muted, marginTop: 5 },
  error: { fontFamily: fonts.regular, color: colors.danger, fontSize: 13, lineHeight: 21, marginVertical: 8 },
  loader: { marginVertical: 8 },
  settings: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 52, marginBottom: 14 },
  settingsText: { fontFamily: fonts.medium, fontSize: 14, color: colors.primary },
});
