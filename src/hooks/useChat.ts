import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { fetch } from 'expo/fetch';

import { cleanupOrphanImages, saveBackupImage } from '../services/images';
import { loadDrafts, persistDraft } from '../services/storage';
import { messageImages } from '../lib/attachments';
import { exportChatBackup, importChatBackup } from '../services/backup';
import { fetchProviderModels, requestCompletion, requestSearchDecision, validateSettings } from '../services/openai';
import { deleteStoredConversations, findReferencedHistoryImages, loadConversation, loadExaUsage, loadHistory, loadSettings, recordExaSearch, renameStoredConversation, saveActiveConversation, saveConversation, saveHistory, saveRestoredConversations, saveSettings, secureStorageAvailable } from '../services/storage';
import { MAX_BACKUP_BYTES, planBackupImport, restoreConversationImages, selectBackupConversations } from '../lib/backup-format';
import { BackupRecoveryError } from '../lib/backup-recovery';
import { HistoryDeletionRecoveryError } from '../lib/history-delete';
import { isProvisionalRelayReply, snapshotForSave, startReplyAutosave } from '../lib/history-autosave';
import type { DeferredRelayReply } from '../lib/history-autosave';
import { HistoryRenameRecoveryError } from '../lib/history-rename';
import { searchHistoryMessages } from '../lib/history-search';
import { assertImageCompatibility, createProviderState, getConversationModel, providerExaSettings, removeProviderKey, renameProviderKey, resolveProviderKey, sameRequestKey, saveProviderKey, selectProviderKey, setFavoriteModel, storedApiKeys, withProviderKey } from '../lib/providers';
import type { ProviderConfig, SearchConfigChange } from '../lib/providers';
import { chatRoute } from '../lib/chat-route';
import type { ChatRoute } from '../lib/chat-route';
import { forkLink, forkQuestion, VERIFICATION_GUIDANCE } from '../lib/chat-turns';
import type { Reask } from '../lib/chat-turns';
import { removeChatDrafts, saveChatDraft } from '../lib/chat-drafts';
import type { ChatDraft, ChatDraftStore } from '../lib/chat-drafts';
import { prepareContext } from '../lib/context';
import { refreshConversationMemory } from '../lib/memory';
import { QUESTION_MODES } from '../lib/question-modes';
import { assertWebSearchAvailable, getWebSearchEndpoint, limitWebSearchInput, verificationQuery } from '../lib/web-search';
import { researchWithDelegate } from '../lib/delegated-research';
import { resolveReplySearch, searchRetryFailure } from '../lib/search-intent';
import type { ReplySearch } from '../lib/search-intent';
import { exaEvidenceBudget, makeExaQuery } from '../lib/exa-search';
import { researchWithExa } from '../lib/exa-research';
import type { ExaProgress } from '../lib/exa-research';
import { assertExaBudget, exaUsageCount, EXA_MONTHLY_LIMIT, isExaMonthlyLimit } from '../lib/exa-usage';
import type { ExaUsage } from '../lib/exa-usage';
import { createId } from '../types';
import { usageEntry } from '../lib/api-usage';
import { recordApiUsage } from '../services/storage';
import { redactSecrets } from '../lib/redact-secrets';
import type { ChatHistory, ChatMessage, Conversation, ConversationMemory, ModelSelection, ProviderId, ProviderKey, ProviderState, ReplyRetryMode, SearchOverride, SearchPreference, SearchSource, WebSearch, WebSearchChannel } from '../types';

const EMPTY_HISTORY: ChatHistory = { version: 2, activeId: null, conversations: [] };
const STREAM_UPDATE_MS = 50;
const EXA_EVIDENCE_TTL_MS = 5 * 60_000;

type ExaEvidence = Extract<Awaited<ReturnType<typeof researchWithExa>>, { evidence: string }>;
type SearchEvidence = {
  result: Pick<ExaEvidence, 'evidence' | 'citations'> & Partial<Pick<ExaEvidence, 'unverifiedChecks' | 'pageRead'>> & Pick<WebSearch, 'coverage'>;
  channel: WebSearchChannel;
};
type RetryEvidence = SearchEvidence & {
  expiresAt: number;
  conversationId: string;
  replyId: string;
  profile: ProviderState['profiles'][ProviderId];
  exa: ProviderState['exaByProvider'][ProviderId];
  model: string;
  key?: ProviderKey;
  delegateKey?: ProviderKey;
  source: SearchSource;
};

