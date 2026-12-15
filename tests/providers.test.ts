import assert from 'node:assert/strict';
import test from 'node:test';

import { assertImageCompatibility, createProviderState, getConversationModel, getProviderConfigView, providerExaSettings, removeProviderKey, renameProviderKey, resolveProviderKey, restoreProviderState, saveProviderKey, selectProviderKey, withoutApiKeys, withProviderKey } from '../src/lib/providers';
import { redactSecrets } from '../src/lib/redact-secrets';
import type { Conversation } from '../src/types';
import { modelChoices, replacementConfig, sameRequestKey, setFavoriteModel } from '../src/lib/providers';
import { chatRoute, delegateOptions } from '../src/lib/chat-route';

test('keeps each Key default and favorites separate, with saved conversations taking precedence', () => {
  const source = restoreProviderState({ model: 'old', baseUrl: 'https://api.openai.com/v1', apiKey: 'primary-secret' });
  delete source.credentials.openai.keys[0].model;
  const migrated = restoreProviderState(source);
  const alternate = saveProviderKey(migrated, { ...migrated.profiles.openai, model: 'other' },
    { id: 'other', label: '备用', apiKey: 'alternate-secret' }, false);
  const selected = selectProviderKey(alternate, 'openai', 'other');
  assert.equal(selected.profiles.openai.model, 'other');
  const favorite = { provider: 'openai', keyId: 'legacy', model: 'preferred' } as const;
  const starred = setFavoriteModel(selected, favorite, true);
  const originalKey = resolveProviderKey(selected, 'openai', 'legacy');
  assert.ok(sameRequestKey(originalKey, resolveProviderKey(starred, 'openai', 'legacy')));
  assert.deepEqual(setFavoriteModel(starred, favorite, false), selected);
  const replacement = replacementConfig(selected.profiles.openai, getProviderConfigView(starred).credentials.openai.keys[0]);
  assert.equal(replacement.model, 'old');
  const rotated = saveProviderKey(starred, replacement, { id: 'legacy', label: '', apiKey: 'rotated-secret' }, true);
  const rotatedKey = resolveProviderKey(rotated, 'openai', 'legacy');
  assert.equal(sameRequestKey(originalKey, rotatedKey), false);
  assert.equal(rotatedKey?.model, replacement.model);
  assert.deepEqual(rotatedKey?.favorites, ['preferred']);
  const saved = restoreProviderState(setFavoriteModel(setFavoriteModel(selected, favorite, true), favorite, true));
  const view = getProviderConfigView(saved);
  const options = modelChoices(view, { ...favorite, model: 'temporary' });
  assert.equal(options[0].model, 'preferred');
  assert.equal(options[0].keyId, 'legacy');
  assert.equal(options.filter((item) => item.favorite).length, 1);
  assert.deepEqual(options.filter((item) => item.keyId === 'other').map((item) => item.model), ['other']);
  assert.equal(chatRoute(saved).settings.model, 'other');
  assert.equal(chatRoute(saved, favorite).settings.model, 'preferred');
  assert.equal(selectProviderKey(saved, 'openai', 'legacy').profiles.openai.model, 'old');
  assert.deepEqual(delegateOptions(view, 'openai', 'other', 'current').map(({ source }) => source),
    [{ ...favorite, model: 'old' }, favorite]);
  assert.doesNotMatch(JSON.stringify(view), /-secret/);
  assert.throws(() => setFavoriteModel(saved, { ...favorite, model: 'alternate-secret' }, true));
  const unfavorited = setFavoriteModel(saved, favorite, false);
  assert.equal(resolveProviderKey(unfavorited, 'openai', 'legacy')?.favorites, undefined);
  const draftOptions = delegateOptions(getProviderConfigView(unfavorited), 'openai', 'other', 'current', favorite);
  assert.deepEqual(draftOptions.map(({ source }) => source), [{ ...favorite, model: 'old' }, favorite]);
  assert.deepEqual(delegateOptions(getProviderConfigView(removeProviderKey(unfavorited, 'openai', 'legacy')),
    'openai', 'other', 'current', favorite), []);
  assert.equal(modelChoices(getProviderConfigView(removeProviderKey(saved, 'openai', 'legacy')), favorite).some((item) => item.favorite), false);
});

