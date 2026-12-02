import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

import { recoverPendingBackup, writeRestoredBackup } from '../lib/backup-recovery';
import type { BackupImportItem } from '../lib/backup-format';
import { conversationKey, createHistoryWriteQueue, HISTORY_INDEX_KEY, normalizeInterruptedMessages, parseStoredConversation, readOrMigrateHistory } from '../lib/history-records';
import { recoverPendingRename, writeConversationTitle } from '../lib/history-rename';
import { restoreProviderState } from '../lib/providers';
import { createId } from '../types';
import type { ChatHistory, Conversation, ProviderState } from '../types';
import { removeBackupImages } from './images';

const SETTINGS_KEY = 'ai-chat.settings.v1';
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

const enqueueWrite = createHistoryWriteQueue();

export function loadHistory(): Promise<ChatHistory> {
  return enqueueWrite(async () => {
    const history = await readOrMigrateHistory(AsyncStorage);
    await recoverPendingBackup(AsyncStorage, history, removeBackupImages);
    await recoverPendingRename(AsyncStorage, history);
    return history;
  });
}

export async function loadConversation(id: string): Promise<Conversation | null> {
  const saved = await AsyncStorage.getItem(conversationKey(id));
  return saved === null ? null : normalizeInterruptedMessages(parseStoredConversation(JSON.parse(saved), id));
}

export async function findReferencedHistoryImages(
  history: ChatHistory, candidates: ReadonlySet<string>, activeImages: ReadonlySet<string> = new Set(),
): Promise<Set<string>> {
  const referenced = new Set([...activeImages].filter((uri) => candidates.has(uri)));
  for (const summary of history.conversations) {
    if (referenced.size === candidates.size) break;
    const conversation = await loadConversation(summary.id);
    if (!conversation) throw new Error('有历史对话记录缺失，已跳过图片清理。');
    for (const message of conversation.messages) {
      if (message.image && candidates.has(message.image.uri)) referenced.add(message.image.uri);
    }
  }
  return referenced;
}

export function saveConversation(conversation: Conversation): Promise<void> {
  const serialized = JSON.stringify(conversation);
  const key = conversationKey(conversation.id);
  return enqueueWrite(() => AsyncStorage.setItem(key, serialized));
}

function writeHistoryIndex(history: ChatHistory): Promise<void> {
  const serialized = JSON.stringify(history);
  return enqueueWrite(() => AsyncStorage.setItem(HISTORY_INDEX_KEY, serialized));
}

export function saveHistory(history: ChatHistory): Promise<void> {
  return writeHistoryIndex(history);
}

export function renameStoredConversation(history: ChatHistory, id: string, title: string): Promise<ChatHistory> {
  return enqueueWrite(() => writeConversationTitle(AsyncStorage, history, id, title));
}

export function saveRestoredConversations(
  history: ChatHistory,
  items: BackupImportItem[],
  prepareConversation: (conversation: Conversation, batchId: string) => Promise<void>,
): Promise<ChatHistory> {
  return enqueueWrite(() => writeRestoredBackup(AsyncStorage, history, items, createId(), prepareConversation, removeBackupImages));
}

export function removeConversation(id: string): Promise<void> {
  const key = conversationKey(id);
  return enqueueWrite(() => AsyncStorage.removeItem(key));
}
