import { DEFAULT_SETTINGS } from '../types';
import type { Conversation, ExaSettings, ModelSelection, ProviderId, ProviderKey, ProviderSettings, ProviderState, SearchSource } from '../types';
import { EXA_MONTHLY_LIMIT, isExaMonthlyLimit } from './exa-usage';
import { buildChatCompletionsUrl } from './openai-protocol';
import { redactSecrets } from './redact-secrets';

export const PROVIDERS: ProviderId[] = ['openai', 'deepseek'];
export const PROVIDER_NAMES: Record<ProviderId, string> = {
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
};

export function isModelSelection(value: unknown): value is ModelSelection {
  if (!value || typeof value !== 'object') return false;
  const { provider, model, keyId } = value as Partial<ModelSelection>;
  return (provider === 'openai' || provider === 'deepseek') && typeof model === 'string' && Boolean(model.trim()) &&
    (keyId === undefined || (typeof keyId === 'string' && /^[\w-]{1,128}$/.test(keyId)));
}

function restoreSearchSource(source: unknown): SearchSource | undefined {
  if (source === 'current' || source === 'exa') return source;
  if (isModelSelection(source) && source.keyId) {
    return { provider: source.provider, keyId: source.keyId, model: source.model };
  }
}

export function sameSearchSource(left: SearchSource, right: SearchSource): boolean {
  return typeof left === 'string' || typeof right === 'string' ? left === right
    : left.provider === right.provider && left.keyId === right.keyId && left.model === right.model;
}

export function getConversationModel(conversation: Conversation): ModelSelection | undefined {
  if (conversation.modelSelection) return conversation.modelSelection;
  for (let index = conversation.messages.length - 1; index >= 0; index--) {
    const message = conversation.messages[index];
    if (message.role === 'assistant' && isModelSelection(message)) {
      return { provider: message.provider, model: message.model };
    }
  }
  return undefined;
}

export type ProviderConfig = Omit<ProviderSettings, 'apiKey'>;
export type ExaConfig = Omit<ExaSettings, 'apiKey'> & { hasKey: boolean };
export type SearchConfigChange = {
  source: SearchSource;
  exa?: { monthlyLimit: number; replacement: string; removeKey: boolean };
};
type ProviderKeyView = Pick<ProviderKey, 'id' | 'label' | 'baseUrl' | 'relayWebSearch' | 'searchSource' | 'model' | 'favorites'>;
export type ProviderConfigView = {
  activeProvider: ProviderId;
  profiles: Record<ProviderId, ProviderConfig>;
  hasKey: Record<ProviderId, boolean>;
  credentials: Record<ProviderId, { keys: ProviderKeyView[]; activeId: string | null }>;
  exa: Record<ProviderId, ExaConfig>;
};

export function getProviderConfigView(state: ProviderState): ProviderConfigView {
  const { apiKey: openaiKey, ...openai } = state.profiles.openai;
  const { apiKey: deepseekKey, ...deepseek } = state.profiles.deepseek;
  return {
    activeProvider: state.activeProvider,
    profiles: { openai, deepseek },
    hasKey: { openai: Boolean(openaiKey), deepseek: Boolean(deepseekKey) },
    credentials: Object.fromEntries(PROVIDERS.map((provider) => {
      const { keys, activeId } = state.credentials[provider];
      return [provider, { activeId, keys: keys.map(({ id, label, baseUrl, relayWebSearch, searchSource, model, favorites }) =>
        ({ id, label, baseUrl, relayWebSearch, searchSource, model, favorites })) }];
    })) as ProviderConfigView['credentials'],
    exa: {
      openai: exaConfig(providerExaSettings(state, 'openai')),
      deepseek: exaConfig(providerExaSettings(state, 'deepseek')),
    },
  };
}

export function providerExaSettings(state: ProviderState, provider: ProviderId): ExaSettings {
  return resolveProviderKey(state, provider)?.exa ?? state.exaByProvider[provider];
}

export function resolveProviderKey(state: ProviderState, provider: ProviderId, keyId?: string): ProviderKey | undefined {
  const { keys, activeId } = state.credentials[provider];
  return keys.find(({ id }) => id === (keyId ?? activeId));
}

export function sameRequestKey(left?: ProviderKey, right?: ProviderKey): boolean {
  if (!left || !right) return left === right;
  return left.id === right.id && left.apiKey === right.apiKey && left.baseUrl === right.baseUrl &&
    left.model === right.model && left.relayWebSearch === right.relayWebSearch && left.exa === right.exa &&
    left.searchSource === right.searchSource && left.searchPreference === right.searchPreference;
}

