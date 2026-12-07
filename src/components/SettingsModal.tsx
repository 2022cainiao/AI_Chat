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
import { colors, fonts } from '../theme';
import { PROVIDERS, PROVIDER_NAMES } from '../lib/providers';
import type { ProviderConfig, ProviderConfigView } from '../lib/providers';
import { getRelayResponsesUrl } from '../lib/web-search';
import type { ProviderId } from '../types';
import { ProviderIcon } from './ProviderIcon';

type Props = {
  visible: boolean;
  providers: ProviderConfigView;
  conversationProvider: ProviderId;
  busy: boolean;
  secureStorageReady: boolean | null;
  exaUsed: number | null;
  onSave: (config: ProviderConfig, replacement: string, applyModel: boolean) => Promise<void>;
  onDeleteKey: (provider: ProviderId) => Promise<void>;
  onSaveExa: (provider: ProviderId, enabled: boolean, monthlyLimit: number, replacement: string) => Promise<void>;
  onDeleteExaKey: (provider: ProviderId) => Promise<void>;
  onTestConnection: (config: ProviderConfig, replacement: string, signal: AbortSignal) => Promise<void>;
  onGetModels: (config: ProviderConfig, replacement: string, signal: AbortSignal) => Promise<ModelInfo[]>;
  onClose: () => void;
};

