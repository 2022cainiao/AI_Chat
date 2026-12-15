import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { recoverPendingBackup, writeRestoredBackup } from '../lib/backup-recovery';
import { androidHistoryStore } from '../lib/android-history';
import type { BackupImportItem } from '../lib/backup-format';
import { PENDING_CREATION_KEY, recoverPendingCreation, writeActiveConversation } from '../lib/history-autosave';
import { deleteConversationRecords, findHistoryImageReferences, recoverPendingDeletion } from '../lib/history-delete';
import { conversationKey, createHistoryWriteQueue, HISTORY_INDEX_KEY, normalizeInterruptedMessages, parseStoredConversation, readOrMigrateHistory } from '../lib/history-records';
import { recoverPendingRename, writeConversationTitle } from '../lib/history-rename';
import { readExaUsage, reserveExaSearch } from '../lib/exa-usage';
import { appendApiUsage, readApiUsage } from '../lib/api-usage';
import type { DailyUsage } from '../lib/api-usage';
import { draftStorageKey, hasDraftContent, parseDraft } from '../lib/chat-drafts';
import type { ChatDraft, ChatDraftStore } from '../lib/chat-drafts';
import { messageImages } from '../lib/attachments';
import { PROVIDERS, importLegacyProviderKey, restoreProviderState, withoutApiKeys } from '../lib/providers';
import { createId } from '../types';
import type { ChatHistory, Conversation, ProviderId, ProviderState } from '../types';
import { isDraftImage, removeBackupImages, removeImage } from './images';

const SETTINGS_KEY = 'ai-chat.settings.v1';
const SECRET_KEY = 'ai-chat.provider.v1';
const PROVIDERS_KEY = 'ai-chat.providers.v2';
const SECURE_PROVIDERS_KEY = 'ai-chat.providers.secure.v2';
const WEB_SEARCH_PREFERENCE_KEY = 'ai-chat.web-search-preference.v1';

export function secureStorageAvailable(): Promise<boolean> {
  return SecureStore.isAvailableAsync();
}

function mergeMissingApiKeys(target: ProviderState, legacy: ProviderState): ProviderState {
  for (const provider of ['openai', 'deepseek'] as const) {
    if (!target.profiles[provider].apiKey && legacy.profiles[provider].apiKey) {
      target.profiles[provider].apiKey = legacy.profiles[provider].apiKey;
      importLegacyProviderKey(target, provider, legacy.credentials[provider].keys[0]?.searchPreference);
    }
  }
  return target;
}

async function sanitizeLegacyAsyncSettings(state: ProviderState): Promise<void> {
  await AsyncStorage.setItem(PROVIDERS_KEY, JSON.stringify(withoutApiKeys(state)));
  await AsyncStorage.removeItem(SETTINGS_KEY);
}