test('restores the model from each chat independently and prefers a saved switch over past replies', () => {
  const chat: Conversation = { id: 'chat', title: '历史', updatedAt: 100, messages: [
    { id: 'first', role: 'assistant', content: '旧回复', status: 'complete', provider: 'openai', model: 'gpt-old' },
    { id: 'second', role: 'assistant', content: '较新回复', status: 'complete', provider: 'deepseek', model: 'deepseek-flash' },
    { id: 'third', role: 'assistant', content: '没有模型记录', status: 'complete' },
  ] };
  const switched = { ...chat, id: 'switched', modelSelection: { provider: 'openai' as const, model: 'gpt-new' } };
  assert.deepEqual(getConversationModel(switched), { provider: 'openai', model: 'gpt-new' });
  assert.deepEqual(getConversationModel(chat), { provider: 'deepseek', model: 'deepseek-flash' });
  assert.equal(getConversationModel({ ...chat, messages: [] }), undefined);
});

test('renames a saved key without replacing its secret, endpoint or selection', () => {
  const legacy = restoreProviderState({ apiKey: 'original-test-key', baseUrl: 'https://relay.example/v1', model: 'gpt-example' });
  const relay = { ...legacy.profiles.openai, relayWebSearch: true };
  const state = saveProviderKey(legacy, relay, { id: 'secondary', label: '备用', apiKey: 'secondary-test-key' }, false);

  const renamed = renameProviderKey(state, 'openai', 'legacy', '  官方个人  ');
  assert.deepEqual(renamed.profiles, state.profiles);
  assert.equal(renamed.activeProvider, state.activeProvider);
  assert.equal(renamed.credentials.openai.activeId, 'legacy');
  assert.deepEqual(renamed.credentials.openai.keys, [
    { ...state.credentials.openai.keys[0], label: '官方个人' }, state.credentials.openai.keys[1],
  ]);
  assert.equal(getProviderConfigView(restoreProviderState(renamed)).credentials.openai.keys[0].label, '官方个人');
  assert.throws(() => renameProviderKey(state, 'openai', 'missing', '个人'), /找不到/);
  assert.throws(() => renameProviderKey(state, 'openai', 'legacy', '  '), /请输入/);
  assert.throws(() => renameProviderKey(state, 'openai', 'legacy', 'secondary-test-key'), /好辨认/);
});

test('creates independent OpenAI and DeepSeek profiles', () => {
  const state = createProviderState();
  state.profiles.deepseek.apiKey = 'deepseek-secret';
  state.profiles.deepseek.model = 'deepseek-chat';
  state.profiles.openai.apiKey = 'openai-secret';
  state.profiles.openai.model = 'gpt-example';

  assert.equal(state.profiles.deepseek.apiKey, 'deepseek-secret');
  assert.equal(state.profiles.openai.apiKey, 'openai-secret');
  assert.equal(state.profiles.deepseek.baseUrl, 'https://api.deepseek.com/v1');
});

test('restores the original single-provider configuration without losing its custom endpoint', () => {
  const restored = restoreProviderState({
    apiKey: 'legacy-secret',
    baseUrl: 'https://proxy.example/v1',
    model: 'legacy-model',
    provider: 'deepseek',
    supportsImages: false,
  });

  assert.equal(restored.profiles.openai.baseUrl, 'https://proxy.example/v1');
  assert.equal(restored.profiles.openai.apiKey, 'legacy-secret');
  assert.equal(restored.profiles.openai.model, 'legacy-model');
  assert.equal(restored.profiles.openai.relayWebSearch, false);
  assert.equal(restored.credentials.openai.activeId, 'legacy');
  assert.equal(restored.credentials.openai.keys[0].baseUrl, 'https://proxy.example/v1');
});

test('restores relay search only when enabled in the saved OpenAI profile', () => {
  const restore = (relayWebSearch?: unknown) => restoreProviderState({
    version: 2,
    profiles: {
      openai: { baseUrl: 'https://relay.example/v1', relayWebSearch },
      deepseek: { relayWebSearch: true },
    },
  });
  assert.equal(restore().profiles.openai.relayWebSearch, false);
  assert.equal(restore('false').profiles.openai.relayWebSearch, false);
  const enabled = restore(true);
  assert.equal(enabled.profiles.deepseek.relayWebSearch, false);
  assert.equal(getProviderConfigView(enabled).profiles.openai.relayWebSearch, true);
});

test('stops a text-only model from sending images', () => {
  const settings = createProviderState().profiles.openai;
  settings.supportsImages = false;
  assert.throws(() => assertImageCompatibility(settings, [{ image: { uri: 'file://image.jpg' } }]), /纯文字/);
  assert.doesNotThrow(() => assertImageCompatibility(settings, [{ image: undefined }]));
});

