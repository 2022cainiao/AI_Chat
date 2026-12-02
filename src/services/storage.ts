import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

import { restoreProviderState } from '../lib/providers';
import type { ChatHistory, Conversation, ImageAttachment, ProviderState } from '../types';

const SETTINGS_KEY = 'ai-chat.settings.v1';
const LEGACY_HISTORY_KEY = 'ai-chat.history.v1';
const HISTORY_INDEX_KEY = 'ai-chat.history.index.v2';
const CONVERSATION_KEY_PREFIX = 'ai-chat.conversation.v2.';
const SECRET_KEY = 'ai-chat.provider.v1';
const PROVIDERS_KEY = 'ai-chat.providers.v2';
const SECURE_PROVIDERS_KEY = 'ai-chat.providers.secure.v2';

export function secureStorageAvailable(): Promise<boolean> {
  return SecureStore.isAvailableAsync();
}

function withoutApiKeys(state: ProviderState): ProviderState {
  return {
    ...state,
    profiles: {
      openai: { ...state.profiles.openai, apiKey: '' },
      deepseek: { ...state.profiles.deepseek, apiKey: '' },
    },
  };
}

function mergeMissingApiKeys(target: ProviderState, legacy: ProviderState): ProviderState {
  for (const provider of ['openai', 'deepseek'] as const) {
    if (!target.profiles[provider].apiKey && legacy.profiles[provider].apiKey) {
      target.profiles[provider].apiKey = legacy.profiles[provider].apiKey;
    }
  }
  return target;
}

async function sanitizeLegacyAsyncSettings(state: ProviderState): Promise<void> {
  await AsyncStorage.setItem(PROVIDERS_KEY, JSON.stringify(withoutApiKeys(state)));
  await AsyncStorage.removeItem(SETTINGS_KEY);
}

export async function loadSettings(): Promise<ProviderState> {
  if (await SecureStore.isAvailableAsync()) {
    const secureV2 = await SecureStore.getItemAsync(SECURE_PROVIDERS_KEY);
    const secureLegacy = secureV2 ? null : await SecureStore.getItemAsync(SECRET_KEY);
    if (secureV2 || secureLegacy) {
      const state = restoreProviderState(JSON.parse(secureV2 ?? secureLegacy!));
      if (!secureV2) {
        await SecureStore.setItemAsync(SECURE_PROVIDERS_KEY, JSON.stringify(state), {
          keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
        });
      }
      await sanitizeLegacyAsyncSettings(state);
      if (secureLegacy) await SecureStore.deleteItemAsync(SECRET_KEY);
      return state;
    }

    const metadata = await AsyncStorage.getItem(PROVIDERS_KEY);
    const legacySettings = await AsyncStorage.getItem(SETTINGS_KEY);
    const state = restoreProviderState(metadata ? JSON.parse(metadata) : null);
    if (metadata || legacySettings) {
      if (legacySettings) mergeMissingApiKeys(state, restoreProviderState(JSON.parse(legacySettings)));
      await SecureStore.setItemAsync(SECURE_PROVIDERS_KEY, JSON.stringify(state), {
        keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      });
      await AsyncStorage.setItem(PROVIDERS_KEY, JSON.stringify(withoutApiKeys(state)));
      await AsyncStorage.removeItem(SETTINGS_KEY);
    }
    return state;
  }
  const metadata = await AsyncStorage.getItem(PROVIDERS_KEY)
    ?? await AsyncStorage.getItem(SETTINGS_KEY);
  const state = withoutApiKeys(restoreProviderState(metadata ? JSON.parse(metadata) : null));
  await AsyncStorage.setItem(PROVIDERS_KEY, JSON.stringify(state));
  await AsyncStorage.removeItem(SETTINGS_KEY);
  return state;
}

