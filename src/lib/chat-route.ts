import type { ModelSelection, ProviderId, ProviderState, SearchSource, WebSearchChannel } from '../types';
import { PROVIDERS, PROVIDER_NAMES, resolveProviderKey } from './providers';
import type { ProviderConfigView } from './providers';
import { getWebSearchEndpoint } from './web-search';

export function chatRoute(providers: ProviderState, selection?: ModelSelection, override?: SearchSource) {
  const provider = selection?.provider ?? providers.activeProvider;
  const profile = providers.profiles[provider];
  const key = resolveProviderKey(providers, provider, selection?.keyId);
  const keyId = selection?.keyId ?? key?.id;
  const settings = {
    ...profile, model: selection?.model ?? key?.model ?? profile.model,
    apiKey: key?.apiKey ?? '', baseUrl: key?.baseUrl ?? profile.baseUrl,
    relayWebSearch: key?.relayWebSearch ?? false,
  };
  const exa = key?.exa ?? providers.exaByProvider[provider];
  const searchSource = override ?? key?.searchSource ?? (exa.enabled ? 'exa' : 'current');
  const exaEnabled = Boolean(key && searchSource === 'exa' && exa.apiKey);
  const delegateKey = typeof searchSource === 'object' ? resolveProviderKey(providers, searchSource.provider, searchSource.keyId) : undefined;
  const delegateSettings = delegateKey && typeof searchSource === 'object'
    ? { ...providers.profiles[searchSource.provider], model: searchSource.model,
      apiKey: delegateKey.apiKey, baseUrl: delegateKey.baseUrl, relayWebSearch: delegateKey.relayWebSearch }
    : undefined;
  const nativeSearch = searchSource === 'current' ? getWebSearchEndpoint(settings) : undefined;
  const delegatedSearch = delegateSettings && getWebSearchEndpoint(delegateSettings);
  const searchProvider = delegatedSearch && delegateSettings ? delegateSettings.provider : provider;
  const searchChannel: WebSearchChannel | undefined = exaEnabled ? 'exa' : delegatedSearch ? (delegatedSearch.relay ? 'relay' : searchProvider)
    : nativeSearch ? (nativeSearch.relay ? 'relay' : provider) : undefined;
  return {
    provider, profile, key, keyId, settings, exa, exaEnabled, searchSource, delegateKey, delegateSettings,
    nativeSearch, delegatedSearch, searchProvider, searchChannel, selection,
  };
}

export type ChatRoute = ReturnType<typeof chatRoute>;
export type SearchOption = { source: SearchSource; label: string; available: boolean };

export function delegateOptions(providers: ProviderConfigView, chatProvider: ProviderId, keyId: string, selected: SearchSource, draftSource?: SearchSource) {
  const choices: SearchOption[] = [];
  for (const provider of PROVIDERS) {
    for (const entry of providers.credentials[provider].keys) {
      if (provider === chatProvider && entry.id === keyId) continue;
      const saved = entry.model ?? providers.profiles[provider].model;
      const current = typeof selected === 'object' && selected.provider === provider && selected.keyId === entry.id ? selected.model : saved;
      const models = new Set([current, saved, ...(entry.favorites ?? [])]);
      if (typeof draftSource === 'object' && draftSource.provider === provider && draftSource.keyId === entry.id) {
        models.add(draftSource.model);
      }
      for (const model of models) {
        const source = { provider, model, keyId: entry.id };
        if (getWebSearchEndpoint({ ...source, baseUrl: entry.baseUrl, relayWebSearch: entry.relayWebSearch })) {
          choices.push({ source, label: `${entry.label} · ${PROVIDER_NAMES[provider]} · ${model}`, available: true });
        }
      }
    }
  }
  return choices;
}