export function useChat() {
  const [providers, setProviders] = useState(createProviderState);
  const latestProviders = useRef(providers);
  const providersReadable = useRef(false);
  const [conversation, setConversation] = useState<Conversation | undefined>();
  const [draftModel, setDraftModel] = useState<ModelSelection>();
  const rememberedModel = conversation ? getConversationModel(conversation) : draftModel;
  const route = chatRoute(providers, rememberedModel);
  const { provider, profile, key, keyId, settings, exa, searchSource, searchChannel } = route;
  const [exaUsage, setExaUsage] = useState<ExaUsage | null>(null);
  const searchPreference = key?.searchPreference;
  const [history, setHistory] = useState<ChatHistory>(EMPTY_HISTORY);
  const [ready, setReady] = useState(false);
  const [secureStorageReady, setSecureStorageReady] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [retryEvidence, setRetryEvidence] = useState<RetryEvidence>();
  const [lastSearch, setLastSearch] = useState<{ conversationId: string; replyId: string; model: ModelSelection; source: SearchSource }>();
  const retryRoute = lastSearch && lastSearch.conversationId === conversation?.id &&
    lastSearch.replyId === conversation.messages.at(-1)?.id && lastSearch.model.keyId === keyId &&
    lastSearch.model.model === settings.model && lastSearch.model.provider === provider
    ? chatRoute(providers, rememberedModel, lastSearch.source) : route;
  const [exaProgress, setExaProgress] = useState<(ExaProgress & { replyId: string; conversationId: string })>();
  const [retainedReplyId, setRetainedReplyId] = useState<string>();
  const [activeReply, setActiveReply] = useState<{ id: string; startedAt: number; channel?: WebSearchChannel; searching?: boolean }>();
  const request = useRef<AbortController | null>(null);
  const deferredRelay = useRef<DeferredRelayReply | undefined>(undefined);
  const flushStream = useRef<(() => void) | null>(null);
  const savingProvider = useRef(false);
  const historyOperation = useRef(false);
  const saveAfterHistoryOperation = useRef(false);
  const historyWritable = useRef(true);
  const dirty = useRef(false);
  const unpublishedId = useRef<string | null>(null);
  const historyRevision = useRef(0);
  const pendingSave = useRef<Promise<void>>(Promise.resolve());
  const latestHistory = useRef(history);
  const latestConversation = useRef<Conversation | undefined>(undefined);
  const drafts = useRef<ChatDraftStore>(new Map());
  const blockedDrafts = useRef<Set<string | null> | undefined>(undefined);
  const draftTimers = useRef(new Map<string | null, ReturnType<typeof setTimeout>>());
  const submittedDrafts = useRef(new Map<string | null, string>());
  const unsavedDrafts = useRef(new Set<string | null>());

  function flushDraft(id: string | null) {
    clearTimeout(draftTimers.current.get(id));
    draftTimers.current.delete(id);
    if (!blockedDrafts.current || blockedDrafts.current.has(id)) return;
    const snapshot = drafts.current.get(id);
    unsavedDrafts.current.delete(id);
    return persistDraft(id, snapshot).catch(() => {
      if (drafts.current.get(id) !== snapshot || submittedDrafts.current.has(id)) return;
      if (id !== null && !latestHistory.current.conversations.some((item) => item.id === id)) return;
      unsavedDrafts.current.add(id);
      setError('草稿保存失败，请检查本机存储。');
    });
  }

  function flushDrafts() {
    for (const id of new Set([...draftTimers.current.keys(), ...unsavedDrafts.current])) void flushDraft(id);
  }

  function changeDraft(id: string | null, draft: ChatDraft) {
    if (id !== null && !latestHistory.current.conversations.some((item) => item.id === id)) return;
    submittedDrafts.current.delete(id);
    const previous = drafts.current.get(id);
    saveChatDraft(drafts.current, id, id === null ? { ...draft, modelSelection: draftModel } : draft);
    clearTimeout(draftTimers.current.get(id));
    if (!drafts.current.has(id) || previous?.image !== draft.image || previous?.file !== draft.file ||
        previous?.additionalImages !== draft.additionalImages) {
      void flushDraft(id);
    } else {
      draftTimers.current.set(id, setTimeout(() => flushDraft(id), 300));
    }
  }

  const updateConversation = useCallback((update: (value: Conversation | undefined) => Conversation | undefined) => {
    if (!historyWritable.current) return;
    const current = latestConversation.current;
    const next = update(current);
    if (next === current) return;
    latestConversation.current = next;
    setConversation(next);
    if (!next) return;
    historyRevision.current += 1;
    dirty.current = true;
    // The first and last updates publish the summary. Token deltas only change the body.
    if (current?.messages.at(-1)?.status === 'streaming' && next.messages.at(-1)?.status === 'streaming') return;
    const previous = latestHistory.current;
    const index = previous.conversations.some((item) => item.id === next.id)
      ? previous.conversations.map((item) => item.id === next.id
        ? { ...item, title: next.title, updatedAt: next.updatedAt, messageCount: next.messages.length }
        : item)
      : [{ id: next.id, title: next.title, updatedAt: next.updatedAt, messageCount: next.messages.length, fork: next.fork }, ...previous.conversations];
    const updated = { ...previous, activeId: next.id, conversations: index };
    latestHistory.current = updated;
    setHistory(updated);
  }, []);

  useEffect(() => {
    let mounted = true;
    let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
    void loadExaUsage().then((usage) => { if (mounted) setExaUsage(usage); }).catch(() => undefined);
    const startup = [loadSettings(), loadHistory(), secureStorageAvailable()] as const;
    Promise.allSettled(startup).then(async ([config, saved, secureStorage]) => {
      if (!mounted) {
        return;
      }
      if (config.status === 'fulfilled') {
        latestProviders.current = config.value;
        providersReadable.current = true;
        setProviders(config.value);
      }
      if (secureStorage.status === 'fulfilled') {
        setSecureStorageReady(secureStorage.value);
      }
      if (saved.status === 'fulfilled') {
        historyWritable.current = true;
        latestHistory.current = saved.value;
        setHistory(saved.value);
        try {
          const result = await loadDrafts(saved.value);
          if (!mounted) return;
          drafts.current = result.drafts;
          setDraftModel(result.drafts.get(null)?.modelSelection);
          blockedDrafts.current = result.failed;
          if (result.failed.size) setError('部分草稿无法读取，已暂停保存对应草稿。');
        } catch {
          setError('草稿读取失败，本次仅在内存中保留草稿。');
        }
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
        setError('已有 API 配置读取失败，请重启后重试。');
      }
      if (!mounted) return;
      setReady(true);
      if (saved.status === 'fulfilled' && historyWritable.current && blockedDrafts.current?.size === 0) {
        cleanupTimer = setTimeout(() => {
          void cleanupOrphanImages(async (candidates) => {
            if (!mounted || !historyWritable.current || historyOperation.current) return candidates;
            const revision = historyRevision.current;
            const activeImages = new Set(latestConversation.current?.messages.flatMap(messageImages).map(({ uri }) => uri));
            for (const draft of drafts.current.values()) {
              for (const image of messageImages(draft)) activeImages.add(image.uri);
            }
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
      flushDrafts();
      clearTimeout(cleanupTimer);
      request.current?.abort();
    };
  }, []);

  function persistCurrentState() {
    const save = pendingSave.current.catch(() => undefined).then(async () => {
      if (!historyWritable.current || !dirty.current) return;
      const snapshot = latestHistory.current;
      const revision = historyRevision.current;
      const current = latestConversation.current;
      if (current) {
        await saveActiveConversation(snapshotForSave(current, deferredRelay.current), snapshot, unpublishedId.current === current.id);
        if (unpublishedId.current === current.id) unpublishedId.current = null;
        // A later checkpoint can still finish the handoff after an initial write failure.
        for (const [id, messageId] of submittedDrafts.current) {
          if (!current.messages.some((message) => message.id === messageId)) continue;
          submittedDrafts.current.delete(id);
          void flushDraft(id);
        }
      } else {
        await saveHistory(snapshot);
      }
      if (historyRevision.current === revision) dirty.current = false;
    });
    pendingSave.current = save;
    return save;
  }

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        flushStream.current?.();
        flushDrafts();
      }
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

  useEffect(() => {
    if (!retryEvidence) return;
    const timer = setTimeout(() => {
      setRetryEvidence((current) => current === retryEvidence ? undefined : current);
    }, Math.max(0, retryEvidence.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [retryEvidence]);

  function reusableEvidence(current: Conversation | undefined) {
    if (retryEvidence && current?.id === retryEvidence.conversationId && current.messages.at(-1)?.id === retryEvidence.replyId &&
        retryEvidence.profile === profile && retryEvidence.exa === exa && retryEvidence.model === settings.model && sameRequestKey(retryEvidence.key, key) &&
        sameRequestKey(retryEvidence.delegateKey, typeof retryEvidence.source === 'object'
          ? resolveProviderKey(providers, retryEvidence.source.provider, retryEvidence.source.keyId) : undefined) &&
        retryEvidence.expiresAt > Date.now()) return retryEvidence;
    return undefined;
  }

  function finishHistoryOperation() {
    historyOperation.current = false;
    if (!saveAfterHistoryOperation.current) return;
    saveAfterHistoryOperation.current = false;
    if (dirty.current && historyWritable.current) {
      void persistCurrentState().catch(() => setError('聊天记录保存失败，请检查手机存储空间。'));
    }
  }

  async function persistProviders(update: (state: ProviderState) => ProviderState, options?: { preserveSearch: boolean }) {
    if (!providersReadable.current) throw new Error('无法读取已有配置，请重启后重试。');
    if (request.current || savingProvider.current || historyOperation.current) {
      throw new Error('请等待当前回复或配置保存完成后再切换。');
    }
    const next = update(latestProviders.current);
    savingProvider.current = true;
    try {
      await saveSettings(next);
      latestProviders.current = next;
      if (!options?.preserveSearch) setLastSearch(undefined);
      setProviders(next);
    } finally {
      savingProvider.current = false;
    }
  }

  function providerWithKey(config: ProviderConfig, replacement: string) {
    return withProviderKey(config, latestProviders.current.profiles[config.provider], replacement);
  }

  function saveProvider(config: ProviderConfig, searchChange: SearchConfigChange) {
    return persistProviders((previous) => {
      const normalized = validateSettings(providerWithKey(config, ''), false);
      const { keys, activeId } = previous.credentials[normalized.provider];
      const { source, exa: exaChange } = searchChange;
      const savedExa = providerExaSettings(previous, normalized.provider);
      const enabled = source === 'exa';
      const apiKey = exaChange?.removeKey ? '' : exaChange?.replacement.trim() || savedExa.apiKey;
      const monthlyLimit = exaChange?.monthlyLimit ?? savedExa.monthlyLimit;
      if (!isExaMonthlyLimit(monthlyLimit)) throw new Error(`请输入 1 至 ${EXA_MONTHLY_LIMIT} 之间的整数作为 Exa 月度上限。`);
      if (!apiKey && enabled) throw new Error('请先填写 Exa API Key。');
      if (apiKey.length > 256 || /\s/.test(apiKey)) throw new Error('Exa API Key 格式无效。');
      if (typeof source === 'object') {
        const target = resolveProviderKey(previous, source.provider, source.keyId);
        if (!activeId || !target || (source.provider === normalized.provider && source.keyId === activeId) ||
            !getWebSearchEndpoint({ ...source, baseUrl: target.baseUrl, relayWebSearch: target.relayWebSearch })) {
          throw new Error('请选择另一条支持联网的已保存 Key。');
        }
      }
      const exaSettings = { apiKey, enabled, monthlyLimit };
      return {
        ...previous,
        profiles: { ...previous.profiles, [normalized.provider]: normalized },
        credentials: { ...previous.credentials, [normalized.provider]: { activeId, keys: keys.map((key) =>
          key.id === activeId ? { ...key, model: normalized.model, baseUrl: normalized.baseUrl, relayWebSearch: normalized.relayWebSearch, exa: exaSettings, searchSource: source } : key) } },
        exaByProvider: activeId ? previous.exaByProvider : { ...previous.exaByProvider, [normalized.provider]: exaSettings },
      };
    });
  }

  function storeProviderKey(config: ProviderConfig, label: string, apiKey: string, replaceId?: string) {
    return persistProviders((previous) => saveProviderKey(previous, config, { id: replaceId ?? createId(), label, apiKey }, replaceId !== undefined));
  }

  function changeProviderKeyLabel(provider: ProviderId, id: string, label: string) {
    return persistProviders((previous) => renameProviderKey(previous, provider, id, label), { preserveSearch: true });
  }

  function favoriteModel(selection: ModelSelection, favorite: boolean) {
    return persistProviders((state) => setFavoriteModel(state, selection, favorite), { preserveSearch: true });
  }

  function activateProviderKey(provider: ProviderId, id: string) {
    return persistProviders((previous) => selectProviderKey(previous, provider, id));
  }

  function deleteProviderKey(provider: ProviderId, id: string) {
    return persistProviders((previous) => removeProviderKey(previous, provider, id));
  }

  function configuredKeys() {
    return storedApiKeys(latestProviders.current);
  }

  function trackUsage(target: Pick<typeof settings, 'provider' | 'model' | 'apiKey'>) {
    const keys = [...configuredKeys(), target.apiKey];
    return (usage: unknown) => {
      const entry = usageEntry(target.provider, target.model, usage, keys);
      void recordApiUsage(entry).catch(() => setError('本次模型用量保存失败，请检查本机存储。'));
    };
  }

  function testProviderConnection(config: ProviderConfig, replacement: string, signal: AbortSignal) {
    const target = providerWithKey(config, replacement);
    return requestCompletion({
      settings: target, onUsage: trackUsage(target),
      messages: [{ id: 'connection-test', role: 'user', content: '请仅回复 OK。', status: 'complete' }],
      signal, stream: false, onDelta: () => undefined,
    });
  }

  function getProviderModels(config: ProviderConfig, signal: AbortSignal) {
    return fetchProviderModels(providerWithKey(config, ''), signal, configuredKeys());
  }

  async function getChatModels(signal: AbortSignal) {
    const models = await fetchProviderModels(settings, signal, configuredKeys());
    return models.map(({ id }) => id);
  }

  async function rememberModel(selection: ModelSelection) {
    const current = latestConversation.current;
    if (!current) {
      setDraftModel(selection);
      const draft = drafts.current.get(null);
      if (draft) {
        drafts.current.set(null, { ...draft, modelSelection: selection });
        void flushDraft(null);
      }
      return;
    }
    if (!historyWritable.current) throw new Error('当前对话无法保存模型，请先恢复聊天记录。');
    if (current.modelSelection?.provider === selection.provider && current.modelSelection.model === selection.model &&
        current.modelSelection.keyId === selection.keyId) return;

    historyOperation.current = true;
    try {
      await persistCurrentState();
      const next = { ...current, modelSelection: selection };
      await saveConversation(next);
      latestConversation.current = next;
      setConversation(next);
    } catch (cause) {
      throw new Error('当前对话的模型保存失败，请重试。', { cause });
    } finally {
      finishHistoryOperation();
    }
  }

  async function activateModel(selection: ModelSelection) {
    if (request.current || savingProvider.current || historyOperation.current) {
      throw new Error('请等待当前回复或保存完成后再切换。');
    }
    const state = latestProviders.current;
    const selectedKey = resolveProviderKey(state, selection.provider, selection.keyId);
    if (!selectedKey) throw new Error('找不到这条 API Key，请重新选择。');
    const { provider, model } = validateSettings({
      ...state.profiles[selection.provider], model: selection.model,
      apiKey: selectedKey.apiKey, baseUrl: selectedKey.baseUrl, relayWebSearch: selectedKey.relayWebSearch,
    });
    await rememberModel({ provider, model, keyId: selectedKey.id });
  }

  async function generateReply(
    conversationId: string,
    messages: ChatMessage[],
    existingMemory: ConversationMemory | undefined,
    prepared: ReturnType<typeof prepareReply>,
    previousReply?: ChatMessage,
  ) {
    const { context: preparedContext, webSearch, searchFallback, exaPlan, reuse, attempt } = prepared;
    const { settings, profile, exa, key, keyId, nativeSearch, delegatedSearch, delegateKey, delegateSettings, selection } = attempt;
    const startedAt = Date.now();
    const onUsage = trackUsage(settings);
    const verification = messages.at(-1)?.verification;
    const elapsed = () => Math.max(0, Date.now() - startedAt);
    let researchMs: number | undefined;
    const previousEvidence = previousReply ? reusableEvidence(latestConversation.current) : undefined;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    setRetryEvidence(undefined);
    setExaProgress(undefined);
    let searchResult: WebSearch | undefined = searchFallback ?? (webSearch !== 'off' || reuse ? { status: 'pending' } : undefined);
    const reply: ChatMessage = {
      id: previousReply?.id ?? createId(), role: 'assistant', content: '', status: 'streaming',
      provider: settings.provider, model: settings.model,
    };
    const retainedReply = previousReply?.content.trim() ? previousReply : undefined;
    if (webSearch !== 'off' || searchFallback || reuse) {
      setLastSearch({ conversationId, replyId: reply.id, source: attempt.searchSource,
        model: { provider: settings.provider, model: settings.model, keyId } });
    } else if (!previousReply) setLastSearch(undefined);
    setActiveReply({ id: reply.id, startedAt, channel: webSearch === 'off' ? undefined : attempt.searchChannel });
    setRetainedReplyId(retainedReply?.id);
    function updateReply(update: Partial<ChatMessage>) {
      updateConversation((current) => {
        const last = current?.messages.at(-1);
        if (current?.id !== conversationId || last?.id !== reply.id) return current;
        return {
          ...current,
          updatedAt: update.status ? Date.now() : current.updatedAt,
          messages: [...messages, { ...last, ...update }],
        };
      });
    }

    updateConversation((current) => current?.id === conversationId
      ? {
        ...current,
        updatedAt: Date.now(),
        messages: [...messages, { ...(retainedReply ?? { ...reply, webSearch: searchResult }), status: 'streaming', error: undefined }],
        modelSelection: { provider: settings.provider, model: settings.model, ...(selection?.keyId ? { keyId } : {}) },
      }
      : current);
    let content = '';
    let displayedContent = '';
    let replyContext: ChatMessage['context'];
    const generatedReply = () => ({
      content, provider: reply.provider, model: reply.model, context: replyContext, webSearch: searchResult,
      researchMs, elapsedMs: Math.max(researchMs ?? 0, elapsed()),
    });
    let updateTimer: ReturnType<typeof setTimeout> | undefined;
    function flush() {
      clearTimeout(updateTimer);
      updateTimer = undefined;
      if (retainedReply || displayedContent === content || (!displayedContent && !content.trim())) return;
      displayedContent = content;
      updateReply(generatedReply());
    }
    flushStream.current = flush;
    const reportSaveFailure = () => setError('聊天记录保存失败，请检查手机存储空间。');
    const finishAutosave = startReplyAutosave(persistCurrentState, reportSaveFailure);
    let evidence: SearchEvidence | undefined = reuse;
    function rememberEvidence(value: SearchEvidence) {
      const cached = value === previousEvidence ? previousEvidence : reuse;
      setRetryEvidence({ ...value, conversationId, replyId: reply.id, profile, exa, model: settings.model,
        expiresAt: cached?.expiresAt ?? Date.now() + EXA_EVIDENCE_TTL_MS,
        key, delegateKey: cached ? cached.delegateKey : delegateKey, source: cached?.source ?? attempt.searchSource });
    }
    try {
      if (exaPlan) {
        const result = await researchWithExa({
          fetchSearch: fetch, plan: exaPlan, messages, apiKey: exa.apiKey,
          apiKeys: configuredKeys(), signal: controller.signal, inputBudgetTokens: settings.inputBudgetTokens,
          optionalSearch: webSearch === 'auto',
          onProgress: (progress) => setExaProgress({ ...progress, conversationId, replyId: reply.id }),
          decide: (instructions, input, signal) => requestSearchDecision(settings, instructions, input, signal, onUsage),
          async reserve() {
            const usage = await recordExaSearch(exa.monthlyLimit, controller.signal);
            setExaUsage(usage);
          },
        });
        researchMs = elapsed();
        setExaProgress((progress) => progress && { ...progress, phase: undefined });
        if ('clarification' in result) {
          if (retainedReply || verification) throw new Error(result.clarification);
          content = result.clarification;
          searchResult = { status: 'failed' };
          updateReply({ ...generatedReply(), status: 'complete' });
          return;
        }
        if ('skippedSearch' in result) {
          searchResult = { status: result.skipReason === 'not-needed' ? 'skipped' : 'failed' };
        } else {
          evidence = { result, channel: 'exa' };
        }
      }
      if (webSearch !== 'off' && delegatedSearch && delegateSettings && !evidence) {
        const secrets = configuredKeys();
        const searchSettings = { ...delegateSettings, autoMemory: false, outputBudgetTokens: Math.min(delegateSettings.outputBudgetTokens, 1500) };
        try {
          const budget = exaEvidenceBudget(settings.inputBudgetTokens, preparedContext.minimumInputTokens);
          const result = await researchWithDelegate({
            messages, apiKeys: secrets, budget, signal: controller.signal,
            async search({ query, instructions, timeoutMs, followUp }) {
              const activity = { kind: 'searching', label: followUp ? '核对清单缺项' : '查询网页资料' } as const;
              setExaProgress((progress) => ({ conversationId, replyId: reply.id, phase: 'searching',
                activities: [...(progress?.activities ?? []), { ...activity, status: 'running' }],
              }));
              let found: { content: string; webSearch: WebSearch } | undefined;
              let succeeded = false;
              try {
                await requestCompletion({
                  settings: searchSettings, onUsage: trackUsage(searchSettings),
                  messages: [{ id: 'delegated-search', role: 'user', content: query, status: 'complete', questionMode: messages.at(-1)?.questionMode }],
                  stream: false, signal: controller.signal, timeoutMs, requireSearch: followUp || webSearch === 'required',
                  instructions, onDelta() {}, onWebSearch(value) { found = value; },
                });
                succeeded = found?.webSearch.status === 'searched';
                return found;
              } finally {
                const status = controller.signal.aborted ? 'stopped' : succeeded ? 'done' : 'failed';
                setExaProgress((progress) => progress && { ...progress, phase: undefined,
                  activities: [...progress.activities.slice(0, -1), { ...activity, status }],
                });
              }
            },
          });
          if (result.status === 'searched') {
            const { channel, citations, coverage, evidence: report } = result;
            evidence = { result: { citations, coverage, evidence: report }, channel: channel ?? delegateSettings.provider };
          } else {
            searchResult = { status: result.status };
          }
        } catch (cause) {
          controller.signal.throwIfAborted();
          if (webSearch === 'required') {
            throw new Error(cause instanceof Error ? redactSecrets(cause.message, secrets) : '独立搜索失败，请重试。');
          }
          searchResult = { status: 'failed' };
        }
        researchMs = elapsed();
        if (webSearch === 'required' && !evidence) throw new Error('搜索服务未返回可用的联网资料。');
      }
      if (evidence) {
        const { citations, pageRead, coverage } = evidence.result;
        searchResult = { status: 'searched', channel: evidence.channel, citations, pageRead,
          coverage: evidence.result.unverifiedChecks?.length ? 'partial' : coverage };
      }
      if (searchResult && !retainedReply) updateReply({ webSearch: searchResult });
      let memory = existingMemory;
      if (settings.autoMemory) {
        try {
          memory = await refreshConversationMemory(settings, messages, existingMemory, controller.signal, onUsage);
          if (memory && memory !== existingMemory) {
            updateConversation((current) => current?.id === conversationId ? { ...current, memory } : current);
            await persistCurrentState().catch(() => {
              setError('记忆进度保存失败，请检查手机存储空间。本次仍会使用刚整理的记忆。');
            });
          }
        } catch {
          if (controller.signal.aborted) throw new Error('记忆更新已取消');
          setError('旧对话记忆整理失败，本次仍会使用近期消息和相关历史。');
        }
      }
      controller.signal.throwIfAborted();
      const useNativeSearch = webSearch !== 'off' && Boolean(nativeSearch) && !evidence;
      const saveRelayText = useNativeSearch && nativeSearch?.relay && (!retainedReply || isProvisionalRelayReply(retainedReply));
      await requestCompletion({
        settings,
        onUsage,
        messages,
        memory,
        preparedContext: memory === existingMemory ? preparedContext : undefined,
        exaEvidence: evidence?.channel === 'exa' ? evidence.result.evidence : undefined,
        delegatedEvidence: evidence && evidence.channel !== 'exa' ? evidence.result.evidence : undefined,
        unverifiedSearchChecks: evidence?.result.unverifiedChecks,
        requireSearch: webSearch === 'required',
        ...(evidence ? { timeoutMs: 300_000 } : {}),
        instructions: verification ? VERIFICATION_GUIDANCE : !useNativeSearch && !evidence
          ? '当前请求未附网页检索资料。对需要核实的新闻与实时事件，前文助手的说法仅用于理解指代，不能当作证据。缺乏依据时说明无法核实，勿补写姓名、日期、地点、事件细节或引用编号。可根据用户提供的材料说明已知内容。'
          : undefined,
        signal: controller.signal,
        onSearchProgress: useNativeSearch ? (searching) => {
          setActiveReply((active) => active?.id === reply.id ? { ...active, searching } : active);
        } : undefined,
        onContext(context) {
          replyContext = context;
          if (!retainedReply) updateReply({ context });
        },
        onDelta(text) {
          if (controller.signal.aborted) return;
          content += text;
          if (retainedReply) return;
          if (!displayedContent) flush();
          else if (updateTimer === undefined) updateTimer = setTimeout(flush, STREAM_UPDATE_MS);
        },
        onDeferredText: saveRelayText ? (text) => {
          if (request.current !== controller || controller.signal.aborted) return;
          const first = !deferredRelay.current;
          if (first && !text.trim()) return;
          deferredRelay.current = { conversationId, reply: { ...reply, content: text, context: replyContext } };
          historyRevision.current += 1;
          dirty.current = true;
          if (first) void persistCurrentState().catch(reportSaveFailure);
        } : undefined,
        onWebSearch: useNativeSearch ? (result) => {
          clearTimeout(updateTimer);
          updateTimer = undefined;
          content = result.content;
          searchResult = result.webSearch;
        } : undefined,
      });
      controller.signal.throwIfAborted();
      if (verification && (searchResult?.status !== 'searched' || !searchResult.citations?.length)) {
        throw new Error('本次核查缺少可追溯的网页来源，请重新联网核查。');
      }
      if (retainedReply && webSearch !== 'off') {
        const failure = searchRetryFailure(searchResult);
        if (failure) throw new Error(failure);
      }
      if (!content.trim()) throw new Error('模型没有返回可显示的文字，可以重试。');
      if (evidence) rememberEvidence(evidence);
      updateReply({ ...generatedReply(), status: 'complete' });
    } catch (cause) {
      if (researchMs === undefined && (exaPlan || (webSearch !== 'off' && delegatedSearch))) researchMs = elapsed();
      const availableEvidence = evidence ?? (previousEvidence && previousEvidence.expiresAt > Date.now() ? previousEvidence : undefined);
      if (availableEvidence) {
        rememberEvidence(availableEvidence);
      }
      const stopped = controller.signal.aborted;
      if (!stopped && searchResult?.status === 'pending') searchResult = { status: 'failed' };
      const failure = stopped ? '已停止生成，可以重试。'
        : cause instanceof Error ? cause.message : '连接失败，请检查网络和 API 配置。';
      // A failed retry can still have a newer relay fragment than the one recovered at startup.
      const keepPrevious = retainedReply && !(deferredRelay.current && content.trim());
      updateReply({
        ...(keepPrevious ? retainedReply : generatedReply()),
        status: stopped ? 'cancelled' : 'error',
        error: `${evidence && !stopped ? '已取得网页资料，生成回复失败。' : ''}${failure}${keepPrevious ? '已保留上次回复。' : ''}`,
      });
    } finally {
      clearTimeout(updateTimer);
      deferredRelay.current = undefined;
      finishAutosave();
      flushStream.current = null;
      request.current = null;
      setExaProgress((progress) => progress?.phase ? { ...progress, phase: undefined } : progress);
      setRetainedReplyId(undefined);
      setActiveReply(undefined);
      setBusy(false);
    }
  }

  function prepareReply(attempt: ChatRoute, messages: ChatMessage[], memory: ConversationMemory | undefined, requestedSearch: ReplySearch, reuse?: RetryEvidence) {
    const { settings, exaEnabled, exa, searchChannel, searchSource, nativeSearch, delegatedSearch } = attempt;
    validateSettings(settings);
    if (messages.at(-1)?.verification && !reuse && requestedSearch !== 'required') {
      throw new Error('继续核查需要联网，请调整核查重点中的联网限制。');
    }
    let webSearch = requestedSearch;
    const current = messages.at(-1);
    if (current?.file && !current.content.trim() && (exaEnabled || delegatedSearch)) {
      if (webSearch === 'required') throw new Error('请补充要联网查询的内容，或关闭联网后概括文件。');
      webSearch = 'off';
    }
    let searchFallback: WebSearch | undefined;
    const exaQuestion = webSearch !== 'off' && exaEnabled ? messages.at(-1) : undefined;
    const useNativeSearch = webSearch !== 'off' && Boolean(nativeSearch);
    if (webSearch !== 'off' && !searchChannel && searchSource !== 'current') {
      throw new Error('当前 Key 的搜索来源不可用，请在 API 配置中重新选择。');
    }
    if (!exaQuestion && !useNativeSearch && !delegatedSearch) {
      if (webSearch === 'required') assertWebSearchAvailable(settings, []);
      webSearch = 'off';
    }
    let context = prepareContext(messages, limitWebSearchInput(settings, useNativeSearch), memory, reuse?.result.evidence);
    let exaPlan: (ReturnType<typeof makeExaQuery> & { tokenBudget: number }) | undefined;
    if (exaQuestion) {
      if (webSearch === 'required' && exaUsage) assertExaBudget(exaUsageCount(exaUsage), exa.monthlyLimit);
      try {
        exaPlan = {
          ...makeExaQuery(verificationQuery(messages, configuredKeys()), configuredKeys(), exaQuestion.questionMode),
          tokenBudget: exaEvidenceBudget(settings.inputBudgetTokens, context.minimumInputTokens),
        };
      } catch (cause) {
        if (webSearch === 'required') throw cause;
        webSearch = 'off';
        searchFallback = { status: 'failed' };
      }
    }
    if (useNativeSearch) {
      try {
        assertWebSearchAvailable(settings, context.messages);
      } catch (cause) {
        if (webSearch === 'required') throw cause;
        webSearch = 'off';
        searchFallback = { status: 'failed' };
        context = prepareContext(messages, settings, memory);
      }
    }
    assertImageCompatibility(settings, context.messages);
    return { attempt, context, exaPlan, webSearch, searchFallback, reuse };
  }

  function questionSearch(attempt: ChatRoute, message: ChatMessage, preference = attempt.key?.searchPreference) {
    const enabled = preference ?? Boolean(message.questionMode && QUESTION_MODES[message.questionMode].useSearch);
    return resolveReplySearch(attempt.searchProvider, attempt.exaEnabled, message.verification ? 'required' : enabled, message.content);
  }

  function verify(replyId: string, focus: string, source: SearchSource) {
    const current = latestConversation.current;
    const index = current?.messages.findIndex(({ id }) => id === replyId) ?? -1;
    const question = current?.messages[index - 1];
    if (question?.role !== 'user' || current?.messages[index]?.role !== 'assistant') throw new Error('找不到要核查的原问答。');
    const text = focus.trim() || '核对关键事实，检查有无错误和遗漏。';
    return send({ text, mode: question.questionMode, replyToId: replyId }, { preference: 'required', source }, true);
  }

  function send({ text: content, image, additionalImages, file, mode: questionMode, replyToId }: ChatDraft, override?: SearchOverride, verification?: true): boolean {
    if (!historyWritable.current) {
      throw new Error('聊天记录无法安全读取，发送已暂停以保护旧记录。');
    }
    if (request.current || savingProvider.current || historyOperation.current || (!content.trim() && !image && !file)) {
      return false;
    }
    const attempt = override ? chatRoute(providers, rememberedModel, override.source) : route;
    const current = latestConversation.current;
    const conversationId = current?.id ?? createId();
    const message: ChatMessage = {
      id: createId(), role: 'user', content: content.trim(), image, additionalImages, file, status: 'complete', questionMode, replyToId, verification,
    };
    const messages = [...(current?.messages ?? []), message];
    const search = questionSearch(attempt, message, override?.preference);
    const prepared = prepareReply(attempt, messages, current?.memory, search);
    if (current) updateConversation(() => ({ ...current, updatedAt: Date.now(), messages }));
    else {
      unpublishedId.current = conversationId;
      updateConversation(() => ({
        id: conversationId, title: (content.trim() || file?.name || '图片问答').slice(0, 24), updatedAt: Date.now(), messages,
      }));
      setDraftModel(undefined);
    }
    if (!verification) {
      const id = current?.id ?? null;
      submittedDrafts.current.set(id, message.id);
      unsavedDrafts.current.delete(id);
      drafts.current.delete(id);
      clearTimeout(draftTimers.current.get(id));
      draftTimers.current.delete(id);
    }
    void generateReply(conversationId, messages, current?.memory, prepared);
    return true;
  }

  async function reask(options: Reask, selection?: ModelSelection) {
    if (!historyWritable.current || request.current || savingProvider.current || historyOperation.current) {
      throw new Error('暂时无法创建分支，请等待当前操作完成后重试。');
    }
    const current = latestConversation.current;
    const summary = latestHistory.current.conversations.find(({ id }) => id === current?.id);
    if (!current || !summary) throw new Error('请先打开原对话。');
    const branch = forkQuestion(current, options);
    const question = branch.messages.at(-1)!;
    const reuse = options.search === 'evidence' ? reusableEvidence(current) : undefined;
    if (options.search === 'evidence' && (!reuse || options.text !== undefined || selection || current.messages.at(-2)?.id !== question.id)) {
      throw new Error('已有网页资料已过期或问题、配置已变更，请重新搜索。');
    }
    const attempt = options.search === 'required' && !selection && current.messages.at(-2)?.id === question.id
      ? retryRoute : chatRoute(providers, selection ?? rememberedModel, reuse?.source);
    const search = reuse ? 'off' : questionSearch(attempt, question, options.search === 'required' ? 'required' : undefined);
    if (options.search === 'required' && search === 'off') throw new Error('原问题要求关闭联网，请先编辑问题。');
    const prepared = prepareReply(attempt, branch.messages, undefined, search, reuse);
    historyOperation.current = true;
    try {
      await persistCurrentState().catch((cause: unknown) => {
        throw new Error('原对话保存失败，请检查手机存储后重试。', { cause });
      });
      unpublishedId.current = branch.id;
      branch.fork = forkLink(latestHistory.current.conversations, summary.id, question.id);
      updateConversation(() => branch);
      void generateReply(branch.id, branch.messages, undefined, prepared);
    } finally {
      finishHistoryOperation();
    }
  }

  function retry(mode: ReplyRetryMode = 'ordinary') {
    if (!historyWritable.current || request.current || savingProvider.current || historyOperation.current) {
      return;
    }
    const current = latestConversation.current;
    const lastMessage = current?.messages.at(-1);
    if (current && lastMessage?.role === 'assistant' && ['error', 'cancelled'].includes(lastMessage.status)) {
      const messages = current.messages.slice(0, -1);
      const question = messages.at(-1);
      if (question?.role !== 'user') throw new Error('找不到这条回复对应的原问题，请重新发送。');
      const reuse = mode === 'evidence' ? reusableEvidence(current) : undefined;
      if (mode === 'evidence' && !reuse) throw new Error('已有网页资料已过期或配置已更改，请选择重新搜索。');
      const attempt = reuse ? chatRoute(providers, rememberedModel, reuse.source) : retryRoute;
      const search = mode === 'search' ? questionSearch(attempt, question, 'required') : 'off';
      if (mode === 'search' && search === 'off') throw new Error('原问题要求关闭联网，请先编辑问题。');
      const prepared = prepareReply(attempt, messages, current.memory, search, reuse);
      void generateReply(current.id, messages, current.memory, prepared, lastMessage);
    }
  }

  async function selectConversation(id: string | null) {
    if (!historyWritable.current || request.current || savingProvider.current || historyOperation.current || id === latestHistory.current.activeId) return false;
    historyOperation.current = true;
    flushDrafts();
    try {
      await persistCurrentState();
      const selected = id ? await loadConversation(id) : null;
      if (id && !selected) throw new Error('找不到这段聊天记录。');
      const next = { ...latestHistory.current, activeId: id };
      await saveHistory(next);
      latestConversation.current = selected ?? undefined;
      setConversation(latestConversation.current);
      latestHistory.current = next;
      historyRevision.current += 1;
      dirty.current = false;
      setHistory(next);
      return true;
    } catch {
      setError('切换对话失败，当前对话仍保留在屏幕上。请检查本地存储空间。');
      return false;
    } finally {
      finishHistoryOperation();
    }
  }

  async function deleteConversations(ids: readonly string[]) {
    if (!historyWritable.current) {
      throw new Error('聊天记录无法安全读取，已暂停删除以保护旧记录。');
    }
    if (request.current || savingProvider.current || historyOperation.current) {
      throw new Error('请等待当前回复或历史操作完成后重试。');
    }
    historyOperation.current = true;
    try {
      const selected = new Set(ids);
      flushDrafts();
      const active = latestConversation.current;
      const deletesActive = active !== undefined && selected.has(active.id);
      if (deletesActive) await pendingSave.current.catch(() => undefined);
      else await persistCurrentState().catch((cause: unknown) => {
        throw new Error('当前对话保存失败，请检查手机存储后重试。', { cause });
      });
      const { history: next, cleanupPending } = await deleteStoredConversations(latestHistory.current, selected, drafts.current, active);
      latestHistory.current = next;
      historyRevision.current += 1;
      dirty.current = false;
      setHistory(next);
      if (deletesActive) {
        unpublishedId.current = null;
        latestConversation.current = undefined;
        setConversation(undefined);
      }
      removeChatDrafts(drafts.current, ids);
      for (const id of ids) {
        blockedDrafts.current?.delete(id);
        unsavedDrafts.current.delete(id);
        submittedDrafts.current.delete(id);
      }
      return { cleanupPending };
    } catch (error) {
      if (error instanceof HistoryDeletionRecoveryError) {
        historyWritable.current = false;
        setError(error.message);
      }
      throw error;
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
    if (request.current || savingProvider.current || historyOperation.current) throw new Error('请等待当前回复或保存完成后重试。');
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
    if (request.current || savingProvider.current || historyOperation.current) throw new Error('请等待当前回复或保存完成后重试。');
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

  function exportBackup(ids: readonly string[]) {
    const apiKeys = configuredKeys();
    return runBackupOperation(() => exportChatBackup(selectBackupConversations(latestHistory.current, ids), apiKeys));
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

  async function changeSearchPreference(enabled: SearchPreference) {
    if (!key) throw new Error('请先配置聊天 Key。');
    await persistProviders((state) => {
      const credentials = state.credentials[provider];
      return { ...state, credentials: { ...state.credentials, [provider]: {
        ...credentials, keys: credentials.keys.map((entry) => entry.id === key.id ? { ...entry, searchPreference: enabled } : entry),
      } } };
    });
  }

  return {
    drafts: drafts.current, changeDraft,
    ready, busy, error, settings, providers, history, secureStorageReady,
    exa, exaUsage, exaProgress, keyId, keyLabel: key?.label, activeReply,
    selectedKeyMissing: Boolean(rememberedModel?.keyId && !key),
    searchPreference, changeSearchPreference, searchChannel, searchSource, retryChannel: retryRoute.searchChannel,
    conversation, retainedReplyId, canReuseSearchEvidence: Boolean(reusableEvidence(conversation)),
    configured: Boolean(settings.apiKey && settings.model),
    saveProvider, storeProviderKey, changeProviderKeyLabel, activateProviderKey, deleteProviderKey, testProviderConnection, getProviderModels, getChatModels, activateModel,
    send, retry, reask, verify, favoriteModel, selectConversation, deleteConversations, searchHistory, renameConversation, exportBackup, importBackup,
    stop: () => {
      request.current?.abort();
      flushStream.current?.();
    },
    dismissError: () => setError(''),
  };
}