test('migrates a shared Exa configuration into separate provider settings', () => {
  const old = restoreProviderState({ version: 2, profiles: createProviderState().profiles });
  const defaults = { apiKey: '', enabled: false, monthlyLimit: 2000 };
  assert.deepEqual(old.exaByProvider, { openai: defaults, deepseek: defaults });
  const shared = { apiKey: 'exa-secret', enabled: true, monthlyLimit: 800 };
  const state = restoreProviderState({ version: 2, activeProvider: 'deepseek', profiles: old.profiles, exa: shared });
  assert.equal(state.activeProvider, 'deepseek');
  assert.deepEqual(state.exaByProvider, { openai: shared, deepseek: shared });
  state.exaByProvider.deepseek.enabled = false;
  assert.equal(state.exaByProvider.openai.enabled, true);
  assert.deepEqual(restoreProviderState(JSON.parse(JSON.stringify(state))), state);
});

test('does not restore a shared Exa Key after clearing it for one provider', () => {
  const state = createProviderState();
  const shared = { apiKey: 'legacy-exa-secret', enabled: true, monthlyLimit: 600 };
  state.exaByProvider.openai = shared;
  const restored = restoreProviderState({ ...state, exa: shared });
  assert.deepEqual(restored.exaByProvider.openai, shared);
  assert.deepEqual(restored.exaByProvider.deepseek, { apiKey: '', enabled: false, monthlyLimit: 2000 });
});

test('keeps both Exa Keys out of views and plaintext metadata while preserving independent limits', () => {
  const state = createProviderState();
  state.exaByProvider.openai = { apiKey: 'openai-exa-secret', enabled: true, monthlyLimit: 800 };
  state.exaByProvider.deepseek = { apiKey: 'deepseek-exa-secret', enabled: false, monthlyLimit: 1200 };
  const view = getProviderConfigView(state);
  assert.deepEqual(view.exa, {
    openai: { hasKey: true, enabled: true, monthlyLimit: 800 },
    deepseek: { hasKey: true, enabled: false, monthlyLimit: 1200 },
  });
  assert.doesNotMatch(JSON.stringify(view), /exa-secret/);
  assert.deepEqual(withoutApiKeys(state).exaByProvider, {
    openai: { apiKey: '', enabled: false, monthlyLimit: 800 },
    deepseek: { apiKey: '', enabled: false, monthlyLimit: 1200 },
  });
});

test('keeps stored keys out of settings drafts and replaces only a supplied nonblank key', () => {
  const state = createProviderState();
  state.profiles.openai.apiKey = 'openai-secret';
  const view = getProviderConfigView(state);
  assert.deepEqual(view.hasKey, { openai: true, deepseek: false });
  assert.doesNotMatch(JSON.stringify(view), /openai-secret|apiKey/);
  const profile = state.profiles.openai;
  assert.equal(withProviderKey(view.profiles.openai, profile, '   ').apiKey, 'openai-secret');
  const differentAddress = { ...view.profiles.openai, baseUrl: 'https://relay.example/v1' };
  assert.throws(() => withProviderKey(differentAddress, profile, ''), /API 地址已更改/);
  assert.equal(withProviderKey(differentAddress, profile, '  replacement  ').apiKey, 'replacement');
});