export async function loadSettings(): Promise<ProviderState> {
  const legacyPreferences = loadLegacyWebSearchPreferences().catch(() => ({}));
  if (await SecureStore.isAvailableAsync()) {
    const secureV2 = await SecureStore.getItemAsync(SECURE_PROVIDERS_KEY);
    const secureLegacy = secureV2 ? null : await SecureStore.getItemAsync(SECRET_KEY);
    if (secureV2 || secureLegacy) {
      const state = restoreProviderState(JSON.parse(secureV2 ?? secureLegacy!), await legacyPreferences);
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
    state.exaByProvider = withoutApiKeys(state).exaByProvider;
    if (metadata || legacySettings) {
      if (legacySettings) mergeMissingApiKeys(state, restoreProviderState(JSON.parse(legacySettings), await legacyPreferences));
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
  if (Platform.OS === 'web') await sanitizeLegacyAsyncSettings(state);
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
  if (Platform.OS !== 'web') throw new Error('系统安全存储暂不可用，请解锁设备或重启后再保存配置。');
  // Web retains credentials in memory and saves only non-secret configuration.
  await AsyncStorage.setItem(PROVIDERS_KEY, JSON.stringify(withoutApiKeys(state)));
}

const enqueueWrite = createHistoryWriteQueue();
const historyStore = Platform.OS === 'android' ? androidHistoryStore(AsyncStorage) : AsyncStorage;
const enqueueExaUsage = createHistoryWriteQueue();
const enqueueApiUsage = createHistoryWriteQueue();

export async function loadDrafts(history: ChatHistory) {
  const drafts: ChatDraftStore = new Map();
  const failed = new Set<string | null>();
  const keys = new Set(await AsyncStorage.getAllKeys());
  const ids = [null, ...history.conversations.map(({ id }) => id)];
  for (const id of ids) {
    const key = draftStorageKey(id);
    if (!keys.has(key)) continue;
    try {
      const raw = await AsyncStorage.getItem(key);
      if (raw === null) continue;
      const draft = parseDraft(raw);
      if (messageImages(draft).some((image) => !isDraftImage(image))) throw new Error('草稿图片路径无效。');
      if (hasDraftContent(draft)) drafts.set(id, draft);
    } catch {
      failed.add(id);
    }
  }
  return { drafts, failed };
}

export function persistDraft(id: string | null, draft?: ChatDraft) {
  const key = draftStorageKey(id);
  const data = draft && Platform.OS === 'web' ? { ...draft, image: undefined, additionalImages: undefined } : draft;
  return enqueueWrite(() => data && hasDraftContent(data) ? AsyncStorage.setItem(key, JSON.stringify(data)) : AsyncStorage.removeItem(key));
}

export function loadApiUsage() {
  return enqueueApiUsage(() => readApiUsage(AsyncStorage));
}

export function recordApiUsage(entry: DailyUsage) {
  return enqueueApiUsage(() => appendApiUsage(AsyncStorage, entry));
}

async function loadLegacyWebSearchPreferences(): Promise<Partial<Record<ProviderId, boolean>>> {
  const legacy = await AsyncStorage.getItem(WEB_SEARCH_PREFERENCE_KEY);
  const entries = await Promise.all(PROVIDERS.map(async (provider) => {
    const value = await AsyncStorage.getItem(`${WEB_SEARCH_PREFERENCE_KEY}.${provider}`) ?? legacy;
    return [provider, value === 'true' ? true : value === 'false' ? false : undefined] as const;
  }));
  return Object.fromEntries(entries);
}

export function loadExaUsage() {
  return enqueueExaUsage(() => readExaUsage(AsyncStorage));
}

export function recordExaSearch(limit: number, signal: AbortSignal) {
  return enqueueExaUsage(() => reserveExaSearch(AsyncStorage, limit, signal));
}

export function loadHistory(): Promise<ChatHistory> {
  return enqueueWrite(async () => {
    const history = await readOrMigrateHistory(historyStore);
    await recoverPendingBackup(historyStore, history, removeBackupImages);
    await recoverPendingRename(historyStore, history);
    await recoverPendingDeletion(historyStore, history).catch(async (error) => {
      // A deleted, unpublished conversation must never be restored from its old body.
      if (await AsyncStorage.getItem(PENDING_CREATION_KEY) !== null) throw error;
    });
    return recoverPendingCreation(historyStore, history);
  });
}

export async function loadConversation(id: string): Promise<Conversation | null> {
  const saved = await historyStore.getItem(conversationKey(id));
  return saved === null ? null : normalizeInterruptedMessages(parseStoredConversation(JSON.parse(saved), id));
}

export function findReferencedHistoryImages(
  history: ChatHistory, candidates: ReadonlySet<string>, activeImages?: ReadonlySet<string>,
): Promise<Set<string>> {
  return findHistoryImageReferences(history, candidates, loadConversation, activeImages);
}

export function saveConversation(conversation: Conversation): Promise<void> {
  const serialized = JSON.stringify(conversation);
  const key = conversationKey(conversation.id);
  return enqueueWrite(() => historyStore.setItem(key, serialized));
}

export function saveActiveConversation(conversation: Conversation, history: ChatHistory, isNew: boolean): Promise<void> {
  // Android's multiSet commits all entries in one SQLite transaction.
  return enqueueWrite(() => writeActiveConversation(historyStore, conversation, history, {
    atomicBatch: Platform.OS === 'android', isNew,
  }));
}

export function saveHistory(history: ChatHistory): Promise<void> {
  const serialized = JSON.stringify(history);
  return enqueueWrite(() => AsyncStorage.setItem(HISTORY_INDEX_KEY, serialized));
}

export function renameStoredConversation(history: ChatHistory, id: string, title: string): Promise<ChatHistory> {
  return enqueueWrite(() => writeConversationTitle(historyStore, history, id, title));
}

export function saveRestoredConversations(
  history: ChatHistory,
  items: BackupImportItem[],
  prepareConversation: (conversation: Conversation, batchId: string) => Promise<void>,
): Promise<ChatHistory> {
  return enqueueWrite(() => writeRestoredBackup(historyStore, history, items, createId(), prepareConversation, removeBackupImages));
}

export function deleteStoredConversations(history: ChatHistory, ids: ReadonlySet<string>, drafts: ChatDraftStore, active?: Conversation) {
  return enqueueWrite(() => deleteConversationRecords(historyStore, history, ids, loadConversation, removeImage, active, drafts));
}
