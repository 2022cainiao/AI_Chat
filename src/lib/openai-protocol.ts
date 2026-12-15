import { reportedTokens } from './api-usage';
import type { UsageListener } from './api-usage';

export function buildChatCompletionsUrl(value: string): string {
  const rawUrl = value.trim();
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('请填写完整的 API 地址，例如 https://api.openai.com/v1');
  }

  if (!['https:', 'http:'].includes(url.protocol)) {
    throw new Error('API 地址需要以 https:// 或 http:// 开头。');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('请填写 API 基础地址，将密钥放在 API Key 输入框。');
  }

  const path = url.pathname.replace(/\/+$/, '');
  if (path.endsWith('/chat/completions')) {
    return `${url.origin}${path}`;
  }
  return `${url.origin}${path || '/v1'}/chat/completions`;
}

export function buildModelsUrl(value: string): string {
  const chatUrl = buildChatCompletionsUrl(value);
  return `${chatUrl.slice(0, -'/chat/completions'.length)}/models`;
}

function isDnsError(error: unknown): boolean {
  for (let depth = 0; depth < 4 && error && typeof error === 'object'; depth++) {
    const { message, code, cause } = error as { message?: unknown; code?: unknown; cause?: unknown };
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' ||
        (typeof message === 'string' && /\bUnknownHostException\b/.test(message))) return true;
    error = cause;
  }
  return false;
}

function isConnectionInterrupted(error: unknown): boolean {
  for (let depth = 0; depth < 4 && error && typeof error === 'object'; depth++) {
    const { message, code, cause } = error as { message?: unknown; code?: unknown; cause?: unknown };
    if (code === 'ECONNRESET' || code === 'ECONNREFUSED' || code === 'UND_ERR_SOCKET' ||
        (typeof message === 'string' && /\b(?:Connection reset|Failed to connect|unexpected end of stream)\b/i.test(message))) return true;
    error = cause;
  }
  return false;
}

export async function fetchModelResponse(
  fetchRequest: (url: string, init: RequestInit) => Promise<Response>,
  url: string,
  init: RequestInit & { signal: AbortSignal },
  retryTransientFailure = false,
): Promise<Response> {
  const { signal } = init;
  const request = retryTransientFailure ? { ...init, redirect: 'error' as const } : init;
  for (let canRetry = retryTransientFailure; ; canRetry = false) {
    signal.throwIfAborted();
    let response: Response | undefined;
    try {
      response = await fetchRequest(url, request);
    } catch (error) {
      signal.throwIfAborted();
      const dnsFailure = isDnsError(error);
      if (!canRetry && dnsFailure) {
        throw new Error(`暂时无法解析模型服务地址（${new URL(url).hostname}）。请检查网络或 API 地址后重试。`);
      }
      if (!canRetry || (!dnsFailure && !isConnectionInterrupted(error))) throw error;
    }
    if (response) {
      if (!canRetry || ![500, 502, 503, 504].includes(response.status) || response.headers.has('retry-after')) return response;
      void response.body?.cancel().catch(() => undefined);
    }
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', abort);
        resolve();
      }, 750);
      signal.addEventListener('abort', abort, { once: true });
    });
  }
}

export type ModelInfo = {
  id: string;
  contextWindow?: number;
  maxOutputTokens?: number;
};

function positiveLimit(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : undefined;
}

export function parseModelDetails(payload: unknown): ModelInfo[] {
  let entries: unknown = payload;
  if (payload && typeof payload === 'object' && 'data' in payload) {
    entries = payload.data;
  }
  if (!Array.isArray(entries)) {
    throw new Error('服务商返回的模型列表格式不受支持，可以手动填写模型 ID。');
  }

  const models = new Map<string, ModelInfo>();
  for (const entry of entries) {
    const id = typeof entry === 'string' ? entry : entry?.id;
    if (typeof id === 'string' && id.trim()) {
      const model = typeof entry === 'object' && entry !== null ? entry as Record<string, unknown> : {};
      const contextWindow = positiveLimit(model.context_length)
        ?? positiveLimit(model.context_window)
        ?? positiveLimit(model.max_context_length)
        ?? positiveLimit(model.max_input_tokens);
      const maxOutputTokens = positiveLimit(model.max_output_tokens)
        ?? positiveLimit(model.max_completion_tokens);
      const key = id.trim();
      const existing = models.get(key);
      if (!existing || (!existing.contextWindow && contextWindow) || (!existing.maxOutputTokens && maxOutputTokens)) {
        models.set(key, {
          id: key,
          contextWindow: existing?.contextWindow ?? contextWindow,
          maxOutputTokens: existing?.maxOutputTokens ?? maxOutputTokens,
        });
      }
    }
  }
  if (entries.length > 0 && models.size === 0) {
    throw new Error('返回的列表中没有有效的模型 ID，可以手动填写。');
  }
  return [...models.values()].sort((left, right) => left.id.localeCompare(right.id));
}

