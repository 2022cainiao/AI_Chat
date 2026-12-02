import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { cleanupOrphanImages, removeImage, saveBackupImage } from '../services/images';
import { exportChatBackup, importChatBackup } from '../services/backup';
import { requestCompletion, validateSettings } from '../services/openai';
import { findReferencedHistoryImages, loadConversation, loadHistory, loadSettings, removeConversation as removeStoredConversation, renameStoredConversation, saveConversation, saveHistory, saveRestoredConversations, saveSettings, secureStorageAvailable } from '../services/storage';
import { MAX_BACKUP_BYTES, planBackupImport, restoreConversationImages } from '../lib/backup-format';
import { BackupRecoveryError } from '../lib/backup-recovery';
import { HistoryRenameRecoveryError } from '../lib/history-rename';
import { searchHistoryMessages } from '../lib/history-search';
import { assertImageCompatibility, createProviderState } from '../lib/providers';
import { prepareContext } from '../lib/context';
import type { PreparedContext } from '../lib/context';
import { refreshConversationMemory } from '../lib/memory';
import { createId } from '../types';
import type { ChatHistory, ChatMessage, Conversation, ConversationMemory, ImageAttachment, ProviderId, ProviderSettings } from '../types';

const EMPTY_HISTORY: ChatHistory = { version: 2, activeId: null, conversations: [] };