export async function saveSettings(state: ProviderState): Promise<void> {
  if (await SecureStore.isAvailableAsync()) {
    // Keep the key and its matching endpoint together in one atomic secure write.
    await SecureStore.setItemAsync(SECURE_PROVIDERS_KEY, JSON.stringify(state), {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
    return;
  }
  // Deliberately persist only non-secret configuration in ordinary storage.
  await AsyncStorage.setItem(PROVIDERS_KEY, JSON.stringify(withoutApiKeys(state)));
}

function normalizeConversation(conversation: Conversation): Conversation {
  return {
    ...conversation,
    messages: conversation.messages.map((message) =>
      message.status === 'streaming'
        ? { ...message, status: 'cancelled', error: '上次回复已中断，可以重试。' }
        : message,
    ),
  };
}

function summarize(conversation: Conversation) {
  return {
    id: conversation.id,
    title: conversation.title,
    updatedAt: conversation.updatedAt,
    messageCount: conversation.messages.length,
  };
}

export async function loadHistory(): Promise<ChatHistory> {
  const savedIndex = await AsyncStorage.getItem(HISTORY_INDEX_KEY);
  if (savedIndex) {
    const history: ChatHistory = JSON.parse(savedIndex);
    if (history.version !== 2 || !Array.isArray(history.conversations)) {
      throw new Error('聊天记录格式暂不支持。');
    }
    return history;
  }

  const legacySaved = await AsyncStorage.getItem(LEGACY_HISTORY_KEY);
  if (!legacySaved) return { version: 2, activeId: null, conversations: [] };

  const legacy = JSON.parse(legacySaved) as {
    version?: number;
    activeId?: string | null;
    conversations?: Conversation[];
  };
  if (legacy.version !== 1 || !Array.isArray(legacy.conversations)) {
    throw new Error('聊天记录格式暂不支持。');
  }

  const conversations = legacy.conversations.map(normalizeConversation);
  for (const conversation of conversations) await saveConversation(conversation);
  const migrated: ChatHistory = {
    version: 2,
    activeId: legacy.activeId ?? null,
    conversations: conversations.map(summarize),
  };
  await writeHistoryIndex(migrated);
  await AsyncStorage.removeItem(LEGACY_HISTORY_KEY);
  return migrated;
}

export async function loadConversation(id: string): Promise<Conversation | null> {
  const saved = await AsyncStorage.getItem(`${CONVERSATION_KEY_PREFIX}${encodeURIComponent(id)}`);
  if (!saved) return null;
  const conversation: Conversation = JSON.parse(saved);
  if (conversation.id !== id || !Array.isArray(conversation.messages)) {
    throw new Error('这段聊天记录格式异常，已停止加载以保护本地数据。');
  }
  return normalizeConversation(conversation);
}

export async function loadHistoryImageAttachments(history: ChatHistory): Promise<ImageAttachment[]> {
  const attachments: ImageAttachment[] = [];
  for (const summary of history.conversations) {
    const conversation = await loadConversation(summary.id);
    if (!conversation) throw new Error('有历史对话记录缺失，已跳过图片清理。');
    for (const message of conversation.messages) {
      if (message.image) attachments.push(message.image);
    }
  }
  return attachments;
}

let historyWrite: Promise<void> = Promise.resolve();

function enqueueWrite(operation: () => Promise<void>): Promise<void> {
  historyWrite = historyWrite.catch(() => undefined).then(operation);
  return historyWrite;
}

export function saveConversation(conversation: Conversation): Promise<void> {
  const serialized = JSON.stringify(conversation);
  const key = `${CONVERSATION_KEY_PREFIX}${encodeURIComponent(conversation.id)}`;
  return enqueueWrite(() => AsyncStorage.setItem(key, serialized));
}

function writeHistoryIndex(history: ChatHistory): Promise<void> {
  const serialized = JSON.stringify(history);
  return enqueueWrite(() => AsyncStorage.setItem(HISTORY_INDEX_KEY, serialized));
}

export function saveHistory(history: ChatHistory): Promise<void> {
  return writeHistoryIndex(history);
}

export function removeConversation(id: string): Promise<void> {
  const key = `${CONVERSATION_KEY_PREFIX}${encodeURIComponent(id)}`;
  return enqueueWrite(() => AsyncStorage.removeItem(key));
}
