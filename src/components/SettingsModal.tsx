import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, FlatList, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable,
  ScrollView, StyleSheet, Switch, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { ModelInfo } from '../lib/openai-protocol';
import { EXA_MONTHLY_LIMIT } from '../lib/exa-usage';
import { MAX_EXA_SEARCHES } from '../lib/exa-research';
import { fonts, themedStyles, type useAppAppearance } from '../theme';
import { PROVIDERS, PROVIDER_NAMES, replacementConfig, sameSearchSource } from '../lib/providers';
import type { ProviderConfig, ProviderConfigView, SearchConfigChange } from '../lib/providers';
import { getRelayResponsesUrl } from '../lib/web-search';
import { delegateOptions } from '../lib/chat-route';
import type { ProviderId, SearchSource } from '../types';
import { AppUpdateSettings } from './AppUpdateSettings';
import { ApiUsagePanel } from './ApiUsagePanel';
import { ProviderIcon } from './ProviderIcon';

type Props = {
  visible: boolean;
  appearance: ReturnType<typeof useAppAppearance>;
  providers: ProviderConfigView;
  conversationProvider: ProviderId;
  busy: boolean;
  secureStorageReady: boolean | null;
  exaUsed: number | null;
  onSave: (config: ProviderConfig, search: SearchConfigChange) => Promise<void>;
  onStoreKey: (config: ProviderConfig, label: string, apiKey: string, replaceId?: string) => Promise<void>;
  onRenameKey: (provider: ProviderId, id: string, label: string) => Promise<void>;
  onActivateKey: (provider: ProviderId, id: string) => Promise<void>;
  onDeleteKey: (provider: ProviderId, id: string) => Promise<void>;
  onTestConnection: (config: ProviderConfig, replacement: string, signal: AbortSignal) => Promise<void>;
  onGetModels: (config: ProviderConfig, signal: AbortSignal) => Promise<ModelInfo[]>;
  onClose: () => void;
};

type KeyEntry = ProviderConfigView['credentials'][ProviderId]['keys'][number];
type KeyEdit = { action: 'add' } | { action: 'replace' | 'rename'; entry: KeyEntry };
type ExaDraft = { source?: SearchSource; limit?: string; replacement?: string; action?: 'replace' | 'delete' | null };

const appearanceOptions = [
  { value: 'system', label: '跟随系统', icon: 'contrast-outline' },
  { value: 'light', label: '浅色', icon: 'sunny-outline' },
  { value: 'dark', label: '深色', icon: 'moon-outline' },
] as const;