export function replacementConfig(draft: ProviderConfig, entry: ProviderKeyView): ProviderConfig {
  return { ...draft, baseUrl: entry.baseUrl, relayWebSearch: entry.relayWebSearch, model: entry.model ?? draft.model };
}

function exaConfig({ apiKey, ...settings }: ExaSettings): ExaConfig {
  return { ...settings, hasKey: Boolean(apiKey) };
}

export function withProviderKey(config: ProviderConfig, saved: Pick<ProviderSettings, 'apiKey' | 'baseUrl'>, replacement: string): ProviderSettings {
  const newKey = replacement.trim();
  if (!newKey && saved.apiKey &&
      buildChatCompletionsUrl(config.baseUrl) !== buildChatCompletionsUrl(saved.baseUrl)) {
    throw new Error('API 地址已更改，请为这个地址添加或选择对应的 Key。');
  }
  return { ...config, apiKey: newKey || saved.apiKey };
}

export function selectProviderKey(state: ProviderState, provider: ProviderId, id: string | null): ProviderState {
  const credentials = state.credentials[provider];
  const key = credentials.keys.find((entry) => entry.id === id);
  if (id !== null && !key) throw new Error('找不到这条 API Key，请重新选择。');
  const profile = state.profiles[provider];
  return {
    ...state,
    credentials: { ...state.credentials, [provider]: { ...credentials, activeId: id } },
    profiles: { ...state.profiles, [provider]: {
      ...profile, apiKey: key?.apiKey ?? '',
      model: key?.model ?? profile.model,
      baseUrl: key?.baseUrl ?? profile.baseUrl,
      relayWebSearch: key?.relayWebSearch ?? profile.relayWebSearch,
    } },
  };
}

export function storedApiKeys(state: ProviderState): string[] {
  return [
    ...Object.values(state.credentials).flatMap(({ keys }) => keys.flatMap((key) => [key.apiKey, key.exa.apiKey])),
    ...Object.values(state.exaByProvider).map((exa) => exa.apiKey),
  ];
}

export function setFavoriteModel(state: ProviderState, selection: ModelSelection, favorite: boolean): ProviderState {
  const { provider, keyId } = selection;
  const model = selection.model.trim();
  const key = keyId && resolveProviderKey(state, provider, keyId);
  if (!key || !model) throw new Error('请选择已配置的 Key 和模型。');
  if (favorite && (model.length > 256 || redactSecrets(model, storedApiKeys(state)) !== model)) {
    throw new Error('请检查模型 ID，避免在收藏中保存密钥。');
  }
  const favorites = new Set(key.favorites);
  if (favorite) favorites.add(model);
  else favorites.delete(model);
  const updated = { ...key };
  if (favorites.size) updated.favorites = [...favorites];
  else delete updated.favorites;
  const entries = state.credentials[provider];
  return { ...state, credentials: { ...state.credentials, [provider]: {
    ...entries, keys: entries.keys.map((entry) => entry.id === keyId ? updated : entry),
  } } };
}

export function modelChoices(providers: ProviderConfigView, active: ModelSelection) {
  const choices: (ModelSelection & { label: string; favorite: boolean })[] = [];
  for (const provider of PROVIDERS) {
    const { keys } = providers.credentials[provider];
    if (!keys.length) choices.push({ provider, model: '', label: '', favorite: false });
    for (const key of keys) {
      const models = new Set(key.favorites);
      if (active.provider === provider && key.id === active.keyId && active.model) models.add(active.model);
      const saved = key.model ?? providers.profiles[provider].model;
      if (saved || !models.size) models.add(saved);
      for (const model of models) {
        choices.push({ provider, model, keyId: key.id, label: key.label, favorite: key.favorites?.includes(model) ?? false });
      }
    }
  }
  return choices.sort((left, right) => Number(right.favorite) - Number(left.favorite));
}

function validateKeyLabel(value: string, apiKeys: string[]): string {
  const label = value.trim();
  if (label.length > 32) throw new Error('Key 别名最多 32 个字符。');
  if (label && label !== redactSecrets(label, apiKeys)) {
    throw new Error('请用好辨认的名称标记 Key，例如「个人」或「备用」。');
  }
  return label;
}

export function renameProviderKey(state: ProviderState, provider: ProviderId, id: string, value: string): ProviderState {
  const { keys, activeId } = state.credentials[provider];
  if (!keys.some((key) => key.id === id)) throw new Error('找不到要重命名的 API Key。');
  const label = validateKeyLabel(value, storedApiKeys(state));
  if (!label) throw new Error('请输入 Key 别名。');
  return { ...state, credentials: { ...state.credentials, [provider]: {
    activeId, keys: keys.map((key) => key.id === id ? { ...key, label } : key),
  } } };
}

