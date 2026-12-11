import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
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

  const models = PROVIDERS.flatMap<ModelSelection & { label: string; baseUrl: string }>((provider) => {
    const model = providers.profiles[provider].model;
    const { keys } = providers.credentials[provider];
    const choices = keys.flatMap(({ id: keyId, label, baseUrl }) => {
      const choice = { provider, model, keyId, label, baseUrl };
      return provider === activeModel.provider && activeModel.model && activeModel.model !== model
        ? [{ ...choice, model: activeModel.model }, choice] : [choice];
    });
    return choices.length ? choices : [{ provider, model, keyId: undefined, label: '', baseUrl: '' }];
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
            <Text style={styles.title}>切换模型和 Key</Text>
            <Pressable style={styles.close} accessibilityLabel="关闭模型选择" onPress={onClose} disabled={saving}>
              <Ionicons name="close" size={22} color={colors.text} />
            </Pressable>
          </View>
          {busy ? <Text style={styles.hint}>正在生成回复，请先停止生成再切换。</Text> : null}
          <ScrollView style={styles.choices}>
          {models.map(({ provider, model, keyId, label, baseUrl }) => {
            const configured = Boolean(keyId && model);
            const selected = configured && activeModel.provider === provider && activeModel.model === model && activeModel.keyId === keyId;
            return (
              <Pressable
                key={JSON.stringify([provider, model, keyId])} accessibilityLabel={`使用 ${PROVIDER_NAMES[provider]} ${label} ${model}`}
                accessibilityRole="radio" aria-checked={selected}
                disabled={busy || saving || !configured}
                style={[styles.row, selected && styles.selected, !configured && styles.unconfigured]}
                onPress={() => activate({ provider, model, keyId })}
              >
                <ProviderIcon provider={provider} size={30} />
                <View style={styles.info}>
                  <Text style={styles.name} numberOfLines={2}>{label || PROVIDER_NAMES[provider]}</Text>
                  <Text style={styles.model} numberOfLines={2}>{configured ? `${PROVIDER_NAMES[provider]} · ${model}` : '请先填写并保存配置'}</Text>
                  {baseUrl ? <Text style={styles.model} numberOfLines={1}>{baseUrl}</Text> : null}
                </View>
                {selected ? <Ionicons name="checkmark-circle" size={23} color={colors.primary} /> : null}
              </Pressable>
            );
          })}
          </ScrollView>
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
  sheet: { maxHeight: '85%', paddingHorizontal: 22, paddingTop: 16, backgroundColor: colors.background, borderTopLeftRadius: 26, borderTopRightRadius: 26 },
  choices: { flexGrow: 0, flexShrink: 1, marginTop: 8 },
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