export function SettingsModal({ visible, providers, conversationProvider, busy, secureStorageReady, exaUsed, onSave, onDeleteKey, onSaveExa, onDeleteExaKey, onTestConnection, onGetModels, onClose }: Props) {
  const [selectedProvider, setSelectedProvider] = useState(conversationProvider);
  const [drafts, setDrafts] = useState(providers.profiles);
  const [editedModels, setEditedModels] = useState<Partial<Record<ProviderId, boolean>>>({});
  const draft = drafts[selectedProvider];
  const relayResponsesUrl = selectedProvider === 'openai' ? getRelayResponsesUrl(draft.baseUrl) : undefined;
  const [replacement, setReplacement] = useState('');
  const [editingKey, setEditingKey] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [keyFeedback, setKeyFeedback] = useState('');
  const [task, setTask] = useState<'save' | 'delete-key' | 'test' | 'models' | 'exa' | null>(null);
  const writing = useRef(false);
  const wasVisible = useRef(false);
  const [feedback, setFeedback] = useState('');
  const [modelIds, setModelIds] = useState<string[]>([]);
  const [modelDetails, setModelDetails] = useState<Record<string, ModelInfo>>({});
  const [selectingModel, setSelectingModel] = useState(false);
  const [search, setSearch] = useState('');
  const activeRequest = useRef<AbortController | null>(null);
  const pending = task !== null || busy;
  const exa = providers.exa[selectedProvider];
  const [exaDrafts, setExaDrafts] = useState<Partial<Record<ProviderId, { enabled?: boolean; limit?: string }>>>({});
  const exaEnabled = exaDrafts[selectedProvider]?.enabled ?? exa.enabled;
  const exaLimit = exaDrafts[selectedProvider]?.limit ?? String(exa.monthlyLimit);
  const [exaReplacement, setExaReplacement] = useState('');
  const [exaKeyAction, setExaKeyAction] = useState<'replace' | 'delete' | null>(null);
  const [exaFeedback, setExaFeedback] = useState('');
  const exaDirty = exaEnabled !== exa.enabled || exaLimit !== String(exa.monthlyLimit) || Boolean(exaReplacement.trim());
  const canSaveExa = !pending && exaDirty && exaKeyAction !== 'delete' && (exaKeyAction !== 'replace' || Boolean(exaReplacement.trim()));
  const hasKey = providers.hasKey[selectedProvider];
  const canSave = !pending && !confirmingDelete && (!editingKey || Boolean(replacement.trim()));
  const filteredModels = modelIds.filter((id) => id.toLowerCase().includes(search.trim().toLowerCase()));

  function cancelRequest() {
    activeRequest.current?.abort();
    activeRequest.current = null;
    setTask(null);
  }

  useEffect(() => {
    if (visible && !wasVisible.current) {
      setDrafts(providers.profiles);
      setSelectedProvider(conversationProvider);
      setEditedModels({});
      setFeedback('');
      setEditingKey(false);
      setConfirmingDelete(false);
      setKeyFeedback('');
      setReplacement('');
      setModelIds([]);
      setModelDetails({});
      setSelectingModel(false);
      setSearch('');
      setTask(null);
      setExaDrafts({});
      setExaReplacement('');
      setExaKeyAction(null);
      setExaFeedback('');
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
    if (field === 'model') setEditedModels((previous) => ({ ...previous, [selectedProvider]: true }));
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
    setEditingKey(false);
    setConfirmingDelete(false);
    setKeyFeedback('');
    setExaReplacement('');
    setExaKeyAction(null);
    setExaFeedback('');
  }

  async function save() {
    if (!canSave || writing.current) return;
    writing.current = true;
    setTask('save');
    try {
      await onSave(draft, replacement, editedModels[selectedProvider] === true);
      setReplacement('');
      setExaReplacement('');
      Keyboard.dismiss();
      onClose();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : '保存失败，请重试。');
    } finally {
      writing.current = false;
      setTask(null);
    }
  }

  async function saveExa(remove = false) {
    if (pending || writing.current || (!remove && !canSaveExa)) return;
    writing.current = true;
    setTask('exa');
    setExaFeedback('');
    try {
      if (remove) {
        await onDeleteExaKey(selectedProvider);
      } else {
        await onSaveExa(selectedProvider, exaEnabled, Number(exaLimit), exaReplacement);
      }
      setExaDrafts((previous) => ({ ...previous, [selectedProvider]: undefined }));
      setExaReplacement('');
      setExaKeyAction(null);
      setExaFeedback(remove ? 'Exa Key 已删除。' : 'Exa 搜索设置已保存。');
      Keyboard.dismiss();
    } catch (error) {
      setExaFeedback(error instanceof Error ? error.message : '保存 Exa 设置失败，请重试。');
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
  }

  async function deleteKey() {
    if (pending || writing.current) return;
    writing.current = true;
    setTask('delete-key');
    try {
      await onDeleteKey(selectedProvider);
      updateReplacement('');
      setEditingKey(false);
      setConfirmingDelete(false);
      setKeyFeedback('API Key 已删除。');
    } catch {
      setKeyFeedback('删除失败，请重试。');
    } finally {
      writing.current = false;
      setTask(null);
    }
  }

  async function testConnection() {
    setTask('test');
    setFeedback('');
    const controller = new AbortController();
    activeRequest.current = controller;
    try {
      await onTestConnection(draft, replacement, controller.signal);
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
    setTask('models');
    setFeedback('');
    const controller = new AbortController();
    activeRequest.current = controller;
    try {
      const models = await onGetModels(draft, replacement, controller.signal);
      if (activeRequest.current !== controller) {
        return;
      }
      setModelIds(models.map((model) => model.id));
      setModelDetails(Object.fromEntries(models.map((model) => [model.id, model])));
      setSearch('');
      if (models.length > 0) {
        Keyboard.dismiss();
        setSelectingModel(true);
      } else {
        setFeedback('服务商返回了空模型列表，可以重试或手动填写模型 ID。');
      }
    } catch (error) {
      if (activeRequest.current === controller && !controller.signal.aborted) {
        setFeedback(error instanceof Error ? error.message : '获取失败，请检查网络后重试。');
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
    setEditedModels((previous) => ({ ...previous, [selectedProvider]: true }));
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
    setExaReplacement('');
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
          <Text style={styles.title}>{selectingModel ? '选择模型' : 'API 配置'}</Text>
          <Pressable style={styles.headerButton} accessibilityLabel="关闭配置" onPress={close} disabled={task === 'save' || task === 'delete-key' || task === 'exa'} hitSlop={6}>
            <Ionicons name="close" size={24} color={colors.text} />
          </Pressable>
        </View>
        <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          {selectingModel ? (
            <View style={styles.picker}>
              <View style={styles.pickerToolbar}>
                <Text style={styles.pickerCount}>服务商返回 {modelIds.length} 个模型</Text>
                <Pressable style={styles.refresh} accessibilityLabel="刷新模型列表" disabled={pending} onPress={getModels}>
                  {task === 'models' ? <ActivityIndicator size="small" color={colors.primary} /> : <Ionicons name="refresh" size={17} color={colors.primary} />}
                  <Text style={styles.secondaryText}>刷新</Text>
                </Pressable>
              </View>
              <TextInput
                style={[styles.input, styles.search]} value={search} onChangeText={setSearch}
                placeholder="搜索模型名称" placeholderTextColor={colors.muted}
                autoCapitalize="none" autoCorrect={false} accessibilityLabel="搜索模型"
              />
              {feedback ? <Text accessibilityRole="alert" style={styles.feedback}>{feedback}</Text> : null}
              <FlatList
                data={filteredModels} keyExtractor={(id) => id} keyboardShouldPersistTaps="handled"
                style={styles.modelList} contentContainerStyle={styles.modelListContent}
                ListEmptyComponent={<Text style={styles.noModels}>没有匹配的模型，试试其他关键词。</Text>}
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
              <Text style={styles.pickerHint}>如果服务商提供上下文或输出限制，选择模型时会据此收紧预算。图片能力请以服务商说明为准。</Text>
            </View>
          ) : (
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            <View style={styles.intro}>
              <Text style={styles.introTitle}>连接你自己的模型</Text>
              <Text style={styles.description}>选择服务商，分别保存地址、Key 和默认模型。修改模型后保存，也会应用到当前对话。</Text>
            </View>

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
                  <Text style={styles.providerStatus}>{providers.hasKey[provider] ? '已保存 Key' : '待配置'}</Text>
                </Pressable>
              ))}
            </View>
            {busy ? <Text style={styles.feedback}>正在生成回复，停止生成后可以保存和切换配置。</Text> : null}

            <Text style={styles.label}>API 地址 / Base URL</Text>
            <TextInput
              selectionColor={colors.primary}
              style={styles.input} value={draft.baseUrl} onChangeText={(value) => update('baseUrl', value)}
              placeholder="https://api.openai.com/v1" placeholderTextColor={colors.muted}
              autoCapitalize="none" autoCorrect={false} keyboardType="url" editable={!pending}
              accessibilityLabel="API 地址"
            />
            <Text style={styles.hint}>通常以 /v1 结尾，也支持服务商提供的完整 /chat/completions 地址。</Text>
            {draft.baseUrl.trim().toLowerCase().startsWith('http://') ? (
              <Text accessibilityRole="alert" style={styles.warning}>HTTP 不加密传输。API Key 和聊天内容可能被同一网络中的其他人读取，请优先使用 HTTPS。</Text>
            ) : null}

            <Text style={styles.label}>API Key</Text>
            {hasKey && !editingKey ? <>
              <View style={styles.savedKey} accessible accessibilityLabel="API Key 已保存，内容已隐藏">
                <Ionicons name="lock-closed-outline" size={18} color={colors.muted} />
                <Text style={styles.providerName}>••••••••</Text>
                <Text style={styles.providerStatus}>已保存</Text>
              </View>
              {confirmingDelete ? (
                <Text style={styles.hint}>删除后需重新输入 Key 才能使用此服务商。</Text>
              ) : null}
              <View style={styles.modelActions}>
                <Pressable accessibilityRole="button" style={styles.modelAction} disabled={pending} onPress={() => {
                  setKeyFeedback('');
                  if (confirmingDelete) setConfirmingDelete(false);
                  else setEditingKey(true);
                }}>
                  <Text style={styles.secondaryText}>{confirmingDelete ? '取消删除' : '更换 Key'}</Text>
                </Pressable>
                <Pressable accessibilityRole="button" style={styles.modelAction} disabled={pending} onPress={() => {
                  if (confirmingDelete) void deleteKey();
                  else { Keyboard.dismiss(); setKeyFeedback(''); setConfirmingDelete(true); }
                }}>
                  <Text style={[styles.secondaryText, styles.dangerText]}>{task === 'delete-key' ? '正在删除…' : confirmingDelete ? '确认删除 Key' : '删除 Key'}</Text>
                </Pressable>
              </View>
            </> : <>
              <TextInput
                selectionColor={colors.primary} style={styles.input} value={replacement} onChangeText={updateReplacement}
                placeholder={hasKey ? '输入新的 API Key' : '输入你的 API Key'} placeholderTextColor={colors.muted}
                secureTextEntry autoComplete="off" textContentType="none" importantForAutofill="no"
                autoCapitalize="none" autoCorrect={false} spellCheck={false}
                editable={!pending} accessibilityLabel={hasKey ? '新的 API Key' : 'API Key'}
              />
              {hasKey ? (
                <Pressable accessibilityRole="button" style={styles.keyCancel} disabled={pending} onPress={() => {
                  Keyboard.dismiss();
                  updateReplacement('');
                  setEditingKey(false);
                }}>
                  <Text style={styles.secondaryText}>取消更换</Text>
                </Pressable>
              ) : null}
            </>}
            {keyFeedback ? <Text accessibilityLiveRegion="polite" accessibilityRole="alert" style={styles.hint}>{keyFeedback}</Text> : null}

            <Text style={styles.label}>聊天模型</Text>
            <TextInput
              selectionColor={colors.primary}
              style={styles.input} value={draft.model} onChangeText={(value) => update('model', value)}
              placeholder="从列表选择，或手动填写模型 ID" placeholderTextColor={colors.muted}
              autoCapitalize="none" autoCorrect={false} editable={!pending} accessibilityLabel="模型 ID"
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
            <Text style={styles.hint}>发图提问需要服务商和所选模型支持图片输入。</Text>

            {relayResponsesUrl ? (
              <View style={styles.capability}>
                <View style={styles.capabilityText}>
                  <Text style={styles.providerName}>中转站联网搜索</Text>
                  <Text style={styles.hint}>{exa.enabled && exa.hasKey
                    ? '当前使用下方的 Exa 独立搜索。此开关在关闭 Exa 后生效。'
                    : '中转站和所选模型支持 /responses 的 web_search 时开启。联网请求使用此处配置的地址、Key 和模型，可能增加 API 用量。'}</Text>
                </View>
                <Switch
                  accessibilityLabel="启用中转站联网搜索" value={draft.relayWebSearch} disabled={pending}
                  trackColor={{ false: colors.border, true: colors.primary }} thumbColor={colors.onPrimary}
                  onValueChange={(relayWebSearch) => setDrafts((previous) => ({
                    ...previous, [selectedProvider]: { ...previous[selectedProvider], relayWebSearch },
                  }))}
                />
              </View>
            ) : null}

            <View style={styles.exaSection}>
              <View style={styles.capabilityHeader}>
                <View style={styles.capabilityText}>
                  <Text style={styles.providerName}>{PROVIDER_NAMES[selectedProvider]} · 独立网页搜索（Exa）</Text>
                  <Text style={styles.hint}>开启并保存后，Exa 负责查网页，当前模型根据资料作答。聊天模型和 Exa 各用自己的 Key。模型按需搜索，也可明确要求联网。每条消息最多搜索 {MAX_EXA_SEARCHES} 次、读取两个原页。Exa 请求计入本机月度上限，原页按页计费，改写和核对使用模型额度。</Text>
                </View>
                <Switch
                  accessibilityLabel="使用 Exa 联网搜索" value={exaEnabled} disabled={pending}
                  trackColor={{ false: colors.border, true: colors.primary }} thumbColor={colors.onPrimary}
                  onValueChange={(enabled) => setExaDrafts((previous) => ({
                    ...previous, [selectedProvider]: { ...previous[selectedProvider], enabled },
                  }))}
                />
              </View>

              <Text style={styles.label}>Exa API Key</Text>
              {exa.hasKey && exaKeyAction !== 'replace' ? (
                <>
                  <View style={styles.savedKey} accessible accessibilityLabel="Exa API Key 已保存，内容已隐藏">
                    <Ionicons name="lock-closed-outline" size={18} color={colors.muted} />
                    <Text style={styles.providerName}>••••••••</Text>
                    <Text style={styles.providerStatus}>已保存</Text>
                  </View>
                  <View style={styles.modelActions}>
                    <Pressable accessibilityRole="button" style={styles.modelAction} disabled={pending} onPress={() => {
                      setExaKeyAction(exaKeyAction === 'delete' ? null : 'replace');
                      setExaFeedback('');
                    }}>
                      <Text style={styles.secondaryText}>{exaKeyAction === 'delete' ? '取消删除' : '更换 Exa Key'}</Text>
                    </Pressable>
                    <Pressable accessibilityRole="button" style={styles.modelAction} disabled={pending} onPress={() => {
                      if (exaKeyAction === 'delete') void saveExa(true);
                      else { setExaKeyAction('delete'); setExaFeedback(''); }
                    }}>
                      <Text style={[styles.secondaryText, styles.dangerText]}>{exaKeyAction === 'delete' ? '确认删除 Exa Key' : '删除 Exa Key'}</Text>
                    </Pressable>
                  </View>
                </>
              ) : (
                <>
                  <TextInput
                    selectionColor={colors.primary} style={styles.input} value={exaReplacement} onChangeText={setExaReplacement}
                    placeholder="输入 Exa API Key" placeholderTextColor={colors.muted}
                    secureTextEntry autoComplete="off" textContentType="none" importantForAutofill="no"
                    autoCapitalize="none" autoCorrect={false} spellCheck={false} editable={!pending} accessibilityLabel="Exa API Key"
                  />
                  {exaKeyAction === 'replace' ? (
                    <Pressable accessibilityRole="button" style={styles.keyCancel} disabled={pending} onPress={() => {
                      setExaReplacement('');
                      setExaKeyAction(null);
                      setExaFeedback('');
                      Keyboard.dismiss();
                    }}>
                      <Text style={styles.secondaryText}>取消更换 Exa Key</Text>
                    </Pressable>
                  ) : null}
                </>
              )}

              <Text style={styles.label}>每月 Exa 请求上限（1 至 {EXA_MONTHLY_LIMIT} 次）</Text>
              <TextInput
                accessibilityLabel="每月 Exa 请求上限" style={styles.input} value={exaLimit}
                onChangeText={(value) => setExaDrafts((previous) => ({
                  ...previous, [selectedProvider]: { ...previous[selectedProvider], limit: value.replace(/\D/g, '') },
                }))} maxLength={4}
                keyboardType="number-pad" editable={!pending}
              />
              <Text accessibilityLiveRegion="polite" style={styles.hint}>
                {exaUsed === null ? '暂时无法读取本机 Exa 用量。' : `本机本月合计 ${exaUsed} 次，${PROVIDER_NAMES[selectedProvider]} 的上限为 ${exa.monthlyLimit} 次。`}
                {' '}两套配置都使用本机总用量计数，按 UTC 月份统计。
              </Text>
              {exaFeedback ? <Text accessibilityRole="alert" style={styles.hint}>{exaFeedback}</Text> : null}
              <Pressable accessibilityRole="button" style={[styles.primary, !canSaveExa && styles.disabled]} disabled={!canSaveExa} onPress={() => void saveExa()}>
                <Text style={styles.primaryText}>{task === 'exa' ? '正在保存…' : '保存 Exa 设置'}</Text>
              </Pressable>
            </View>

            <View style={styles.capability}>
              <View style={styles.capabilityText}>
                <Text style={styles.providerName}>图片输入</Text>
                <Text style={styles.hint}>按所选模型的能力设置，纯文字模型请关闭。</Text>
              </View>
              <Switch
                accessibilityLabel="模型支持图片输入" value={draft.supportsImages} disabled={pending}
                trackColor={{ false: colors.border, true: colors.primary }}
                thumbColor={colors.onPrimary}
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
                trackColor={{ false: colors.border, true: colors.primary }} thumbColor={colors.onPrimary}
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
            <Pressable style={[styles.secondary, pending && styles.disabled]} disabled={pending} onPress={testConnection}>
              {task === 'test' ? <ActivityIndicator color={colors.primary} /> : <Ionicons name="pulse-outline" size={19} color={colors.primary} />}
              <Text style={styles.secondaryText}>测试连接</Text>
            </Pressable>
            <Text style={styles.testHint}>测试会发送一条简短消息，按服务商规则计费。</Text>
            <Pressable style={[styles.primary, !canSave && styles.disabled]} disabled={!canSave} onPress={save}>
              <Text style={styles.primaryText}>保存配置</Text>
            </Pressable>
          </ScrollView>
          )}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  page: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 12, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  headerButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 14, backgroundColor: colors.background },
  title: { fontFamily: fonts.semibold, fontSize: 20, color: colors.text },
  content: { padding: 22, maxWidth: 620, width: '100%', alignSelf: 'center', paddingBottom: 32 },
  intro: { gap: 10, marginBottom: 12 },
  introTitle: { fontFamily: fonts.semibold, fontSize: 25, color: colors.text },
  description: { fontFamily: fonts.regular, color: colors.muted, fontSize: 14, lineHeight: 23 },
  label: { fontFamily: fonts.medium, color: colors.text, fontSize: 14, marginBottom: 10, marginTop: 22 },
  input: { fontFamily: fonts.regular, backgroundColor: colors.surface, color: colors.text, borderColor: colors.border, borderWidth: 1, borderRadius: 15, padding: 15, fontSize: 16, minHeight: 54 },
  hint: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 19, color: colors.muted, marginTop: 8 },
  warning: { fontFamily: fonts.medium, fontSize: 12, lineHeight: 19, color: colors.danger, marginTop: 8 },
  savedKey: { minHeight: 54, flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'center', backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: 15, padding: 15 },
  keyCancel: { minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center' },
  dangerText: { color: colors.danger },
  notice: { flexDirection: 'row', gap: 9, alignItems: 'flex-start', marginTop: 24, padding: 14, borderRadius: 14, backgroundColor: colors.inset },
  noticeText: { flex: 1, fontFamily: fonts.regular, fontSize: 12, lineHeight: 19, color: colors.muted },
  feedback: { fontFamily: fonts.regular, color: colors.text, backgroundColor: colors.primarySoft, borderRadius: 10, padding: 14, lineHeight: 22, marginTop: 20 },
  secondary: { marginTop: 20, minHeight: 52, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 15, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center' },
  secondaryText: { fontFamily: fonts.semibold, color: colors.primary, fontSize: 15 },
  testHint: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 19, textAlign: 'center', color: colors.muted, marginTop: 8 },
  primary: { backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', borderRadius: 15, minHeight: 54, marginTop: 20 },
  primaryText: { fontFamily: fonts.semibold, color: colors.onPrimary, fontSize: 16 },
  disabled: { opacity: 0.5 },
  modelActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 12 },
  modelAction: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 14, minHeight: 46, backgroundColor: colors.primarySoft, borderRadius: 13 },
  picker: { flex: 1, paddingHorizontal: 22, maxWidth: 620, width: '100%', alignSelf: 'center' },
  pickerToolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 18 },
  pickerCount: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted },
  refresh: { flexDirection: 'row', alignItems: 'center', gap: 6, padding: 8 },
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
  capabilityText: { flex: 1 },
  budgetOptions: { flexDirection: 'row', gap: 9, marginTop: 8 },
  budgetOption: { minWidth: 68, alignItems: 'center', borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, paddingVertical: 10, paddingHorizontal: 14, borderRadius: 11 },
  budgetSelected: { backgroundColor: colors.primarySoft, borderColor: colors.primary },
});