export function saveProviderKey(state: ProviderState, config: ProviderConfig, entry: Pick<ProviderKey, 'id' | 'label' | 'apiKey'>, replace: boolean): ProviderState {
  const { provider, relayWebSearch } = config;
  const { keys, activeId } = state.credentials[provider];
  const existing = keys.find((key) => key.id === entry.id);
  if (replace && !existing) throw new Error('找不到要更换的 API Key。');
  const baseUrl = config.baseUrl.trim().replace(/\/+$/, '');
  const endpoint = buildChatCompletionsUrl(baseUrl);
  const apiKey = entry.apiKey.trim();
  if (!apiKey || /\s/u.test(apiKey)) throw new Error('请输入有效的 API Key，密钥中不能有空格。');
  if (keys.some((key) => key.id !== entry.id && key.apiKey === apiKey && buildChatCompletionsUrl(key.baseUrl) === endpoint)) {
    throw new Error('这个地址已经保存了同一条 Key。');
  }
  const savedKeys = [apiKey, ...storedApiKeys(state)];
  const label = validateKeyLabel(entry.label, savedKeys);
  if (baseUrl !== redactSecrets(baseUrl, savedKeys.filter((secret) => secret.length >= 8))) {
    throw new Error('请填写 API 基础地址，将密钥放在 API Key 输入框。');
  }
  let number = keys.length + 1;
  while (keys.some((key) => key.label === `Key ${number}`)) number++;
  const key: ProviderKey = {
    ...existing, id: entry.id, label: label || existing?.label || `Key ${number}`, apiKey, baseUrl,
    model: existing?.model ?? config.model.trim(),
    relayWebSearch: provider === 'openai' && relayWebSearch,
    exa: existing?.exa ?? (keys.length ? restoreExaSettings() : state.exaByProvider[provider]),
  };
  const next = { ...state, credentials: { ...state.credentials, [provider]: {
    activeId, keys: replace ? keys.map((item) => item.id === key.id ? key : item) : [...keys, key],
  } }, exaByProvider: { ...state.exaByProvider, [provider]: restoreExaSettings() } };
  return !keys.length || activeId === key.id ? selectProviderKey(next, provider, key.id) : next;
}

export function removeProviderKey(state: ProviderState, provider: ProviderId, id: string): ProviderState {
  const { keys, activeId } = state.credentials[provider];
  const next = { ...state, credentials: { ...state.credentials, [provider]: { activeId, keys: keys.filter((key) => key.id !== id) } } };
  return activeId === id ? selectProviderKey(next, provider, null) : next;
}

export function withoutApiKeys(state: ProviderState): ProviderState {
  return {
    ...state,
    profiles: {
      openai: { ...state.profiles.openai, apiKey: '' },
      deepseek: { ...state.profiles.deepseek, apiKey: '' },
    },
    credentials: { openai: { keys: [], activeId: null }, deepseek: { keys: [], activeId: null } },
    exaByProvider: {
      openai: { ...state.exaByProvider.openai, apiKey: '', enabled: false },
      deepseek: { ...state.exaByProvider.deepseek, apiKey: '', enabled: false },
    },
  };
}

