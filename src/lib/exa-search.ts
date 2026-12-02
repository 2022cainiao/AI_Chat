import type { WebCitation } from '../types';
import { redactSecrets } from './redact-secrets';
import { containsCredential, sourceUrl } from './web-search';

const EXA_SEARCH_URL = 'https://api.exa.ai/search';
const MAX_RESULTS = 5;
const MAX_QUERY_LENGTH = 2000;
const MAX_EXCERPT_LENGTH = 400;

type SearchFetch = (url: string, init: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>;

export function makeExaQuery(text: string, apiKeys: readonly string[]): string {
  const query = redactSecrets(text, apiKeys).trim();
  if (!query || !query.replace(/\[已隐藏(?:密钥)?\]/g, '').trim()) {
    throw new Error('Exa 搜索需要文字问题。请补充要搜索的内容，或关闭联网搜索。');
  }
  if (query.length > MAX_QUERY_LENGTH) {
    throw new Error('Exa 搜索问题过长。请缩短至 2,000 字符以内，或关闭联网搜索。');
  }
  return query;
}

export function parseExaResults(payload: unknown, apiKeys: readonly string[]) {
  const results = (payload as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) throw new Error('Exa 返回了无法读取的搜索结果。');
  const citations: WebCitation[] = [];
  const evidence = [];
  const seen = new Set<string>();
  for (const result of results) {
    const url = sourceUrl(result?.url);
    if (!url || containsCredential(result.url, apiKeys) || seen.has(url.href)) continue;
    const title = (typeof result.title === 'string' && redactSecrets(result.title, apiKeys).trim() || url.hostname).slice(0, 180);
    const excerpt = Array.isArray(result.highlights)
      ? redactSecrets(result.highlights.filter((part: unknown) => typeof part === 'string').join('\n'), apiKeys).trim().slice(0, MAX_EXCERPT_LENGTH)
      : '';
    if (!excerpt) continue;
    const date = typeof result.publishedDate === 'string' ? result.publishedDate.slice(0, 10) : '';
    seen.add(url.href);
    const source = citations.length + 1;
    citations.push({ url: url.href, title: `[${source}] ${title}` });
    evidence.push({ source, title, domain: url.hostname, date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined, excerpt });
    if (citations.length === MAX_RESULTS) break;
  }
  if (!citations.length) throw new Error('Exa 没有找到可用的网页摘录，可以调整问题或改用普通回复。');
  return { citations, evidence: `\n\nApp 检索到的网页资料（JSON）\n${JSON.stringify(evidence)}` };
}

export async function requestExaSearch(
  fetchSearch: SearchFetch,
  options: { query: string; apiKey: string; apiKeys: readonly string[]; signal: AbortSignal },
) {
  const { query, apiKey, apiKeys, signal } = options;
  signal.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort);
  const timeout = setTimeout(abort, 30_000);
  try {
    let response: Awaited<ReturnType<SearchFetch>>;
    try {
      response = await fetchSearch(EXA_SEARCH_URL, {
        method: 'POST', redirect: 'error', signal: controller.signal,
        headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query, type: 'lite', numResults: MAX_RESULTS, contents: { highlights: true } }),
      });
    } catch {
      signal.throwIfAborted();
      throw new Error(controller.signal.aborted ? 'Exa 搜索超时，可以手动重试。' : '无法连接 Exa，请检查网络后重试。');
    }
    signal.throwIfAborted();
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw new Error('Exa 拒绝了请求，请检查搜索 Key 和账号权限。');
      if (response.status === 402) throw new Error('Exa 账户额度不足，请查看 Exa 账单或改用普通回复。');
      if (response.status === 429) throw new Error('Exa 搜索请求过于频繁，请稍后重试。');
      throw new Error(`Exa 搜索失败（HTTP ${response.status}），可以重试或改用普通回复。`);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      signal.throwIfAborted();
      throw new Error(controller.signal.aborted ? 'Exa 搜索超时，可以手动重试。' : 'Exa 返回了无法读取的搜索结果。');
    }
    signal.throwIfAborted();
    return parseExaResults(payload, apiKeys);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}
