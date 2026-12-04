import { DEFAULT_SETTINGS } from '../types';
import type { Conversation, ExaSettings, ModelSelection, ProviderId, ProviderSettings, ProviderState } from '../types';
import { EXA_MONTHLY_LIMIT, isExaMonthlyLimit } from './exa-usage';

export const PROVIDERS: ProviderId[] = ['openai', 'deepseek'];
export const PROVIDER_NAMES: Record<ProviderId, string> = {
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
};

export function isModelSelection(value: unknown): value is ModelSelection {
  if (!value || typeof value !== 'object') return false;
  const { provider, model } = value as Partial<ModelSelection>;
  return (provider === 'openai' || provider === 'deepseek') && typeof model === 'string' && Boolean(model.trim());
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
export type ProviderConfigView = {
  activeProvider: ProviderId;
  profiles: Record<ProviderId, ProviderConfig>;
  hasKey: Record<ProviderId, boolean>;
  exa: Record<ProviderId, ExaConfig>;
};

export function getProviderConfigView(state: ProviderState): ProviderConfigView {
  const { apiKey: openaiKey, ...openai } = state.profiles.openai;
  const { apiKey: deepseekKey, ...deepseek } = state.profiles.deepseek;
  return {
    activeProvider: state.activeProvider,
    profiles: { openai, deepseek },
    hasKey: { openai: Boolean(openaiKey), deepseek: Boolean(deepseekKey) },
    exa: { openai: exaConfig(state.exaByProvider.openai), deepseek: exaConfig(state.exaByProvider.deepseek) },
  };
}

function exaConfig({ apiKey, ...settings }: ExaSettings): ExaConfig {
  return { ...settings, hasKey: Boolean(apiKey) };
}

export function withProviderKey(config: ProviderConfig, savedKey: string, replacement: string): ProviderSettings {
  return { ...config, apiKey: replacement.trim() || savedKey };
}

export function clearProviderKey(state: ProviderState, provider: ProviderId): ProviderState {
  return { ...state, profiles: { ...state.profiles, [provider]: { ...state.profiles[provider], apiKey: '' } } };
}

export function withoutApiKeys(state: ProviderState): ProviderState {
  return {
    ...state,
    profiles: {
      openai: { ...state.profiles.openai, apiKey: '' },
      deepseek: { ...state.profiles.deepseek, apiKey: '' },
    },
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

export function restoreProviderState(value: unknown): ProviderState {
  const state = createProviderState();
  if (!value || typeof value !== 'object') {
    return state;
  }
  const saved = value as Partial<ProviderSettings> & Pick<Partial<ProviderState>, 'activeProvider' | 'profiles'> & {
    version?: number;
    exa?: Partial<ExaSettings>;
    exaByProvider?: Partial<Record<ProviderId, Partial<ExaSettings>>>;
  };
  if (saved.version === 2 && saved.profiles) {
    // Copy the old shared Exa settings once. Saved provider settings take precedence on later loads.
    for (const provider of PROVIDERS) {
      state.profiles[provider] = {
        ...state.profiles[provider], ...saved.profiles[provider], provider,
        relayWebSearch: provider === 'openai' && saved.profiles[provider]?.relayWebSearch === true,
      };
      state.exaByProvider[provider] = restoreExaSettings(saved.exaByProvider === undefined ? saved.exa : saved.exaByProvider?.[provider]);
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
  return state;
}

export function assertImageCompatibility(settings: ProviderSettings, messages: { image?: unknown }[]): void {
  if (!settings.supportsImages && messages.some((message) => message.image)) {
    throw new Error('当前模型已设为纯文字。这段对话包含图片，请切换到支持图片的模型，或新建文字对话。');
  }
}
