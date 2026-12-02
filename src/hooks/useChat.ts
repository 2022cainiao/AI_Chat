import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { cleanupOrphanImages, removeImage } from '../services/images';
import { requestCompletion, validateSettings } from '../services/openai';
import { loadConversation, loadHistory, loadHistoryImageAttachments, loadSettings, removeConversation as removeStoredConversation, saveConversation, saveHistory, saveSettings, secureStorageAvailable } from '../services/storage';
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
  const historyWritable = useRef(true);
  const dirty = useRef(false);
  const conversationDirty = useRef(false);
  const historyRevision = useRef(0);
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
        ? { id: next.id, title: next.title, updatedAt: next.updatedAt, messageCount: next.messages.length }
        : item)
      : [{ id: next.id, title: next.title, updatedAt: next.updatedAt, messageCount: next.messages.length }, ...previous.conversations];
    const updated = { ...previous, activeId: next.id, conversations: index };
    latestHistory.current = updated;
    historyRevision.current += 1;
    dirty.current = true;
    setHistory(updated);
  }, []);

  const updateHistory = useCallback((update: (value: ChatHistory) => ChatHistory) => {
    if (!historyWritable.current) return;
    const next = update(latestHistory.current);
    latestHistory.current = next;
    historyRevision.current += 1;
    dirty.current = true;
    setHistory(next);
  }, []);

  async function persistHistory(snapshot: ChatHistory, revision: number) {
    await saveHistory(snapshot);
    if (historyRevision.current === revision) {
      dirty.current = false;
    }
  }

  useEffect(() => {
    let mounted = true;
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
        void loadHistoryImageAttachments(saved.value)
          .then(cleanupOrphanImages)
          .catch(() => undefined);
      }
    });
    return () => {
      mounted = false;
      request.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!ready || !dirty.current) {
      return;
    }
    const timer = setTimeout(() => {
      if (!dirty.current) return;
      void persistCurrentState().catch(() => setError('聊天记录保存失败，请检查手机存储空间。'));
    }, 400);
    return () => clearTimeout(timer);
  }, [history, conversation, ready]);

  async function persistCurrentState() {
    const current = latestConversation.current;
    if (current && conversationDirty.current) {
      await saveConversation(current);
      conversationDirty.current = false;
    }
    if (dirty.current) await persistHistory(latestHistory.current, historyRevision.current);
  }

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' && dirty.current) {
        void persistCurrentState().catch(() => {
          setError('聊天记录保存失败，请检查手机存储空间。');
        });
      }
    });
    return () => subscription.remove();
  }, []);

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
    if (request.current || savingProvider.current || (!content.trim() && !image)) {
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
    if (!historyWritable.current || request.current || savingProvider.current) {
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
    if (!historyWritable.current || request.current || id === latestHistory.current.activeId) return;
    try {
      await persistCurrentState();
      const selected = id ? await loadConversation(id) : null;
      if (id && !selected) throw new Error('找不到这段聊天记录。');
      latestConversation.current = selected ?? undefined;
    } catch {
      setError('切换对话失败，当前对话仍保留在屏幕上。请检查本地存储空间。');
      return;
    }
    setConversation(latestConversation.current);
    conversationDirty.current = false;
    const next = { ...latestHistory.current, activeId: id };
    latestHistory.current = next;
    historyRevision.current += 1;
    dirty.current = true;
    setHistory(next);
  }

  async function deleteConversation(id: string) {
    if (!historyWritable.current) {
      throw new Error('聊天记录无法安全读取，已暂停删除以保护旧记录。');
    }
    if (request.current) {
      return;
    }
    const currentHistory = latestHistory.current;
    const conversation = latestConversation.current?.id === id ? latestConversation.current : await loadConversation(id);
    const next: ChatHistory = {
      ...currentHistory,
      activeId: currentHistory.activeId === id ? null : currentHistory.activeId,
      conversations: currentHistory.conversations.filter((item) => item.id !== id),
    };
    updateHistory(() => next);
    await persistHistory(next, historyRevision.current);
    await removeStoredConversation(id);
    if (latestConversation.current?.id === id) {
      latestConversation.current = undefined;
      setConversation(undefined);
      conversationDirty.current = false;
    }
    await Promise.all(conversation?.messages.map((message) => message.image && removeImage(message.image)) ?? []);
  }

  return {
    ready, busy, error, settings, providers, history, secureStorageReady,
    conversation,
    configured: Boolean(settings.apiKey && settings.model),
    saveProvider, activateProvider, send, retry, selectConversation, deleteConversation,
    stop: () => request.current?.abort(),
    dismissError: () => setError(''),
  };
}