export function createProviderState(): ProviderState {
  return {
    version: 2,
    activeProvider: 'openai',
    credentials: { openai: { keys: [], activeId: null }, deepseek: { keys: [], activeId: null } },
    exaByProvider: { openai: restoreExaSettings(), deepseek: restoreExaSettings() },
    profiles: {
      openai: { ...DEFAULT_SETTINGS },
      deepseek: { ...DEFAULT_SETTINGS, provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1' },
    },
  };
}

function restoreExaSettings(value?: Partial<ExaSettings>): ExaSettings {
  const apiKey = typeof value?.apiKey === 'string' ? value.apiKey.trim() : '';
  return {
    apiKey,
    enabled: Boolean(apiKey) && value?.enabled === true,
    monthlyLimit: isExaMonthlyLimit(value?.monthlyLimit) ? value.monthlyLimit : EXA_MONTHLY_LIMIT,
  };
}

export function restoreProviderState(value: unknown, legacyPreferences: Partial<Record<ProviderId, boolean>> = {}): ProviderState {
  const state = createProviderState();
  if (!value || typeof value !== 'object') {
    return state;
  }
  const saved = value as Partial<ProviderSettings> & Pick<Partial<ProviderState>, 'activeProvider' | 'profiles'> & {
    version?: number;
    exa?: Partial<ExaSettings>;
    exaByProvider?: Partial<Record<ProviderId, Partial<ExaSettings>>>;
    credentials?: Partial<ProviderState['credentials']>;
  };
  if (saved.version === 2 && saved.profiles) {
    // Copy the old shared Exa settings once. Saved provider settings take precedence on later loads.
    for (const provider of PROVIDERS) {
      state.profiles[provider] = {
        ...state.profiles[provider], ...saved.profiles[provider], provider,
        relayWebSearch: provider === 'openai' && saved.profiles[provider]?.relayWebSearch === true,
      };
      state.exaByProvider[provider] = restoreExaSettings(saved.exaByProvider === undefined ? saved.exa : saved.exaByProvider?.[provider]);
      const credentials = saved.credentials?.[provider];
      if (!credentials) {
        importLegacyProviderKey(state, provider, legacyPreferences[provider]);
        continue;
      }
      const keys = Array.isArray(credentials.keys) ? credentials.keys.filter((key) =>
        key && typeof key.id === 'string' && typeof key.label === 'string' &&
        typeof key.apiKey === 'string' && Boolean(key.apiKey) && typeof key.baseUrl === 'string')
        .map(({ id, label, apiKey, baseUrl, relayWebSearch, exa, searchPreference, searchSource, model, favorites }) => {
          const preference = typeof searchPreference === 'boolean' || searchPreference === 'required' ? searchPreference
            : exa === undefined ? legacyPreferences[provider] : undefined;
          const source = restoreSearchSource(searchSource);
          const savedFavorites = Array.isArray(favorites) ? [...new Set(favorites.filter((item) =>
            typeof item === 'string' && item.trim() && item.length <= 256 && redactSecrets(item, [apiKey]) === item))] : [];
          return {
            id, label, apiKey, baseUrl, relayWebSearch: provider === 'openai' && relayWebSearch === true,
            model: typeof model === 'string' ? model.trim() : state.profiles[provider].model,
            ...(savedFavorites.length ? { favorites: savedFavorites } : {}),
            exa: restoreExaSettings(exa ?? state.exaByProvider[provider]),
            ...(preference === undefined ? {} : { searchPreference: preference }),
            ...(source === undefined ? {} : { searchSource: source }),
          };
        }) : [];
      if (keys.length) state.exaByProvider[provider] = restoreExaSettings();
      const activeId = keys.some((key) => key.id === credentials.activeId) ? credentials.activeId : null;
      state.credentials[provider] = { keys, activeId };
      state.profiles[provider] = selectProviderKey(state, provider, activeId).profiles[provider];
    }
    state.activeProvider = saved.activeProvider === 'deepseek' ? 'deepseek' : 'openai';
    return state;
  }

  // Migrate the original single-provider configuration without losing custom URLs.
  let provider: ProviderId = 'openai';
  try {
    if (new URL(saved.baseUrl ?? '').hostname === 'api.deepseek.com') {
      provider = 'deepseek';
    }
  } catch {
    // Keep unknown legacy endpoints under the OpenAI-compatible configuration.
  }
  const { apiKey, baseUrl, model, supportsImages, inputBudgetTokens, outputBudgetTokens, autoMemory } = saved;
  const defaults = state.profiles[provider];
  state.activeProvider = provider;
  state.profiles[provider] = {
    ...defaults,
    apiKey: apiKey ?? defaults.apiKey, baseUrl: baseUrl ?? defaults.baseUrl, model: model ?? defaults.model,
    supportsImages: supportsImages ?? defaults.supportsImages, inputBudgetTokens: inputBudgetTokens ?? defaults.inputBudgetTokens,
    outputBudgetTokens: outputBudgetTokens ?? defaults.outputBudgetTokens, autoMemory: autoMemory ?? defaults.autoMemory,
  };
  importLegacyProviderKey(state, provider, legacyPreferences[provider]);
  return state;
}

export function importLegacyProviderKey(state: ProviderState, provider: ProviderId, searchPreference?: ProviderKey['searchPreference']): void {
  const { apiKey, baseUrl, relayWebSearch } = state.profiles[provider];
  if (typeof apiKey === 'string' && apiKey.trim()) {
    state.credentials[provider] = { activeId: 'legacy', keys: [{
      id: 'legacy', label: '原有 Key', apiKey, baseUrl, relayWebSearch, model: state.profiles[provider].model, exa: state.exaByProvider[provider],
      ...(searchPreference === undefined ? {} : { searchPreference }),
    }] };
    state.exaByProvider[provider] = restoreExaSettings();
  }
}

export function assertImageCompatibility(settings: ProviderSettings, messages: { image?: unknown }[]): void {
  if (!settings.supportsImages && messages.some((message) => message.image)) {
    throw new Error('当前模型已设为纯文字。这段对话包含图片，请切换到支持图片的模型，或新建文字对话。');
  }
}
