import assert from 'node:assert/strict';
import test from 'node:test';

import { assertImageCompatibility, createProviderState, restoreProviderState } from '../src/lib/providers';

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
});

test('stops a text-only model from sending images', () => {
  const settings = createProviderState().profiles.openai;
  settings.supportsImages = false;
  assert.throws(() => assertImageCompatibility(settings, [{ image: { uri: 'file://image.jpg' } }]), /纯文字/);
  assert.doesNotThrow(() => assertImageCompatibility(settings, [{ image: undefined }]));
});