export function SettingsModal({ visible, appearance, providers, conversationProvider, busy, secureStorageReady, exaUsed, onSave, onStoreKey, onRenameKey, onActivateKey, onDeleteKey, onTestConnection, onGetModels, onClose }: Props) {
  const { colors, styles, inputProps } = useStyles();
  const [selectedProvider, setSelectedProvider] = useState(conversationProvider);
  const [drafts, setDrafts] = useState(providers.profiles);
  const draft = drafts[selectedProvider];
  const relayResponsesUrl = selectedProvider === 'openai' ? getRelayResponsesUrl(draft.baseUrl) : undefined;
  const [replacement, setReplacement] = useState('');
  const [newKey, setNewKey] = useState({ baseUrl: '', model: '' });
  const [editingKey, setEditingKey] = useState<KeyEdit | null>(null);
  const [keyLabel, setKeyLabel] = useState('');
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [keyFeedback, setKeyFeedback] = useState('');
  const [task, setTask] = useState<'save' | 'key' | 'test' | 'models' | null>(null);
  const writing = useRef(false);
  const wasVisible = useRef(false);
  const [feedback, setFeedback] = useState('');
  const [modelError, setModelError] = useState('');
  const [modelIds, setModelIds] = useState<string[]>([]);
  const [modelDetails, setModelDetails] = useState<Record<string, ModelInfo>>({});
  const [selectingModel, setSelectingModel] = useState(false);
  const [search, setSearch] = useState('');
  const activeRequest = useRef<AbortController | null>(null);
  const pending = task !== null || busy;
  const exa = providers.exa[selectedProvider];
  const credentials = providers.credentials[selectedProvider];
  const activeKey = credentials.keys.find(({ id }) => id === credentials.activeId);
  const exaDraftId = JSON.stringify([selectedProvider, credentials.activeId]);
  const [exaDrafts, setExaDrafts] = useState<Record<string, ExaDraft>>({});
  const exaDraft = exaDrafts[exaDraftId];
  const exaKeyAction = exaDraft?.action;
  const searchSource = exaDraft?.source ?? activeKey?.searchSource ?? (exa.enabled ? 'exa' : 'current');
  const exaEnabled = searchSource === 'exa';
  const searchSources: { source: SearchSource; label: string; available: boolean }[] = [
    { source: 'current', label: '当前聊天模型', available: true },
    { source: 'exa', label: 'Exa', available: true },
  ];
  if (activeKey) {
    searchSources.push(...delegateOptions(providers, selectedProvider, activeKey.id, searchSource));
  }
  if (!searchSources.some(({ source }) => sameSearchSource(source, searchSource))) {
    searchSources.push({ source: searchSource, label: '原搜索来源 · 暂不可用', available: false });
  }
  const exaLimit = exaDraft?.limit ?? String(exa.monthlyLimit);
  const exaReplacement = exaDraft?.replacement ?? '';
  const canSave = !pending && !confirmingDelete && !editingKey;
  const keyConfig = editingKey?.action === 'replace'
    ? replacementConfig(draft, editingKey.entry)
    : editingKey?.action === 'add' ? { ...draft, ...newKey, relayWebSearch: false } : draft;
  const filteredModels = modelIds.filter((id) => id.toLowerCase().includes(search.trim().toLowerCase()));

  function cancelRequest() {
    activeRequest.current?.abort();
    activeRequest.current = null;
    setTask(null);
  }

  function updateExa(change: ExaDraft) {
    setExaDrafts((previous) => ({ ...previous, [exaDraftId]: { ...previous[exaDraftId], ...change } }));
    setFeedback('');
  }

  useEffect(() => {
    if (visible && !wasVisible.current) {
      setDrafts(providers.profiles);
      setSelectedProvider(conversationProvider);
      setFeedback('');
      setEditingKey(null);
      setConfirmingDelete(null);
      setKeyLabel('');
      setKeyFeedback('');
      setModelError('');
      setReplacement('');
      setModelIds([]);
      setModelDetails({});
      setSelectingModel(false);
      setSearch('');
      setTask(null);
      setExaDrafts({});
    }
    wasVisible.current = visible;
  }, [visible, providers, conversationProvider]);

  useEffect(() => {
    return () => {
      activeRequest.current?.abort();
      activeRequest.current = null;
    };
  }, [visible]);

  function update(field: 'baseUrl' | 'model', value: string) {
    setDrafts((previous) => {
      const current = previous[selectedProvider];
      const relayWebSearch = current.relayWebSearch && (
        field === 'model' || getRelayResponsesUrl(value) === getRelayResponsesUrl(current.baseUrl)
      );
      return { ...previous, [selectedProvider]: { ...current, [field]: value, relayWebSearch } };
    });
    setFeedback('');
    if (field !== 'model') {
      setModelIds([]);
      setModelDetails({});
      setModelError('');
      setSearch('');
    }
  }

  function selectProvider(provider: ProviderId) {
    if (provider === selectedProvider) return;
    cancelRequest();
    setSelectedProvider(provider);
    setModelIds([]);
    setModelDetails({});
    setFeedback('');
    setSearch('');
    setReplacement('');
    setEditingKey(null);
    setConfirmingDelete(null);
    setKeyLabel('');
    setKeyFeedback('');
    setModelError('');
  }

  async function save() {
    if (!canSave || writing.current) return;
    writing.current = true;
    setTask('save');
    try {
      if (exaEnabled && exaKeyAction === 'replace' && !exaReplacement.trim()) throw new Error('请填写新 Exa Key，或取消更换。');
      await onSave(draft, {
        source: exaKeyAction === 'delete' && exaEnabled ? 'current' : searchSource,
        exa: exaEnabled ? {
          monthlyLimit: Number(exaLimit), replacement: exaReplacement, removeKey: exaKeyAction === 'delete',
        } : undefined,
      });
      setExaDrafts({});
      Keyboard.dismiss();
      onClose();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : '保存失败，请重试。');
    } finally {
      writing.current = false;
      setTask(null);
    }
  }

  function updateReplacement(value: string) {
    setReplacement(value);
    setKeyFeedback('');
    setFeedback('');
    setModelIds([]);
    setModelDetails({});
    setSearch('');
    setModelError('');
  }

  function editKey(edit: KeyEdit | null) {
    updateReplacement('');
    if (edit?.action === 'add') setNewKey({ model: draft.model, baseUrl: draft.baseUrl });
    setEditingKey(edit);
    setKeyLabel(edit && edit.action !== 'add' ? edit.entry.label : '');
    setConfirmingDelete(null);
  }

  async function changeKey(action: () => Promise<void>, success: string) {
    if (pending || writing.current) return;
    writing.current = true;
    setTask('key');
    setKeyFeedback('');
    try {
      await action();
      editKey(null);
      setKeyFeedback(success);
      Keyboard.dismiss();
    } catch (error) {
      setKeyFeedback(error instanceof Error ? error.message : '操作失败，请重试。');
    } finally {
      writing.current = false;
      setTask(null);
    }
  }

  function keyForm(edit: KeyEdit) {
    const renaming = edit.action === 'rename';
    const adding = edit.action === 'add';
    const missing = !(renaming ? keyLabel : replacement).trim();
    return (
      <View style={styles.keyEntry}>
        <Text style={styles.hint}>{adding ? '新 Key 使用当前填写的 API 地址和默认模型。' : renaming ? '为这条 Key 设置别名。' : `更换 ${edit.entry.label} · ${edit.entry.baseUrl} · ${keyConfig.model || '待配置模型'}`}</Text>
        <TextInput {...inputProps} style={styles.input} value={keyLabel} onChangeText={setKeyLabel} maxLength={32}
          placeholder="Key 别名，例如官方或备用" placeholderTextColor={colors.muted} accessibilityLabel="Key 别名" editable={!pending} />
        {!renaming ? (
          <TextInput {...inputProps} style={styles.input} value={replacement} onChangeText={updateReplacement}
            placeholder="输入 API Key" placeholderTextColor={colors.muted} secureTextEntry
            autoComplete="off" textContentType="none" importantForAutofill="no" autoCapitalize="none"
            autoCorrect={false} spellCheck={false} editable={!pending} accessibilityLabel="输入 API Key" />
        ) : null}
        <View style={styles.modelActions}>
          <Pressable accessibilityRole="button" style={styles.modelAction} disabled={pending} onPress={() => editKey(null)}>
            <Text style={styles.secondaryText}>取消</Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={[styles.modelAction, missing && styles.disabled]}
            disabled={pending || missing} onPress={() => void changeKey(
              renaming
                ? () => onRenameKey(selectedProvider, edit.entry.id, keyLabel)
                : async () => {
                  await onStoreKey(keyConfig, keyLabel, replacement, adding ? undefined : edit.entry.id);
                  if (adding) {
                    const saved = activeKey ?? keyConfig;
                    setDrafts((current) => ({ ...current, [selectedProvider]: {
                      ...current[selectedProvider], baseUrl: saved.baseUrl, relayWebSearch: saved.relayWebSearch,
                      model: saved.model?.trim() ?? draft.model,
                    } }));
                  }
                },
              renaming ? 'Key 别名已保存。' : 'API Key 已保存。',
            )}>
            <Text style={styles.secondaryText}>{task === 'key' ? '正在保存…' : renaming ? '保存别名' : '保存 Key'}</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  async function testConnection() {
    if (activeRequest.current || writing.current || pending) return;
    if (editingKey?.action === 'rename') return;
    if (editingKey && !replacement.trim()) {
      setFeedback('请先填写要测试的 API Key。');
      return;
    }
    setTask('test');
    setFeedback('');
    const controller = new AbortController();
    activeRequest.current = controller;
    try {
      await onTestConnection(keyConfig, replacement, controller.signal);
      if (activeRequest.current === controller) {
        setFeedback('连接成功，文字对话可用。图片能力可以保存后发图验证。');
      }
    } catch (error) {
      if (activeRequest.current === controller && !controller.signal.aborted) {
        setFeedback(error instanceof Error ? error.message : '连接失败，请检查网络。');
      }
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        setTask(null);
      }
    }
  }

  async function getModels() {
    if (activeRequest.current || writing.current || pending) return;
    if (editingKey) {
      setModelError('请先保存这条 Key，并选为默认项，然后获取模型列表。');
      return;
    }
    setTask('models');
    setModelError('');
    setModelIds([]);
    setModelDetails({});
    const controller = new AbortController();
    activeRequest.current = controller;
    try {
      const models = await onGetModels(draft, controller.signal);
      if (activeRequest.current !== controller) {
        return;
      }
      setModelIds(models.map((model) => model.id));
      setModelDetails(Object.fromEntries(models.map((model) => [model.id, model])));
      setSearch('');
      Keyboard.dismiss();
      setSelectingModel(true);
    } catch (error) {
      if (activeRequest.current === controller && !controller.signal.aborted) {
        setModelError(error instanceof Error ? error.message : '获取模型列表失败，请检查网络和当前 Key 后重试。');
      }
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        setTask(null);
      }
    }
  }

  function backToSettings() {
    cancelRequest();
    Keyboard.dismiss();
    setSelectingModel(false);
  }

  function chooseModel(id: string) {
    const metadata = modelDetails[id];
    setDrafts((previous) => {
      const current = previous[selectedProvider];
      let inputBudgetTokens = current.inputBudgetTokens;
      let outputBudgetTokens = current.outputBudgetTokens;
      if (metadata?.contextWindow) {
        inputBudgetTokens = Math.min(inputBudgetTokens, Math.max(2000, metadata.contextWindow - outputBudgetTokens));
      }
      if (metadata?.maxOutputTokens) {
        outputBudgetTokens = Math.min(outputBudgetTokens, Math.max(256, metadata.maxOutputTokens));
        if (metadata.contextWindow) {
          inputBudgetTokens = Math.min(inputBudgetTokens, Math.max(2000, metadata.contextWindow - outputBudgetTokens));
        }
      }
      return {
        ...previous,
        [selectedProvider]: { ...current, model: id, inputBudgetTokens, outputBudgetTokens },
      };
    });
    setFeedback(metadata?.contextWindow || metadata?.maxOutputTokens
      ? '已按服务商提供的上下文或输出限制调整预算。图片能力仍请以服务商说明为准。'
      : '服务商未提供上下文限制，保留当前预算设置。图片能力请以服务商说明为准。');
    Keyboard.dismiss();
    setSelectingModel(false);
  }

  function close() {
    if (writing.current) {
      return;
    }
    cancelRequest();
    setReplacement('');
    setExaDrafts({});
    Keyboard.dismiss();
    onClose();
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={selectingModel ? backToSettings : close}>
      <SafeAreaView style={styles.page}>
        <View style={styles.header}>
          {selectingModel ? (
            <Pressable style={styles.headerButton} accessibilityLabel="返回 API 配置" onPress={backToSettings} hitSlop={6}>
              <Ionicons name="chevron-back" size={24} color={colors.text} />
            </Pressable>
          ) : null}
          <Text accessibilityRole="header" style={styles.title}>{selectingModel ? '选择模型' : '设置'}</Text>
          <Pressable style={styles.headerButton} accessibilityLabel="关闭设置" onPress={close} disabled={task === 'save' || task === 'key'} hitSlop={6}>
            <Ionicons name="close" size={24} color={colors.text} />
          </Pressable>
        </View>
        <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'web' ? undefined : 'padding'}>
          {selectingModel ? (
            <View style={styles.picker}>
              <View style={styles.pickerToolbar}>
                <Text style={styles.pickerCount}>服务商返回 {modelIds.length} 个模型</Text>
                <Pressable style={styles.refresh} accessibilityLabel="刷新模型列表" disabled={pending} onPress={getModels}>
                  {task === 'models' ? <ActivityIndicator size="small" color={colors.primary} /> : <Ionicons name="refresh" size={17} color={colors.primary} />}
                  <Text style={styles.secondaryText}>刷新</Text>
                </Pressable>
              </View>
              <TextInput {...inputProps}
                style={[styles.input, styles.search]} value={search} onChangeText={setSearch}
                placeholder="搜索模型名称" placeholderTextColor={colors.muted}
                autoCapitalize="none" autoCorrect={false} accessibilityLabel="搜索模型"
              />
              {modelError ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.warning}>{modelError}</Text> : null}
              <FlatList
                data={filteredModels} keyExtractor={(id) => id} keyboardShouldPersistTaps="handled"
                style={styles.modelList} contentContainerStyle={styles.modelListContent}
                ListEmptyComponent={task === 'models' || modelError ? undefined : <Text style={styles.noModels}>没有匹配的模型，试试其他关键词。</Text>}
                renderItem={({ item }) => (
                  <Pressable
                    accessibilityRole="radio" accessibilityLabel={`选择模型 ${item}`}
                    aria-checked={draft.model === item}
                    accessibilityState={{ checked: draft.model === item, disabled: pending }}
                    style={[styles.modelRow, draft.model === item && styles.selectedModel]}
                    disabled={pending} onPress={() => chooseModel(item)}
                  >
                    <Text style={styles.modelName}>{item}</Text>
                    <Ionicons name={draft.model === item ? 'radio-button-on' : 'radio-button-off'} size={22} color={draft.model === item ? colors.primary : colors.muted} />
                  </Pressable>
                )}
              />
              <Text style={styles.pickerHint}>选择模型时会按服务商返回的限制调整预算。</Text>
            </View>
          ) : (
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
            <Text style={styles.sectionTitle} accessibilityRole="header">外观</Text>
            <View style={styles.appearanceOptions} accessibilityRole="radiogroup" accessibilityLabel="外观">
              {appearanceOptions.map(({ value, label, icon }) => {
                const checked = appearance.preference === value;
                return (
                  <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked }}
                    onPress={() => appearance.change(value)} style={[styles.appearanceOption, checked && styles.selectedModel]}>
                    <Ionicons name={icon} size={19} color={checked ? colors.primary : colors.muted} />
                    <Text style={[styles.appearanceLabel, checked && styles.checkedLabel]}>{label}</Text>
                  </Pressable>
                );
              })}
            </View>
            {appearance.error ? <Text accessibilityRole="alert" style={styles.warning}>{appearance.error}</Text> : null}

            {visible ? <AppUpdateSettings /> : null}
            {visible ? <ApiUsagePanel busy={pending} /> : null}

            <Text accessibilityRole="header" style={[styles.sectionTitle, styles.apiTitle]}>API 配置</Text>
            <View style={styles.providers}>
              {PROVIDERS.map((provider) => (
                <Pressable
                  key={provider} accessibilityRole="radio" accessibilityLabel={`配置 ${PROVIDER_NAMES[provider]}`}
                  aria-checked={selectedProvider === provider}
                  accessibilityState={{ checked: selectedProvider === provider, disabled: pending }}
                  style={[styles.providerCard, selectedProvider === provider && styles.selectedModel]}
                  disabled={pending} onPress={() => selectProvider(provider)}
                >
                  <ProviderIcon provider={provider} size={30} />
                  <Text style={styles.providerName}>{PROVIDER_NAMES[provider]}</Text>
                  <Text style={styles.providerStatus}>{providers.credentials[provider].keys.length ? `已保存 ${providers.credentials[provider].keys.length} 条 Key` : '待配置'}</Text>
                </Pressable>
              ))}
            </View>
            {busy ? <Text style={styles.feedback}>正在生成回复，停止生成后可以保存和切换配置。</Text> : null}

            <Text style={styles.label}>API 地址 / Base URL</Text>
            <TextInput {...inputProps}
              style={styles.input} value={keyConfig.baseUrl}
              onChangeText={(value) => editingKey?.action === 'add'
                ? setNewKey((current) => ({ ...current, baseUrl: value })) : update('baseUrl', value)}
              placeholder="https://api.openai.com/v1" placeholderTextColor={colors.muted}
              autoCapitalize="none" autoCorrect={false} keyboardType="url" editable={!pending && editingKey?.action !== 'replace'}
              accessibilityLabel="API 地址"
            />
            <Text style={styles.hint}>通常以 /v1 结尾，也支持服务商提供的完整 /chat/completions 地址。</Text>
            {keyConfig.baseUrl.trim().toLowerCase().startsWith('http://') ? (
              <Text accessibilityRole="alert" style={styles.warning}>HTTP 不加密传输。API Key 和聊天内容可能被同一网络中的其他人读取，请优先使用 HTTPS。</Text>
            ) : null}

            <Text style={styles.label}>API Key</Text>
            <Text style={styles.hint}>每条 Key 单独保存地址、默认模型和联网设置。点选 Key 可设为默认项并管理其配置。</Text>
            {credentials.keys.map((entry) => {
              const active = credentials.activeId === entry.id;
              const deleting = confirmingDelete === entry.id;
              return (
                <View key={entry.id} style={styles.keyEntry}>
                  <Pressable style={[styles.savedKey, active && styles.selectedModel]} disabled={pending || Boolean(editingKey) || Boolean(confirmingDelete)}
                    accessibilityRole="radio" accessibilityState={{ checked: active }} accessibilityLabel={`设为默认 Key，${entry.label}，${entry.baseUrl}`}
                    onPress={() => {
                      if (active) return;
                      void changeKey(async () => {
                        await onActivateKey(selectedProvider, entry.id);
                        setModelIds([]);
                        setModelDetails({});
                        setModelError('');
                        setSearch('');
                        setDrafts((current) => ({ ...current, [selectedProvider]: {
                          ...current[selectedProvider], baseUrl: entry.baseUrl, relayWebSearch: entry.relayWebSearch,
                          model: entry.model ?? providers.profiles[selectedProvider].model,
                        } }));
                      }, '已设为默认 Key。');
                    }}>
                    <Ionicons name={active ? 'radio-button-on' : 'radio-button-off'} size={18} color={colors.primary} />
                    <View style={styles.keyDetails}>
                      <Text style={styles.providerName}>{entry.label}</Text>
                      {entry.model ? <Text style={styles.providerStatus}>{entry.model}</Text> : null}
                      <Text style={styles.providerStatus}>{entry.baseUrl}</Text>
                    </View>
                    <Text style={styles.providerStatus}>{active ? '默认' : '••••••••'}</Text>
                  </Pressable>
                  {deleting ? <Text style={styles.hint}>{active ? '删除后，请手动选择另一条 Key。' : '确认删除这条 Key。'}</Text> : null}
                  <View style={styles.modelActions}>
                    {!confirmingDelete ? (
                      <Pressable accessibilityRole="button" accessibilityLabel={`重命名 ${entry.label}`}
                        style={styles.modelAction} disabled={pending || Boolean(editingKey)}
                        onPress={() => editKey({ action: 'rename', entry })}>
                        <Text style={styles.secondaryText}>重命名</Text>
                      </Pressable>
                    ) : null}
                    <Pressable accessibilityRole="button" accessibilityLabel={deleting ? '取消删除' : `更换 ${entry.label}`}
                      style={styles.modelAction} disabled={pending || Boolean(editingKey) || Boolean(confirmingDelete && !deleting)}
                      onPress={() => deleting ? setConfirmingDelete(null) : editKey({ action: 'replace', entry })}>
                      <Text style={styles.secondaryText}>{deleting ? '取消删除' : '更换'}</Text>
                    </Pressable>
                    <Pressable accessibilityRole="button" accessibilityLabel={`删除 ${entry.label}`}
                      style={styles.modelAction} disabled={pending || Boolean(editingKey) || Boolean(confirmingDelete && !deleting)}
                      onPress={() => {
                        if (deleting) void changeKey(() => onDeleteKey(selectedProvider, entry.id), 'API Key 已删除。');
                        else { setKeyFeedback(''); setConfirmingDelete(entry.id); }
                      }}>
                      <Text style={[styles.secondaryText, styles.dangerText]}>{deleting ? '确认删除' : '删除'}</Text>
                    </Pressable>
                  </View>
                  {editingKey && editingKey.action !== 'add' && editingKey.entry.id === entry.id ? (
                    <>
                      {keyForm(editingKey)}
                      {keyFeedback ? <Text accessibilityLiveRegion="polite" accessibilityRole="alert" style={styles.hint}>{keyFeedback}</Text> : null}
                    </>
                  ) : null}
                </View>
              );
            })}
            {editingKey?.action === 'add' ? keyForm(editingKey) : !editingKey ? (
              <Pressable accessibilityRole="button" style={styles.keyCancel} disabled={pending || Boolean(confirmingDelete)} onPress={() => editKey({ action: 'add' })}>
                <Text style={styles.secondaryText}>添加 API Key</Text>
              </Pressable>
            ) : null}
            {keyFeedback && (!editingKey || editingKey.action === 'add') ? <Text accessibilityLiveRegion="polite" accessibilityRole="alert" style={styles.hint}>{keyFeedback}</Text> : null}

            <Text style={styles.label}>{editingKey?.action === 'add' ? '新 Key 的默认模型'
              : editingKey?.action === 'replace' ? `${editingKey.entry.label} 的默认模型`
                : activeKey ? `${activeKey.label} 的默认模型` : '默认模型'}</Text>
            <TextInput {...inputProps}
              style={styles.input} value={keyConfig.model}
              onChangeText={(value) => editingKey?.action === 'add'
                ? setNewKey((current) => ({ ...current, model: value })) : update('model', value)}
              placeholder="从列表选择，或手动填写模型 ID" placeholderTextColor={colors.muted}
              autoCapitalize="none" autoCorrect={false} editable={!pending && editingKey?.action !== 'replace'} accessibilityLabel="模型 ID"
            />
            <View style={styles.modelActions}>
              <Pressable
                style={[styles.modelAction, pending && styles.disabled]} disabled={pending}
                accessibilityLabel="获取模型列表" onPress={getModels}
              >
                {task === 'models' ? <ActivityIndicator size="small" color={colors.primary} /> : <Ionicons name="cloud-download-outline" size={18} color={colors.primary} />}
                <Text style={styles.secondaryText}>{task === 'models' ? '正在获取…' : '获取模型列表'}</Text>
              </Pressable>
              {modelIds.length > 0 ? (
                <Pressable
                  style={[styles.modelAction, pending && styles.disabled]} disabled={pending}
                  accessibilityLabel="打开模型列表" onPress={() => { Keyboard.dismiss(); setSelectingModel(true); }}
                >
                  <Text style={styles.secondaryText}>选择模型（{modelIds.length}）</Text>
                </Pressable>
              ) : null}
            </View>
            {modelError ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.warning}>{modelError}</Text> : null}
            <Text style={styles.hint}>发图提问需要服务商和所选模型支持图片输入。</Text>

            <View style={styles.exaSection} accessibilityRole="radiogroup">
              <Text style={styles.providerName}>{activeKey?.label ?? PROVIDER_NAMES[selectedProvider]} · 联网搜索来源</Text>
              {searchSources.map(({ source, label, available }) => {
                const checked = sameSearchSource(searchSource, source);
                const disabled = pending || !available;
                return (
                  <Pressable key={JSON.stringify(source)} accessibilityRole="radio" accessibilityState={{ checked, disabled }}
                    disabled={disabled} style={[styles.modelAction, checked && styles.selectedModel]}
                    onPress={() => updateExa({ source })}>
                    <Ionicons name={checked ? 'radio-button-on' : 'radio-button-off'} size={18} color={available ? colors.primary : colors.muted} />
                    <Text style={styles.searchSourceLabel}>{label}</Text>
                  </Pressable>
                );
              })}
            </View>

            {relayResponsesUrl && searchSource === 'current' ? (
              <View style={styles.capability}>
                <View style={styles.capabilityText}>
                  <Text style={styles.providerName}>中转站联网搜索</Text>
                  <Text style={styles.hint}>中转站和所选模型支持 /responses 的 web_search 时开启。</Text>
                </View>
                <Switch
                  accessibilityLabel="启用中转站联网搜索" value={draft.relayWebSearch} disabled={pending}
                  trackColor={{ false: colors.border, true: colors.primary }} thumbColor={draft.relayWebSearch ? colors.onPrimary : colors.text}
                  onValueChange={(relayWebSearch) => setDrafts((previous) => ({
                    ...previous, [selectedProvider]: { ...previous[selectedProvider], relayWebSearch },
                  }))}
                />
              </View>
            ) : null}

            {exaEnabled ? <View style={styles.exaSection}>
              <View style={styles.capabilityHeader}>
                <View style={styles.capabilityText}>
                  <Text style={styles.providerName}>{activeKey?.label ?? PROVIDER_NAMES[selectedProvider]} · 独立网页搜索（Exa）</Text>
                  <Text style={styles.hint}>Exa 设置随本页的「保存配置」一起生效。每条消息最多搜索 {MAX_EXA_SEARCHES} 次、读取两个原页。Exa 请求计入本机月度上限，原页按页计费，改写和核对使用模型额度。</Text>
                </View>
              </View>

              <Text style={styles.label}>Exa API Key</Text>
              {exa.hasKey && exaKeyAction !== 'replace' ? (
                <>
                  <View style={styles.savedKey} accessible accessibilityLabel="Exa API Key 已保存，内容已隐藏">
                    <Ionicons name="lock-closed-outline" size={18} color={colors.muted} />
                    <Text style={styles.providerName}>••••••••</Text>
                    <Text style={styles.providerStatus}>{exaKeyAction === 'delete' ? '保存配置时删除' : '已保存'}</Text>
                  </View>
                  <View style={styles.modelActions}>
                    <Pressable accessibilityRole="button" style={styles.modelAction} disabled={pending} onPress={() => {
                      updateExa({ action: exaKeyAction === 'delete' ? null : 'replace' });
                    }}>
                      <Text style={styles.secondaryText}>{exaKeyAction === 'delete' ? '取消删除' : '更换 Exa Key'}</Text>
                    </Pressable>
                    {exaKeyAction !== 'delete' ? (
                      <Pressable accessibilityRole="button" style={styles.modelAction} disabled={pending} onPress={() => updateExa({ action: 'delete', replacement: '' })}>
                        <Text style={[styles.secondaryText, styles.dangerText]}>删除 Exa Key</Text>
                      </Pressable>
                    ) : null}
                  </View>
                </>
              ) : (
                <>
                  <TextInput {...inputProps}
                    style={styles.input} value={exaReplacement}
                    onChangeText={(replacement) => updateExa({ replacement })}
                    placeholder="输入 Exa API Key" placeholderTextColor={colors.muted}
                    secureTextEntry autoComplete="off" textContentType="none" importantForAutofill="no"
                    autoCapitalize="none" autoCorrect={false} spellCheck={false} editable={!pending} accessibilityLabel="Exa API Key"
                  />
                  {exaKeyAction === 'replace' ? (
                    <Pressable accessibilityRole="button" style={styles.keyCancel} disabled={pending} onPress={() => {
                      updateExa({ action: null, replacement: '' });
                      Keyboard.dismiss();
                    }}>
                      <Text style={styles.secondaryText}>取消更换 Exa Key</Text>
                    </Pressable>
                  ) : null}
                </>
              )}

              <Text style={styles.label}>每月 Exa 请求上限（1 至 {EXA_MONTHLY_LIMIT} 次）</Text>
              <TextInput {...inputProps}
                accessibilityLabel="每月 Exa 请求上限" style={styles.input} value={exaLimit}
                onChangeText={(value) => updateExa({ limit: value.replace(/\D/g, '') })} maxLength={4}
                keyboardType="number-pad" editable={!pending}
              />
              <Text accessibilityLiveRegion="polite" style={styles.hint}>
                {exaUsed === null ? '暂时无法读取本机 Exa 用量。' : `本机本月合计 ${exaUsed} 次，此配置的上限为 ${exa.monthlyLimit} 次。`}
                {' '}所有 Key 共用本机总用量计数，按 UTC 月份统计。
              </Text>
            </View> : null}

            <View style={styles.capability}>
              <View style={styles.capabilityText}>
                <Text style={styles.providerName}>图片输入</Text>
                <Text style={styles.hint}>按所选模型的能力设置，纯文字模型请关闭。</Text>
              </View>
              <Switch
                accessibilityLabel="模型支持图片输入" value={draft.supportsImages} disabled={pending}
                trackColor={{ false: colors.border, true: colors.primary }}
                thumbColor={draft.supportsImages ? colors.onPrimary : colors.text}
                onValueChange={(supportsImages) => setDrafts((previous) => ({
                  ...previous, [selectedProvider]: { ...previous[selectedProvider], supportsImages },
                }))}
              />
            </View>

            <View style={styles.capability}>
              <View style={styles.capabilityText}>
                <Text style={styles.providerName}>整理较早对话</Text>
                <Text style={styles.hint}>使用你选的服务商生成带原文依据的记忆，帮助长对话保留重点。会增加少量 API 用量，可随时关闭。</Text>
              </View>
              <Switch
                accessibilityLabel="启用对话记忆整理" value={draft.autoMemory} disabled={pending}
                trackColor={{ false: colors.border, true: colors.primary }} thumbColor={draft.autoMemory ? colors.onPrimary : colors.text}
                onValueChange={(autoMemory) => setDrafts((previous) => ({
                  ...previous, [selectedProvider]: { ...previous[selectedProvider], autoMemory },
                }))}
              />
            </View>

            <Text style={styles.label}>输入预算（估算）</Text>
            <View style={styles.budgetOptions}>
              {[6000, 12000, 24000].map((value) => (
                <Pressable key={value} disabled={pending} onPress={() => setDrafts((previous) => ({
                  ...previous, [selectedProvider]: { ...previous[selectedProvider], inputBudgetTokens: value },
                }))} style={[styles.budgetOption, draft.inputBudgetTokens === value && styles.budgetSelected]}>
                  <Text style={styles.secondaryText}>{value / 1000}k</Text>
                </Pressable>
              ))}
            </View>
            <Text style={styles.hint}>默认 12k。模型上下文较小时选 6k，确认支持更长上下文后可选 24k。</Text>
            <Text style={styles.label}>回复长度预留</Text>
            <View style={styles.budgetOptions}>
              {[1000, 2000, 4000].map((value) => (
                <Pressable key={value} disabled={pending} onPress={() => setDrafts((previous) => ({
                  ...previous, [selectedProvider]: { ...previous[selectedProvider], outputBudgetTokens: value },
                }))} style={[styles.budgetOption, draft.outputBudgetTokens === value && styles.budgetSelected]}>
                  <Text style={styles.secondaryText}>{value / 1000}k</Text>
                </Pressable>
              ))}
            </View>
            <Text style={styles.hint}>估算使用 GPT tokenizer，并为图片和消息格式留有余量。自定义中转站可能使用不同算法，建议保留余量。</Text>

            <View style={styles.notice}>
              <Ionicons name="lock-closed-outline" size={18} color={colors.muted} />
              <Text style={styles.noticeText}>
                {Platform.OS === 'web'
                  ? '网页预览中 Key 仅保存在当前会话，刷新页面后需重新填写。'
                  : secureStorageReady === true
                    ? 'Key 保存在手机系统安全存储中，请求直接发送到你配置的服务商。'
                    : secureStorageReady === false
                      ? '此设备无法使用系统安全存储。Key 不会安全地跨重启保存，请勿在此设备保存敏感密钥。'
                      : '正在检查此设备的系统安全存储能力。'}
              </Text>
            </View>

            {feedback ? <Text accessibilityRole="alert" style={styles.feedback}>{feedback}</Text> : null}
            <Pressable style={[styles.secondary, (pending || editingKey?.action === 'rename') && styles.disabled]}
              disabled={pending || editingKey?.action === 'rename'} onPress={testConnection}>
              {task === 'test' ? <ActivityIndicator color={colors.primary} /> : <Ionicons name="pulse-outline" size={19} color={colors.primary} />}
              <Text style={styles.secondaryText}>测试连接</Text>
            </Pressable>
            <Text style={styles.testHint}>测试会发送一条简短消息，按服务商规则计费。</Text>
            <Pressable style={[styles.primary, !canSave && styles.disabled]} disabled={!canSave} onPress={save}>
              <Text style={styles.primaryText}>{task === 'save' ? '正在保存…' : '保存配置'}</Text>
            </Pressable>
          </ScrollView>
          )}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const useStyles = themedStyles((colors) => StyleSheet.create({
  flex: { flex: 1 },
  page: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border, backgroundColor: colors.surface },
  headerButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 14, backgroundColor: colors.background },
  title: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: 20, color: colors.text },
  content: { padding: 16, maxWidth: 620, width: '100%', alignSelf: 'center', paddingBottom: 32 },
  sectionTitle: { fontFamily: fonts.semibold, fontSize: 17, color: colors.text },
  apiTitle: { marginTop: 24 },
  appearanceOptions: { flexDirection: 'row', gap: 8, marginTop: 10 },
  appearanceOption: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 10, gap: 5, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  appearanceLabel: { color: colors.text, fontFamily: fonts.medium, fontSize: 14, textAlign: 'center' },
  checkedLabel: { color: colors.primary, fontFamily: fonts.semibold },
  label: { fontFamily: fonts.medium, color: colors.text, fontSize: 14, marginBottom: 10, marginTop: 22 },
  input: { fontFamily: fonts.regular, backgroundColor: colors.surface, color: colors.text, borderColor: colors.border, borderWidth: 1, borderRadius: 15, padding: 15, fontSize: 16, minHeight: 54 },
  hint: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 19, color: colors.muted, marginTop: 8 },
  warning: { fontFamily: fonts.medium, fontSize: 12, lineHeight: 19, color: colors.danger, marginTop: 8 },
  savedKey: { minHeight: 54, flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'center', backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: 15, padding: 15 },
  keyCancel: { minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center' },
  keyEntry: { marginTop: 12, gap: 6 },
  keyDetails: { flex: 1, minWidth: 0, gap: 4 },
  dangerText: { color: colors.danger },
  notice: { flexDirection: 'row', gap: 9, alignItems: 'flex-start', marginTop: 24, padding: 14, borderRadius: 14, backgroundColor: colors.inset },
  noticeText: { flex: 1, fontFamily: fonts.regular, fontSize: 12, lineHeight: 19, color: colors.muted },
  feedback: { fontFamily: fonts.regular, color: colors.text, backgroundColor: colors.primarySoft, borderRadius: 10, padding: 14, lineHeight: 22, marginTop: 20 },
  secondary: { marginTop: 20, minHeight: 52, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 15, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center' },
  secondaryText: { flexShrink: 1, fontFamily: fonts.semibold, color: colors.primary, fontSize: 15 },
  testHint: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 19, textAlign: 'center', color: colors.muted, marginTop: 8 },
  primary: { backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', borderRadius: 15, minHeight: 54, marginTop: 20 },
  primaryText: { fontFamily: fonts.semibold, color: colors.onPrimary, fontSize: 16 },
  disabled: { opacity: 0.5 },
  modelActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 12 },
  modelAction: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 14, minHeight: 46, backgroundColor: colors.primarySoft, borderRadius: 13 },
  picker: { flex: 1, paddingHorizontal: 22, maxWidth: 620, width: '100%', alignSelf: 'center' },
  pickerToolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 6 },
  pickerCount: { flexShrink: 1, fontFamily: fonts.regular, fontSize: 13, color: colors.muted },
  refresh: { flexDirection: 'row', alignItems: 'center', gap: 6, padding: 8, minHeight: 44 },
  search: { marginBottom: 14 },
  modelList: { flex: 1 },
  modelListContent: { paddingBottom: 16 },
  modelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 14, padding: 17, minHeight: 62, backgroundColor: colors.surface, borderRadius: 16, borderWidth: 1, borderColor: colors.border, marginBottom: 10 },
  selectedModel: { backgroundColor: colors.primarySoft, borderColor: colors.primary },
  modelName: { flex: 1, fontFamily: fonts.medium, fontSize: 14, lineHeight: 22, color: colors.text },
  noModels: { fontFamily: fonts.regular, fontSize: 14, color: colors.muted, textAlign: 'center', paddingVertical: 30 },
  pickerHint: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 19, color: colors.muted, paddingVertical: 14 },
  providers: { flexDirection: 'row', gap: 12, marginTop: 10, marginBottom: 2 },
  providerCard: { flex: 1, minWidth: 0, alignItems: 'center', gap: 9, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 18, paddingVertical: 18, paddingHorizontal: 8 },
  providerName: { fontFamily: fonts.medium, color: colors.text, fontSize: 15 },
  providerStatus: { fontFamily: fonts.regular, color: colors.muted, fontSize: 12 },
  capability: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 20, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 15, padding: 14 },
  capabilityHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  exaSection: { marginTop: 20, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 15, padding: 14 },
  searchSourceLabel: { flexShrink: 1, fontFamily: fonts.medium, color: colors.text, fontSize: 14 },
  capabilityText: { flex: 1 },
  budgetOptions: { flexDirection: 'row', flexWrap: 'wrap', gap: 9, marginTop: 8 },
  budgetOption: { minWidth: 68, alignItems: 'center', borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, paddingVertical: 10, paddingHorizontal: 14, borderRadius: 11 },
  budgetSelected: { backgroundColor: colors.primarySoft, borderColor: colors.primary },
}));
