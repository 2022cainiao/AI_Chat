import { fetch } from 'expo/fetch';

import {
  buildChatCompletionsUrl, buildModelsUrl, createEventStreamParser, parseModelDetails,
} from '../lib/openai-protocol';
import type { ModelInfo } from '../lib/openai-protocol';
import type { ChatMessage, ContextSummary, ConversationMemory, ProviderSettings } from '../types';
import { imageToDataUrl } from './images';
import { assertImageCompatibility } from '../lib/providers';
import { prepareContext } from '../lib/context';
import type { PreparedContext } from '../lib/context';

type ContentPart = { type: 'text'; text: string } | {
  type: 'image_url';
  image_url: { url: string };
};

type ApiPayload = {
  error?: { message?: string };
  choices?: Array<{
    finish_reason?: string | null;
    delta?: { content?: string | Array<{ text?: string }> };
    message?: { content?: string | Array<{ text?: string }> };
  }>;
};

function textContent(content: string | Array<{ text?: string }> | undefined): string {
  if (typeof content === 'string') {
    return content;
  }
  return content?.map((part) => part.text ?? '').join('') ?? '';
}

export function validateSettings(settings: ProviderSettings): ProviderSettings {
  const normalized = {
    ...settings,
    apiKey: settings.apiKey.trim(),
    baseUrl: settings.baseUrl.trim().replace(/\/+$/, ''),
    model: settings.model.trim(),
    inputBudgetTokens: Number.isFinite(settings.inputBudgetTokens)
      ? Math.max(2000, Math.min(256000, Math.floor(settings.inputBudgetTokens))) : 6000,
    outputBudgetTokens: Number.isFinite(settings.outputBudgetTokens)
      ? Math.max(256, Math.min(16000, Math.floor(settings.outputBudgetTokens))) : 1000,
    autoMemory: Boolean(settings.autoMemory),
  };
  buildChatCompletionsUrl(normalized.baseUrl);
  if (!normalized.apiKey || !normalized.model) {
    throw new Error('请填写 API Key 和模型 ID。');
  }
  return normalized;
}

export async function fetchProviderModels(
  settings: Pick<ProviderSettings, 'apiKey' | 'baseUrl'>,
  signal: AbortSignal,
): Promise<ModelInfo[]> {
  const url = buildModelsUrl(settings.baseUrl);
  const apiKey = settings.apiKey.trim();
  if (!apiKey) {
    throw new Error('请先填写 API Key，再获取模型列表。');
  }

  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  signal.addEventListener('abort', forwardAbort);
  if (signal.aborted) {
    controller.abort();
  }
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 30_000);

  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: controller.signal,
    });
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error(`模型接口没有返回有效 JSON（HTTP ${response.status}），可以手动填写模型 ID。`);
    }
    if (!response.ok) {
      const detail = (payload as ApiPayload | null)?.error?.message;
      throw new Error(
        `获取模型失败（HTTP ${response.status}）。${detail || '请检查地址、Key，或手动填写模型 ID。'}`,
      );
    }
    return parseModelDetails(payload);
  } catch (error) {
    if (timedOut) {
      throw new Error('获取模型列表超时，请重试，或手动填写模型 ID。');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', forwardAbort);
  }
}

export async function requestCompletion(options: {
  settings: ProviderSettings;
  messages: ChatMessage[];
  signal: AbortSignal;
  onDelta: (text: string) => void;
  onContext?: (summary: ContextSummary) => void;
  memory?: ConversationMemory;
  preparedContext?: PreparedContext;
  stream?: boolean;
}): Promise<void> {
  const { messages, signal, onDelta, stream = true } = options;
  const settings = validateSettings(options.settings);
  const context = options.preparedContext ?? prepareContext(messages, settings, options.memory);
  assertImageCompatibility(settings, context.messages);
  options.onContext?.(context.summary);
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  signal.addEventListener('abort', forwardAbort);
  if (signal.aborted) {
    controller.abort();
  }
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 180_000);

  try {
    const apiMessages = [
      ...(context.systemContext ? [{ role: 'system' as const, content: context.systemContext }] : []),
      ...await Promise.all(context.messages.map(async (message) => {
        if (!message.image) return { role: message.role, content: message.content };
        const content: ContentPart[] = [
          { type: 'text', text: message.content || '请描述这张图片。' },
          { type: 'image_url', image_url: { url: await imageToDataUrl(message.image) } },
        ];
        return { role: message.role, content };
      })),
    ];

    const response = await fetch(buildChatCompletionsUrl(settings.baseUrl), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${settings.apiKey}`,
        'Content-Type': 'application/json',
        Accept: stream ? 'text/event-stream' : 'application/json',
      },
      body: JSON.stringify({ model: settings.model, messages: apiMessages, stream, max_tokens: settings.outputBudgetTokens }),
      signal: controller.signal,
    });

    if (!response.ok) {
      let detail = '';
      try {
        const payload: ApiPayload = await response.json();
        detail = payload.error?.message ?? '';
      } catch {
        // HTML error pages from gateways should not be rendered as chat content.
      }
      throw new Error(detail || `请求失败（HTTP ${response.status}），请检查接口、Key 和模型。`);
    }

    if (!response.headers.get('content-type')?.includes('text/event-stream')) {
      const payload: ApiPayload = await response.json();
      if (payload.error) {
        throw new Error(payload.error.message || '服务商返回了错误。');
      }
      const choice = payload.choices?.[0];
      const text = textContent(choice?.message?.content);
      if (!text) {
        throw new Error('接口没有返回文字，请检查模型和 Chat Completions 协议是否匹配。');
      }
      onDelta(text);
      if (choice?.finish_reason === 'length') {
        throw new Error('回复达到模型长度上限，已保留已生成内容。可提高回复长度后重试，或发送“继续”。');
      }
      return;
    }

    if (!response.body) {
      throw new Error('当前运行环境无法读取流式回复。');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let receivedText = false;
    let completed = false;
    let finishReason: string | null | undefined;
    const parser = createEventStreamParser((data) => {
      if (data.trim() === '[DONE]') {
        completed = true;
        return;
      }
      const payload: ApiPayload = JSON.parse(data);
      if (payload.error) {
        throw new Error(payload.error.message || '回复过程中服务商返回了错误。');
      }
      const text = textContent(payload.choices?.[0]?.delta?.content);
      if (text) {
        receivedText = true;
        onDelta(text);
      }
      if (payload.choices?.[0]?.finish_reason) {
        finishReason = payload.choices[0].finish_reason;
        completed = true;
      }
    });

    try {
      while (!completed) {
        const { value, done } = await reader.read();
        if (done) {
          parser.push(decoder.decode());
          parser.finish();
          break;
        }
        parser.push(decoder.decode(value, { stream: true }));
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    if (!receivedText) {
      throw new Error('模型没有返回文字，请确认模型可用并支持当前输入。');
    }
    if (!completed) {
      throw new Error('连接提前结束，已收到的内容保留在对话中，可以重试。');
    }
    if (finishReason === 'length') {
      throw new Error('回复达到模型长度上限，已保留已生成内容。可提高回复长度后重试，或发送“继续”。');
    }
  } catch (error) {
    if (timedOut) {
      throw new Error('请求超过 3 分钟，请稍后重试或检查服务商状态。');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', forwardAbort);
  }
}
