import type { QuestionMode } from './lib/question-modes';

export type ProviderId = 'openai' | 'deepseek';
export type ModelSelection = { provider: ProviderId; model: string; keyId?: string };
export type SearchSource = 'current' | 'exa' | { provider: ProviderId; keyId: string; model: string };
export type SearchPreference = boolean | 'required';
export type SearchOverride = { preference: SearchPreference; source: SearchSource };

export type ProviderSettings = {
  provider: ProviderId;
  apiKey: string;
  baseUrl: string;
  model: string;
  supportsImages: boolean;
  relayWebSearch: boolean;
  autoMemory: boolean;
  inputBudgetTokens: number;
  outputBudgetTokens: number;
};

export type ExaSettings = { apiKey: string; enabled: boolean; monthlyLimit: number };
export type ProviderKey = {
  id: string;
  label: string;
  model?: string;
  favorites?: string[];
  apiKey: string;
  baseUrl: string;
  relayWebSearch: boolean;
  exa: ExaSettings;
  searchPreference?: SearchPreference;
  searchSource?: SearchSource;
};

export type ProviderState = {
  version: 2;
  activeProvider: ProviderId;
  profiles: Record<ProviderId, ProviderSettings>;
  credentials: Record<ProviderId, { keys: ProviderKey[]; activeId: string | null }>;
  exaByProvider: Record<ProviderId, ExaSettings>;
};

export type ImageAttachment = {
  id: string;
  uri: string;
  width: number;
  height: number;
  mimeType: 'image/jpeg';
};

export type TextAttachment = { name: string; text: string };
export type Attachments = {
  image?: ImageAttachment;
  additionalImages?: ImageAttachment[];
  file?: TextAttachment;
};

export type WebCitation = { url: string; title: string; end?: number };

export type WebSearchChannel = 'exa' | 'openai' | 'relay' | 'deepseek';
export type WebSearch = {
  coverage?: 'partial';
  status: 'pending' | 'searched' | 'skipped' | 'failed';
  channel?: WebSearchChannel;
  citations?: WebCitation[];
  pageRead?: 'fresh' | 'limited' | 'unavailable';
};

export type ReplyRetryMode = 'ordinary' | 'search' | 'evidence';

export type ChatMessage = Attachments & {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: 'complete' | 'streaming' | 'error' | 'cancelled';
  error?: string;
  provider?: ProviderId;
  model?: string;
  context?: ContextSummary;
  webSearch?: WebSearch;
  questionMode?: QuestionMode;
  replyToId?: string;
  verification?: true;
  elapsedMs?: number;
  researchMs?: number;
};

export type ContextSummary = {
  sentMessages: number;
  omittedMessages: number;
  sentImages: number;
  omittedImages: number;
  estimatedTokens: number;
  memoryFacts: number;
  retrievedMessages: number;
};

export type MemoryFact = {
  id: string;
  kind: 'goal' | 'preference' | 'decision' | 'fact' | 'todo' | 'image';
  text: string;
  sourceIds: string[];
  quote: string;
};

export type ConversationMemory = {
  facts: MemoryFact[];
  summarizedThrough: string | null;
  partialMessage?: { messageId: string; offset: number };
  updatedAt: number;
};

export type Conversation = {
  id: string;
  title: string;
  updatedAt: number;
  messages: ChatMessage[];
  memory?: ConversationMemory;
  modelSelection?: ModelSelection;
  fork?: { parentId: string; questionId: string };
};

export type ConversationSummary = {
  id: string;
  title: string;
  updatedAt: number;
  messageCount: number;
  backupSource?: { digest: string; index: number };
  fork?: Conversation['fork'];
};

export type ChatHistory = {
  version: 2;
  activeId: string | null;
  conversations: ConversationSummary[];
};

export const DEFAULT_SETTINGS: ProviderSettings = {
  provider: 'openai',
  apiKey: '',
  baseUrl: 'https://api.openai.com/v1',
  model: '',
  supportsImages: true,
  relayWebSearch: false,
  autoMemory: false,
  inputBudgetTokens: 12000,
  outputBudgetTokens: 1000,
};

export function createId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