test('migrates per-provider networking settings to existing keys and restores independent settings after switching', () => {
  const { profiles } = createProviderState();
  const exa = { apiKey: 'saved-exa-secret', enabled: true, monthlyLimit: 800 };
  const cloud = { id: 'cloud', label: '官方', apiKey: 'cloud-secret', baseUrl: profiles.openai.baseUrl, relayWebSearch: false };
  const relay = { id: 'relay', label: '中转', apiKey: 'relay-secret', baseUrl: 'https://relay.example/v1', relayWebSearch: true };
  const state = restoreProviderState({
    version: 2, profiles, exaByProvider: { openai: exa },
    credentials: { openai: { keys: [cloud, relay], activeId: cloud.id } },
  }, { openai: true });
  const [cloudKey, relayKey] = state.credentials.openai.keys;
  assert.deepEqual(cloudKey.exa, exa);
  assert.deepEqual(relayKey.exa, exa);
  assert.notEqual(cloudKey.exa, relayKey.exa);
  assert.equal(cloudKey.searchPreference, true);
  assert.equal(relayKey.searchPreference, true);

  relayKey.exa = { apiKey: '', enabled: false, monthlyLimit: 1200 };
  relayKey.searchPreference = false;
  relayKey.searchSource = { provider: 'openai', keyId: cloud.id, model: 'gpt-5.4-mini' };
  const selected = selectProviderKey(state, 'openai', relay.id);
  const restored = restoreProviderState(JSON.parse(JSON.stringify(selected)), { openai: true });
  assert.deepEqual(restored, selected);
  assert.equal(restored.profiles.openai.relayWebSearch, true);
  assert.deepEqual(providerExaSettings(restored, 'openai'), relayKey.exa);
  assert.equal(resolveProviderKey(restored, 'openai')?.searchPreference, false);
  assert.equal(resolveProviderKey(restored, 'openai', cloud.id)?.searchPreference, true);
  assert.deepEqual(getProviderConfigView(restored).credentials.openai.keys[1].searchSource, relayKey.searchSource);
  assert.equal(resolveProviderKey(restored, 'openai', cloud.id)?.searchSource, undefined);
  assert.deepEqual(providerExaSettings(selectProviderKey(restored, 'openai', cloud.id), 'openai'), exa);
  const deleted = removeProviderKey(restored, 'openai', cloud.id);
  assert.equal(resolveProviderKey(deleted, 'openai', cloud.id), undefined);
  assert.doesNotMatch(JSON.stringify(getProviderConfigView(restored)), /-secret/);
  assert.doesNotMatch(JSON.stringify(withoutApiKeys(restored)), /-secret/);
});

test('deleting a key preserves the endpoint, model, active provider and the other provider key', () => {
  const state = createProviderState();
  state.profiles.openai.apiKey = 'openai-secret';
  state.profiles.deepseek.apiKey = 'deepseek-secret';
  state.profiles.deepseek.model = 'deepseek-chat';
  const restored = restoreProviderState({ version: 2, profiles: state.profiles });
  const next = removeProviderKey(restored, 'deepseek', 'legacy');
  assert.deepEqual(next.profiles.deepseek, { ...state.profiles.deepseek, apiKey: '' });
  assert.equal(next.activeProvider, state.activeProvider);
  assert.equal(next.profiles.openai.apiKey, 'openai-secret');
  assert.equal(state.profiles.deepseek.apiKey, 'deepseek-secret');
  assert.equal(redactSecrets('Provider returned deepseek-secret', ['deepseek-secret']), 'Provider returned [已隐藏]');
});

test('switches API Keys together with their endpoint, preserves the choice on reload and hides all secrets', () => {
  const state = createProviderState();
  const { openai } = getProviderConfigView(state).profiles;
  const first = saveProviderKey(state, openai, { id: 'first', label: '个人', apiKey: 'first-test-key' }, false);
  const relay = { ...openai, baseUrl: 'https://relay.example/v1', relayWebSearch: true };
  const both = saveProviderKey(first, relay, { id: 'second', label: '备用', apiKey: 'second-test-key' }, false);
  assert.equal(both.profiles.openai.apiKey, 'first-test-key');
  const selected = selectProviderKey(both, 'openai', 'second');
  assert.equal(selected.profiles.openai.apiKey, 'second-test-key');
  assert.equal(selected.profiles.openai.baseUrl, relay.baseUrl);
  assert.equal(selected.profiles.openai.relayWebSearch, true);
  assert.equal(selected.profiles.deepseek, both.profiles.deepseek);
  assert.deepEqual(restoreProviderState(JSON.parse(JSON.stringify(selected))), selected);
  assert.doesNotMatch(JSON.stringify(getProviderConfigView(selected)), /first-test-key|second-test-key|apiKey/);
  assert.doesNotMatch(JSON.stringify(withoutApiKeys(selected)), /first-test-key|second-test-key/);

  const replaced = saveProviderKey(selected, relay, { id: 'second', label: '', apiKey: 'rotated-test-key' }, true);
  assert.equal(replaced.profiles.openai.apiKey, 'rotated-test-key');
  const removed = removeProviderKey(replaced, 'openai', 'second');
  assert.equal(removed.profiles.openai.apiKey, '');
  assert.deepEqual(removed.credentials.openai.keys.map(({ id }) => id), ['first']);
  assert.deepEqual(restoreProviderState(JSON.parse(JSON.stringify(removed))), removed);
});
