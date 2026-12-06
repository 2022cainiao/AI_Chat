import { countTokens } from 'gpt-tokenizer';
import type { WebCitation, WebSearch } from '../types';
import { usableInputBudget } from './context';
import { conflictsWithSearchScope, selectRelevantSources } from './exa-relevance';
import { localDate } from './question-modes';
import type { QuestionMode } from './question-modes';
import { redactSecrets } from './redact-secrets';
import { containsCredential, sourceUrl } from './web-search';

const EXA_API = 'https://api.exa.ai';
const CANDIDATE_COUNT = 10;
const MAX_SOURCES = 5;
const MAX_QUERY_LENGTH = 2000;
const MAX_EXCERPT_LENGTH = 1200;
const MAX_PAGE_EXCERPT_LENGTH = 1800;
export const MAX_EXA_PAGES = 2;
const MAX_EVIDENCE_TOKENS = 2400;
const EVIDENCE_HEADER = '\n\n---\n以下为 AI Chat 自动检索的网页摘录（Exa，JSON）\n';
const RECENT_QUESTION = /今天|今日|昨天|昨日|明天|本周|这周|周末|本月|最新|近期|目前|现在|刚刚|接下来|即将|\b(?:today|yesterday|tomorrow|latest|currently|recent|upcoming|(?:this|next) (?:week|month|weekend))\b/i;
const SOURCE_PREFERENCES: Record<QuestionMode, string> = {
  game: '优先找该游戏指定平台和版本的官方补丁、游戏内公告，以及注明版本的社区攻略。',
  code: '优先找指定库和版本的官方 API 文档、发行说明或项目仓库中的示例。',
  travel: '优先找目的地官方景点、票务预约和公共交通信息。',
  entertainment: '优先找主办方、场馆和官方票务的场次、日期和地点信息。',
  knowledge: '优先找相关领域的权威参考资料。',
  news: '优先找官方公告、当事方原始材料和有明确发布日期的独立报道。',
};