export function parseModelList(payload: unknown): string[] {
  return parseModelDetails(payload).map((model) => model.id);
}

export function readAvailableModels(payload: unknown, keys: readonly string[]): ModelInfo[] {
  const models = parseModelDetails(payload).filter(({ id }) =>
    !keys.some((key) => key && (id === key || (key.length >= 8 && id.includes(key)))));
  if (!models.length) throw new Error('没有获取到可用模型。请检查当前 Key 和模型权限，或手动填写模型 ID。');
  return models;
}

// Network reads can split an SSE event anywhere, including inside a CRLF delimiter.
export function createEventStreamParser(onData: (data: string) => void) {
  let buffer = '';

  function readEvent(event: string) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n');
    if (data) {
      onData(data);
    }
  }

  return {
    push(chunk: string) {
      buffer += chunk;
      let boundary: RegExpExecArray | null;
      while ((boundary = /\r?\n\r?\n/.exec(buffer)) !== null) {
        const event = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        readEvent(event);
      }
    },
    finish() {
      readEvent(buffer);
      buffer = '';
    },
  };
}

export function rejectsUsageOption(status: number, error?: { param?: unknown; message?: string }) {
  if (status !== 400 && status !== 422) return false;
  if (typeof error?.param === 'string' && error.param) return /^(?:stream_options(?:\.include_usage)?|include_usage)$/i.test(error.param);
  return /\b(?:stream_options|include_usage)\b/i.test(error?.message ?? '');
}

export type ChatPayload = {
  usage?: unknown;
  error?: { message?: string; param?: unknown };
  choices?: Array<{
    finish_reason?: string | null;
    delta?: { content?: string | Array<{ text?: string }> };
    message?: { content?: string | Array<{ text?: string }> };
  }>;
};

export function textContent(content: string | Array<{ text?: string }> | undefined): string {
  if (typeof content === 'string') return content;
  return content?.map((part) => part.text ?? '').join('') ?? '';
}

export async function readChatStream(body: ReadableStream<Uint8Array> | null, signal: AbortSignal,
  onDelta: (text: string) => void, onUsage?: UsageListener) {
  let receivedText = false;
  let finishReason: string | undefined;
  let hasUsage = false;
  const completed = await readEventStream(body, (data) => {
    if (data.trim() === '[DONE]') return true;
    let payload: ChatPayload;
    try {
      payload = JSON.parse(data);
    } catch (error) {
      if (finishReason) return false;
      throw error;
    }
    if (payload?.error) throw new Error(payload.error.message || '回复过程中服务商返回了错误。');
    if (reportedTokens(payload?.usage)) {
      hasUsage = true;
      onUsage?.(payload.usage);
    }
    if (finishReason) return hasUsage;
    const choice = payload.choices?.[0];
    const text = textContent(choice?.delta?.content);
    if (text) {
      receivedText = true;
      onDelta(text);
    }
    if (!choice?.finish_reason) return false;
    finishReason = choice.finish_reason;
    return hasUsage || !onUsage ? true : 'await-usage';
  });
  signal.throwIfAborted();
  if (!receivedText) throw new Error('模型没有返回文字，请确认模型可用并支持当前输入。');
  if (!completed && !finishReason) throw new Error('连接提前结束，可以重试。');
  if (finishReason === 'length') throw new Error('回复达到模型长度上限，可提高回复长度后重试。');
}

export async function readEventStream(body: ReadableStream<Uint8Array> | null, onData: (data: string) => boolean | 'await-usage'): Promise<boolean> {
  if (!body) throw new Error('当前运行环境无法读取流式回复。');
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let completed = false;
  let usageTimeout: ReturnType<typeof setTimeout> | undefined;
  const parser = createEventStreamParser((data) => {
    if (completed) return;
    const result = onData(data);
    if (result === 'await-usage') {
      // Compatible gateways may leave the stream open after the last choice.
      usageTimeout ??= setTimeout(() => {
        completed = true;
        void reader.cancel().catch(() => undefined);
      }, 1500);
    } else completed = result;
  });
  try {
    while (!completed) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (error) {
        // Once choices have finished, a broken connection only loses optional usage.
        if (usageTimeout !== undefined) return true;
        throw error;
      }
      const { value, done } = chunk;
      if (done) {
        parser.push(decoder.decode());
        parser.finish();
        break;
      }
      parser.push(decoder.decode(value, { stream: true }));
    }
    return completed;
  } finally {
    clearTimeout(usageTimeout);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
