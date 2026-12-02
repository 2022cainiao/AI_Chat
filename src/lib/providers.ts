import { DEFAULT_SETTINGS } from '../types';
import type { ProviderId, ProviderSettings, ProviderState } from '../types';
import { EXA_MONTHLY_LIMIT, isExaMonthlyLimit } from './exa-usage';

export const PROVIDERS: ProviderId[] = ['openai', 'deepseek'];
export const PROVIDER_NAMES: Record<ProviderId, string> = {
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
};

export type ProviderConfig = Omit<ProviderSettings, 'apiKey'>;
export type ProviderConfigView = {
  activeProvider: ProviderId;
  profiles: Record<ProviderId, ProviderConfig>;
  hasKey: Record<ProviderId, boolean>;
  exa: { hasKey: boolean; enabled: boolean; monthlyLimit: number };
};

export function getProviderConfigView(state: ProviderState): ProviderConfigView {
  const { apiKey: openaiKey, ...openai } = state.profiles.openai;
  const { apiKey: deepseekKey, ...deepseek } = state.profiles.deepseek;
  return {
    activeProvider: state.activeProvider,
    profiles: { openai, deepseek },
    hasKey: { openai: Boolean(openaiKey), deepseek: Boolean(deepseekKey) },
    exa: { hasKey: Boolean(state.exa.apiKey), enabled: state.exa.enabled, monthlyLimit: state.exa.monthlyLimit },
  };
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
    exa: { ...state.exa, apiKey: '', enabled: false },
  };
}

export function createProviderState(): ProviderState {
  return {
    version: 2,
    activeProvider: 'openai',
    exa: { apiKey: '', enabled: false, monthlyLimit: EXA_MONTHLY_LIMIT },
    profiles: {
      openai: { ...DEFAULT_SETTINGS },
      deepseek: { ...DEFAULT_SETTINGS, provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1' },
    },
  };
}

export function restoreProviderState(value: unknown): ProviderState {
  const state = createProviderState();
  if (!value || typeof value !== 'object') {
    return state;
  }
  const saved = value as Partial<ProviderState> & Partial<ProviderSettings>;
  if (saved.version === 2 && saved.profiles) {
    for (const provider of PROVIDERS) {
      state.profiles[provider] = {
        ...state.profiles[provider], ...saved.profiles[provider], provider,
        relayWebSearch: provider === 'openai' && saved.profiles[provider]?.relayWebSearch === true,
      };
    }
    state.activeProvider = saved.activeProvider === 'deepseek' ? 'deepseek' : 'openai';
    const apiKey = typeof saved.exa?.apiKey === 'string' ? saved.exa.apiKey.trim() : '';
    state.exa = {
      apiKey,
      enabled: Boolean(apiKey) && saved.exa?.enabled === true,
      monthlyLimit: isExaMonthlyLimit(saved.exa?.monthlyLimit) ? saved.exa.monthlyLimit : EXA_MONTHLY_LIMIT,
    };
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
  state.activeProvider = provider;
  state.profiles[provider] = { ...state.profiles[provider], ...saved, provider, relayWebSearch: false };
  return state;
}

export function assertImageCompatibility(settings: ProviderSettings, messages: { image?: unknown }[]): void {
  if (!settings.supportsImages && messages.some((message) => message.image)) {
    throw new Error('当前模型已设为纯文字。这段对话包含图片，请切换到支持图片的模型，或新建文字对话。');
  }
}