export function useChat() {
  const [providers, setProviders] = useState(createProviderState);
  const settings = providers.profiles[providers.activeProvider];
  const [history, setHistory] = useState<ChatHistory>(EMPTY_HISTORY);
  const [conversation, setConversation] = useState<Conversation | undefined>();
  const [ready, setReady] = useState(false);
  const [secureStorageReady, setSecureStorageReady] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const savingProvider = useRef(false);
  const historyOperation = useRef(false);
  const saveAfterHistoryOperation = useRef(false);
  const historyWritable = useRef(true);
  const dirty = useRef(false);
  const conversationDirty = useRef(false);
  const historyRevision = useRef(0);
  const pendingSave = useRef<Promise<void>>(Promise.resolve());
  const latestHistory = useRef(history);
  const latestConversation = useRef<Conversation | undefined>(undefined);

  const updateConversation = useCallback((update: (value: Conversation | undefined) => Conversation | undefined) => {
    if (!historyWritable.current) return;
    const next = update(latestConversation.current);
    latestConversation.current = next;
    setConversation(next);
    if (!next) return;
    conversationDirty.current = true;
    const previous = latestHistory.current;
    const index = previous.conversations.some((item) => item.id === next.id)
      ? previous.conversations.map((item) => item.id === next.id
        ? { ...item, title: next.title, updatedAt: next.updatedAt, messageCount: next.messages.length }
        : item)
      : [{ id: next.id, title: next.title, updatedAt: next.updatedAt, messageCount: next.messages.length }, ...previous.conversations];
    const updated = { ...previous, activeId: next.id, conversations: index };
    latestHistory.current = updated;
    historyRevision.current += 1;
    dirty.current = true;
    setHistory(updated);
  }, []);

  useEffect(() => {
    let mounted = true;
    let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
    Promise.allSettled([loadSettings(), loadHistory(), secureStorageAvailable()]).then(async ([config, saved, secureStorage]) => {
      if (!mounted) {
        return;
      }
      if (config.status === 'fulfilled') {
        setProviders(config.value);
      }
      if (secureStorage.status === 'fulfilled') {
        setSecureStorageReady(secureStorage.value);
      }
      if (saved.status === 'fulfilled') {
        historyWritable.current = true;
        latestHistory.current = saved.value;
        setHistory(saved.value);
        if (saved.value.activeId) {
          try {
            const active = await loadConversation(saved.value.activeId);
            if (!active) throw new Error('找不到当前对话记录。');
            latestConversation.current = active;
            setConversation(active);
          } catch {
            historyWritable.current = false;
            setError('当前对话无法读取。为避免覆盖旧记录，已暂停聊天和历史修改。请重启应用或恢复本地数据。');
          }
        }
      }
      if (saved.status === 'rejected') {
        historyWritable.current = false;
        setError('聊天记录无法读取。为避免覆盖旧记录，已暂停发送和历史修改。请先重启应用或恢复本地数据。');
      } else if (config.status === 'rejected') {
        setError('API 配置读取失败，请检查后重新保存配置。');
      }
      if (!mounted) return;
      setReady(true);
      if (saved.status === 'fulfilled' && historyWritable.current) {
        cleanupTimer = setTimeout(() => {
          void cleanupOrphanImages(async (candidates) => {
            if (!mounted || !historyWritable.current || historyOperation.current) return candidates;
            const revision = historyRevision.current;
            const activeImages = new Set(latestConversation.current?.messages.flatMap(({ image }) => image ? [image.uri] : []));
            const retained = await findReferencedHistoryImages(latestHistory.current, candidates, activeImages);
            if (!mounted || !historyWritable.current || historyOperation.current || historyRevision.current !== revision) {
              return candidates;
            }
            return retained;
          }).catch(() => undefined);
        }, 5000);
      }
    });
    return () => {
      mounted = false;
      clearTimeout(cleanupTimer);
      request.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!ready || !dirty.current) {
      return;
    }
    const timer = setTimeout(() => {
      if (!dirty.current) return;
      if (historyOperation.current) {
        saveAfterHistoryOperation.current = true;
        return;
      }
      void persistCurrentState().catch(() => setError('聊天记录保存失败，请检查手机存储空间。'));
    }, 400);
    return () => clearTimeout(timer);
  }, [history, conversation, ready]);

  function persistCurrentState() {
    const save = pendingSave.current.catch(() => undefined).then(async () => {
      if (!historyWritable.current || !dirty.current) return;
      const snapshot = latestHistory.current;
      const revision = historyRevision.current;
      const current = latestConversation.current;
      if (current && conversationDirty.current) {
        await saveConversation(current);
        if (latestConversation.current === current) conversationDirty.current = false;
      }
      await saveHistory(snapshot);
      if (historyRevision.current === revision) dirty.current = false;
    });
    pendingSave.current = save;
    return save;
  }

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' && dirty.current) {
        if (historyOperation.current) {
          saveAfterHistoryOperation.current = true;
          return;
        }
        void persistCurrentState().catch(() => {
          setError('聊天记录保存失败，请检查手机存储空间。');
        });
      }
    });
    return () => subscription.remove();
  }, []);

  function finishHistoryOperation() {
    historyOperation.current = false;
    if (!saveAfterHistoryOperation.current) return;
    saveAfterHistoryOperation.current = false;
    if (dirty.current && historyWritable.current) {
      void persistCurrentState().catch(() => setError('聊天记录保存失败，请检查手机存储空间。'));
    }
  }

  async function saveProvider(value: ProviderSettings) {
    if (request.current || savingProvider.current) {
      throw new Error('请等待当前回复或配置保存完成后再切换。');
    }
    const normalized = validateSettings(value);
    const next = {
      ...providers,
      activeProvider: normalized.provider,
      profiles: { ...providers.profiles, [normalized.provider]: normalized },
    };
    savingProvider.current = true;
    try {
      await saveSettings(next);
      setProviders(next);
    } finally {
      savingProvider.current = false;
    }
  }

  async function activateProvider(provider: ProviderId) {
    await saveProvider(providers.profiles[provider]);
  }

  async function generateReply(
    conversationId: string,
    messages: ChatMessage[],
    existingMemory?: ConversationMemory,
    preparedContext?: PreparedContext,
  ) {
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    const reply: ChatMessage = {
      id: createId(), role: 'assistant', content: '', status: 'streaming',
      provider: settings.provider, model: settings.model,
    };
    function updateReply(update: Partial<ChatMessage>) {
      updateConversation((current) => current?.id === conversationId
        ? { ...current, updatedAt: Date.now(), messages: current.messages.map((message) => message.id === reply.id ? { ...message, ...update } : message) }
        : current);
    }

    updateConversation((current) => current?.id === conversationId
      ? { ...current, messages: [...messages, reply] }
      : current);
    let content = '';
    try {
      let memory = existingMemory;
      if (settings.autoMemory) {
        try {
          memory = await refreshConversationMemory(settings, messages, existingMemory, controller.signal);
          if (memory && memory !== existingMemory) {
            updateConversation((current) => current?.id === conversationId ? { ...current, memory } : current);
          }
        } catch {
          if (controller.signal.aborted) throw new Error('记忆更新已取消');
          setError('旧对话记忆整理失败，本次仍会使用近期消息和相关历史。');
        }
      }
      await requestCompletion({
        settings,
        messages,
        memory,
        preparedContext: memory === existingMemory ? preparedContext : undefined,
        signal: controller.signal,
        onContext: (context) => updateReply({ context }),
        onDelta(text) {
          content += text;
          updateReply({ content });
        },
      });
      updateReply({ status: 'complete' });
    } catch (cause) {
      if (controller.signal.aborted) {
        updateReply({ status: 'cancelled', error: '已停止生成，可以重试。' });
      } else {
        updateReply({
          status: 'error',
          error: cause instanceof Error ? cause.message : '连接失败，请检查网络和 API 配置。',
        });
      }
    } finally {
      request.current = null;
      setBusy(false);
    }
  }

  function send(content: string, image?: ImageAttachment): boolean {
    if (!historyWritable.current) {
      throw new Error('聊天记录无法安全读取，发送已暂停以保护旧记录。');
    }
    if (request.current || savingProvider.current || historyOperation.current || (!content.trim() && !image)) {
      return false;
    }
    validateSettings(settings);
    const current = latestConversation.current;
    const conversationId = current?.id ?? createId();
    const message: ChatMessage = {
      id: createId(), role: 'user', content: content.trim(), image, status: 'complete',
    };
    const messages = [...(current?.messages ?? []), message];
    const preparedContext = prepareContext(messages, settings, current?.memory);
    assertImageCompatibility(settings, preparedContext.messages);
    if (current) updateConversation(() => ({ ...current, updatedAt: Date.now(), messages }));
    else updateConversation(() => ({ id: conversationId, title: (content.trim() || '图片问答').slice(0, 24), updatedAt: Date.now(), messages }));
    void generateReply(conversationId, messages, current?.memory, preparedContext);
    return true;
  }

  function retry() {
    if (!historyWritable.current || request.current || savingProvider.current || historyOperation.current) {
      return;
    }
    validateSettings(settings);
    const current = latestConversation.current;
    const lastMessage = current?.messages.at(-1);
    if (current && lastMessage?.role === 'assistant' && ['error', 'cancelled'].includes(lastMessage.status)) {
      const messages = current.messages.slice(0, -1);
      const preparedContext = prepareContext(messages, settings, current.memory);
      assertImageCompatibility(settings, preparedContext.messages);
      void generateReply(current.id, messages, current.memory, preparedContext);
    }
  }

  async function selectConversation(id: string | null) {
    if (!historyWritable.current || request.current || historyOperation.current || id === latestHistory.current.activeId) return;
    historyOperation.current = true;
    try {
      await persistCurrentState();
      const selected = id ? await loadConversation(id) : null;
      if (id && !selected) throw new Error('找不到这段聊天记录。');
      const next = { ...latestHistory.current, activeId: id };
      await saveHistory(next);
      latestConversation.current = selected ?? undefined;
      setConversation(latestConversation.current);
      conversationDirty.current = false;
      latestHistory.current = next;
      historyRevision.current += 1;
      dirty.current = false;
      setHistory(next);
    } catch {
      setError('切换对话失败，当前对话仍保留在屏幕上。请检查本地存储空间。');
      return;
    } finally {
      finishHistoryOperation();
    }
  }

  async function deleteConversation(id: string) {
    if (!historyWritable.current) {
      throw new Error('聊天记录无法安全读取，已暂停删除以保护旧记录。');
    }
    if (request.current || historyOperation.current) {
      return;
    }
    historyOperation.current = true;
    try {
      if (latestHistory.current.activeId === id) await pendingSave.current.catch(() => undefined);
      else await persistCurrentState();
      const currentHistory = latestHistory.current;
      const conversation = latestConversation.current?.id === id ? latestConversation.current : await loadConversation(id);
      const next: ChatHistory = {
        ...currentHistory,
        activeId: currentHistory.activeId === id ? null : currentHistory.activeId,
        conversations: currentHistory.conversations.filter((item) => item.id !== id),
      };
      await saveHistory(next);
      latestHistory.current = next;
      historyRevision.current += 1;
      dirty.current = false;
      setHistory(next);
      if (latestConversation.current?.id === id) {
        latestConversation.current = undefined;
        setConversation(undefined);
        conversationDirty.current = false;
      }
      await removeStoredConversation(id).catch(() => setError('对话已从历史移除，手机存储暂时未能清理原记录。'));
      const images = new Map(conversation?.messages.flatMap(({ image }) => image ? [[image.uri, image] as const] : []));
      if (images.size > 0) {
        try {
          const retained = await findReferencedHistoryImages(next, new Set(images.keys()));
          for (const uri of retained) images.delete(uri);
          await Promise.allSettled([...images.values()].map(removeImage));
        } catch {
          // Preserve attachments if any remaining conversation could not be inspected.
        }
      }
    } finally {
      finishHistoryOperation();
    }
  }

  function searchHistory(query: string, signal: AbortSignal) {
    return searchHistoryMessages(latestHistory.current.conversations, query, async (id) => {
      const active = latestConversation.current;
      return active?.id === id ? active : loadConversation(id);
    }, signal);
  }

  async function renameConversation(id: string, title: string) {
    if (!historyWritable.current) throw new Error('聊天记录无法安全读取，已暂停修改标题。');
    if (request.current || historyOperation.current) throw new Error('请等待当前回复或历史操作完成后重试。');
    historyOperation.current = true;
    try {
      await persistCurrentState();
      const next = await renameStoredConversation(latestHistory.current, id, title);
      const renamed = next.conversations.find((item) => item.id === id)!;
      latestHistory.current = next;
      historyRevision.current += 1;
      setHistory(next);
      const active = latestConversation.current;
      if (active?.id === id) {
        const conversation = { ...active, title: renamed.title };
        latestConversation.current = conversation;
        setConversation(conversation);
      }
    } catch (error) {
      if (error instanceof HistoryRenameRecoveryError) {
        historyWritable.current = false;
        setError(error.message);
      }
      throw error;
    } finally {
      finishHistoryOperation();
    }
  }

  async function runBackupOperation<T>(operation: () => Promise<T>): Promise<T> {
    if (!historyWritable.current) throw new Error('聊天记录无法安全读取，已暂停备份和恢复。');
    if (request.current || historyOperation.current) throw new Error('请等待当前回复或历史操作完成后重试。');
    historyOperation.current = true;
    try {
      await persistCurrentState();
      return await operation();
    } catch (error) {
      if (error instanceof BackupRecoveryError) {
        historyWritable.current = false;
        setError(error.message);
      }
      throw error;
    } finally {
      finishHistoryOperation();
    }
  }

  function exportBackup() {
    const apiKeys = Object.values(providers.profiles).map((profile) => profile.apiKey);
    return runBackupOperation(() => exportChatBackup(latestHistory.current, apiKeys));
  }

  function importBackup() {
    return runBackupOperation(() => importChatBackup(async (backup, digest) => {
      const snapshot = latestHistory.current;
      const items = planBackupImport(snapshot, backup.conversations, digest);
      const result = { restored: items.length, skipped: backup.conversations.length - items.length };
      if (items.length === 0) return result;
      let imageIndex = 0;
      let totalImageBytes = 0;
      const next = await saveRestoredConversations(snapshot, items, (conversation, batchId) =>
        restoreConversationImages(conversation, backup.readImage, (base64, dimensions, size) => {
          totalImageBytes += size;
          if (totalImageBytes > MAX_BACKUP_BYTES) throw new Error('恢复所需的图片总大小超过 100 MB。');
          return saveBackupImage(`backup-${batchId}-${imageIndex++}`, base64, dimensions);
        }),
      );
      latestHistory.current = next;
      historyRevision.current += 1;
      dirty.current = false;
      setHistory(next);
      return result;
    }));
  }

  return {
    ready, busy, error, settings, providers, history, secureStorageReady,
    conversation,
    configured: Boolean(settings.apiKey && settings.model),
    saveProvider, activateProvider, send, retry, selectConversation, deleteConversation, searchHistory, renameConversation, exportBackup, importBackup,
    stop: () => request.current?.abort(),
    dismissError: () => setError(''),
  };
}