type SearchFetch = (url: string, init: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>;
type ExaRequest = { apiKey: string; apiKeys: readonly string[]; signal: AbortSignal };
export type ExaSource = {
  url: string; title: string; domain: string; date?: string; excerpt: string;
  pageStatus?: 'crawled' | 'cached' | 'unknown' | 'unavailable';
};
type ExaEvidenceEntry = Pick<ExaSource, 'excerpt' | 'date' | 'pageStatus'> & Partial<Pick<ExaSource, 'title' | 'domain'>> & { source: number };

export function makeExaQuery(text: string, apiKeys: readonly string[], mode?: QuestionMode, now = new Date()) {
  const question = redactSecrets(text, apiKeys).trim();
  if (!question || !question.replace(/\[已隐藏(?:密钥)?\]/g, '').trim()) {
    throw new Error('Exa 搜索需要文字问题。请补充要搜索的内容，或关闭联网搜索。');
  }
  if (question.length > MAX_QUERY_LENGTH) {
    throw new Error('Exa 搜索问题过长。请缩短至 2,000 字符以内，或关闭联网搜索。');
  }
  const dateHint = mode === 'news' || RECENT_QUESTION.test(question) ? `提问日期：${localDate(now)}。` : '';
  // Keep the original question and its explicit constraints intact.
  const hints = [mode ? SOURCE_PREFERENCES[mode] : '', dateHint].filter(Boolean).join(' ');
  const query = hints && question.length + hints.length < MAX_QUERY_LENGTH ? `${question}\n${hints}` : question;
  return { question, query };
}

export function exaEvidenceBudget(inputBudgetTokens: number, minimumInputTokens: number): number {
  const available = usableInputBudget(inputBudgetTokens);
  const budget = Math.min(MAX_EVIDENCE_TOKENS, Math.floor(available / 3), available - minimumInputTokens - 12);
  if (budget < 192) throw new Error('当前消息和引用内容留给网页资料的空间不足。请缩短消息、提高输入预算或关闭联网搜索。');
  return budget;
}

function clipExcerpt(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const clipped = text.slice(0, limit - 1);
  const sentenceEnd = Math.max(clipped.lastIndexOf('。'), clipped.lastIndexOf('. '), clipped.lastIndexOf('\n'));
  return `${(sentenceEnd >= limit * 0.7 ? clipped.slice(0, sentenceEnd + 1) : clipped.replace(/[\uD800-\uDBFF]$/, '')).trimEnd()}…`;
}

function readExcerpt(highlights: unknown, apiKeys: readonly string[], limit: number): string {
  if (!Array.isArray(highlights)) return '';
  const text = highlights.filter((part): part is string => typeof part === 'string').join('\n');
  return clipExcerpt(redactSecrets(text, apiKeys).trim(), limit);
}

function clipSupportingExcerpt(excerpt: string, limit: number, quotes: readonly string[]) {
  const clipped = clipExcerpt(excerpt, limit);
  if (quotes.every((quote) => clipped.includes(quote))) return clipped;
  const ranges = quotes.filter((quote) => quote && excerpt.includes(quote)).map((quote) => {
    const offset = excerpt.indexOf(quote);
    return { start: Math.max(0, offset - 60), end: Math.min(excerpt.length, offset + quote.length + 100) };
  }).sort((left, right) => left.start - right.start);
  if (!ranges.length) return clipped;
  const passages: typeof ranges = [];
  for (const range of ranges) {
    const previous = passages.at(-1);
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
    else passages.push({ ...range });
  }
  const focused = passages.map(({ start, end }) => `${start ? '…' : ''}${excerpt.slice(start, end)}${end < excerpt.length ? '…' : ''}`).join('\n');
  return clipExcerpt(focused, limit);
}

function sourceIdentity(href: string): string {
  const url = new URL(href);
  url.hash = '';
  for (const key of new Set(url.searchParams.keys())) {
    if (/^(?:utm_[a-z_]+|gclid|fbclid|msclkid)$/i.test(key)) url.searchParams.delete(key);
  }
  return url.href;
}

function passageIdentity(excerpt: string) {
  return excerpt.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

export function mergeExaSources(selected: ExaSource[], extra: ExaSource[]) {
  const merged = new Map(selected.map((source) => [sourceIdentity(source.url), source]));
  for (const source of extra) {
    const key = sourceIdentity(source.url);
    const previous = merged.get(key);
    if (previous) {
      if (previous.pageStatus && previous.pageStatus !== 'unavailable') continue;
      const newerPassage = passageIdentity(source.excerpt);
      if (passageIdentity(previous.excerpt).includes(newerPassage)) continue;
      // A focused search can surface a different passage on the same page.
      merged.set(key, { ...previous, excerpt: clipExcerpt(`${source.excerpt}\n${previous.excerpt}`, MAX_EXCERPT_LENGTH) });
    } else if (![...merged.values()].some(({ excerpt }) => passageIdentity(excerpt) === passageIdentity(source.excerpt))) {
      merged.set(key, source);
    }
  }
  return [...merged.values()].slice(0, CANDIDATE_COUNT);
}

export function readExaCandidates(payload: unknown, apiKeys: readonly string[], scope = '') {
  const results = (payload as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) throw new Error('Exa 返回了无法读取的搜索结果。');
  const candidates: ExaSource[] = [];
  const seen = new Set<string>();
  const seenPassages = new Set<string>();
  for (const result of results.slice(0, CANDIDATE_COUNT)) {
    const url = sourceUrl(result?.url);
    if (!url || containsCredential(result.url, apiKeys)) continue;
    const key = sourceIdentity(url.href);
    if (seen.has(key)) continue;
    const title = (typeof result.title === 'string' && redactSecrets(result.title, apiKeys).trim() || url.hostname).slice(0, 180);
    const excerpt = readExcerpt(result.highlights, apiKeys, MAX_EXCERPT_LENGTH);
    if (!excerpt || (scope && conflictsWithSearchScope(scope, title, excerpt))) continue;
    const passage = passageIdentity(excerpt);
    if (seenPassages.has(passage)) continue;
    const date = typeof result.publishedDate === 'string' ? result.publishedDate.slice(0, 10) : '';
    seen.add(key);
    seenPassages.add(passage);
    candidates.push({ url: url.href, title, domain: url.hostname, date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined, excerpt });
  }
  return candidates;
}

export function buildExaEvidence(candidates: ExaSource[], question: string, tokenBudget = MAX_EVIDENCE_TOKENS, reviewed?: ExaSource[], requestedPages = 0, supportingQuotes?: ReadonlyMap<string, readonly string[]>) {
  if (!candidates.length) throw new Error('Exa 没有找到可用的网页摘录，可以调整问题或改用普通回复。');
  const selected = (reviewed ?? selectRelevantSources(question, candidates, MAX_SOURCES)).slice(0, MAX_SOURCES).filter((entry, index, sources) => {
    const passage = passageIdentity(entry.excerpt);
    return !sources.slice(0, index).some((previous) => {
      const other = passageIdentity(previous.excerpt);
      if (passage === other) return true;
      // Only merge a long, substantially identical excerpt. A shared paragraph alone is not enough.
      return passage.length >= 120 && other.length >= passage.length && passage.length >= other.length * 0.85 && other.includes(passage);
    });
  });
  if (!selected.length) throw new Error('Exa 没有找到与问题足够相关的来源。请补充具体名称、地点、版本或日期后再试。');
  const evidence: ExaEvidenceEntry[] = [];
  const citations: WebCitation[] = [];
  const serialize = (entries: typeof evidence) => `${EVIDENCE_HEADER}${JSON.stringify(entries)}`;
  let usedTokens = countTokens(serialize(evidence));
  for (const [index, { url, title, domain, date, pageStatus, excerpt }] of selected.entries()) {
    const available = tokenBudget - usedTokens;
    const allowance = Math.min(available, Math.max(150, Math.floor(available / (selected.length - index))));
    if (allowance <= 0) break;
    const source = citations.length + 1;
    const variants = [
      { title, domain, minimumExcerpt: 75 },
      { title: clipExcerpt(title, 32), domain: domain.length <= 48 ? domain : undefined, minimumExcerpt: 48 },
      { minimumExcerpt: 24 },
    ];
    for (const { title: evidenceTitle, domain: evidenceDomain, minimumExcerpt } of variants) {
      let limit = Math.min(excerpt.length, pageStatus && pageStatus !== 'unavailable' ? MAX_PAGE_EXCERPT_LENGTH : MAX_EXCERPT_LENGTH);
      while (true) {
        const item = { source, title: evidenceTitle, domain: evidenceDomain, date, pageStatus,
          excerpt: clipSupportingExcerpt(excerpt, limit, supportingQuotes?.get(url) ?? []) };
        const nextTokens = countTokens(serialize([...evidence, item]));
        if (nextTokens - usedTokens <= allowance) {
          evidence.push(item);
          citations.push({ url, title: `[${source}] ${title}` });
          usedTokens = nextTokens;
          break;
        }
        if (limit <= minimumExcerpt) break;
        limit = Math.max(minimumExcerpt, Math.floor(limit / 2));
      }
      if (citations.length === source) break;
    }
  }
  if (!citations.length) throw new Error('输入预算不足以附上网页摘录，请提高输入预算或缩短问题。');
  const readPages = evidence.filter(({ pageStatus }) => pageStatus && pageStatus !== 'unavailable');
  const pageRead: WebSearch['pageRead'] = requestedPages === 0 ? undefined
    : readPages.length === 0 ? 'unavailable'
      : readPages.length === requestedPages && readPages.every(({ pageStatus }) => pageStatus === 'crawled') ? 'fresh' : 'limited';
  const packedExcerpts = new Map(citations.map(({ url }, index) => [url, evidence[index].excerpt]));
  return { citations, evidence: serialize(evidence), pageRead, packedExcerpts };
}

async function requestExa(
  fetchSearch: SearchFetch,
  endpoint: 'search' | 'contents',
  body: object,
  { apiKey, signal }: ExaRequest,
) {
  signal.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort);
  const timeout = setTimeout(abort, endpoint === 'search' ? 30_000 : 15_000);
  try {
    let response: Awaited<ReturnType<SearchFetch>>;
    try {
      response = await fetchSearch(`${EXA_API}/${endpoint}`, {
        method: 'POST', redirect: 'error', signal: controller.signal,
        headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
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
    return payload;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}

export async function requestExaSearch(fetchSearch: SearchFetch, options: ExaRequest & { query: string; scope?: string }) {
  const payload = await requestExa(fetchSearch, 'search', {
    query: options.query, type: 'lite', numResults: CANDIDATE_COUNT, contents: { highlights: { maxCharacters: MAX_EXCERPT_LENGTH } },
  }, options);
  return readExaCandidates(payload, options.apiKeys, options.scope);
}

function pageAddress(value: unknown, apiKeys: readonly string[]) {
  const url = sourceUrl(value);
  if (!url || url.port || !url.hostname.includes('.') || !/[a-z]$/.test(url.hostname) ||
      /\.(?:local|localhost|internal|home|lan)$/i.test(url.hostname) || containsCredential(url.href, apiKeys) ||
      [...url.searchParams.keys()].some((key) => /token|signature|api[_-]?key|password|credential|^auth$|^key$/i.test(key))) return undefined;
  url.hash = '';
  return url.href.length <= 2048 ? url.href : undefined;
}

export async function requestExaPages(fetchSearch: SearchFetch, options: ExaRequest & {
  sources: ExaSource[]; query: string; reserve: () => Promise<void>;
}): Promise<ExaSource[]> {
  const { sources, signal, apiKeys } = options;
  const targets = sources.slice(0, MAX_EXA_PAGES).map((source) => ({ source, address: pageAddress(source.url, apiKeys) }));
  const fallback = targets.map(({ source }): ExaSource => ({ ...source, pageStatus: 'unavailable' }));
  const urls = [...new Set(targets.flatMap(({ address }) => address ? [address] : []))];
  signal.throwIfAborted();
  if (!urls.length) return fallback;
  try {
    await options.reserve();
    const payload = await requestExa(fetchSearch, 'contents', {
      urls, highlights: { query: redactSecrets(options.query, apiKeys), maxCharacters: MAX_PAGE_EXCERPT_LENGTH },
      maxAgeHours: 0, livecrawlTimeout: 8_000,
    }, options) as { results?: unknown; statuses?: unknown } | null;
    if (!Array.isArray(payload?.results)) return fallback;
    const results = payload.results.slice(0, MAX_EXA_PAGES);
    const statuses = Array.isArray(payload.statuses) ? payload.statuses.slice(0, MAX_EXA_PAGES) : [];
    return targets.map(({ source, address }, index) => {
      if (!address) return fallback[index];
      const response = results.find((item) => pageAddress(item?.url, apiKeys) === address);
      const status = statuses.find((item) => pageAddress(item?.id, apiKeys) === address);
      const excerpt = readExcerpt(response?.highlights, apiKeys, MAX_PAGE_EXCERPT_LENGTH);
      if (!excerpt || status?.status === 'error') return fallback[index];
      const pageStatus = status?.status === 'success' && (status.source === 'crawled' || status.source === 'cached')
        ? status.source : 'unknown';
      const date = typeof response?.publishedDate === 'string' ? response.publishedDate.slice(0, 10) : '';
      return { ...source, excerpt, pageStatus, date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : source.date };
    });
  } catch {
    signal.throwIfAborted();
    return fallback;
  }
}
