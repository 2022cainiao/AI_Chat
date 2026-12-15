import type { ProviderId, SearchPreference, WebSearch } from '../types';

export type ReplySearch = 'off' | 'auto' | 'required';

export const SEARCH_COVERAGE_GUIDANCE = '检索时根据原问题列出会改变结论的核查项，保留用户明确指定的对象、时段、范围和排除条件。宽泛问题先找官方总览，再核对适用的子类、例外和后来发布的变更。按每个核查项检查所获证据，资料只覆盖部分范围或相互冲突时，针对缺口补查。合并重复信息。写明仍未核实的范围，区分暂未公布、待定与已确认不存在。';

// Optional closing delimiters avoid rescanning an unclosed quote.
const QUOTED_TEXT = /^[ \t]*>[^\r\n]*|```(?:[^`]|`(?!``))*(?:```)?|`[^`\r\n]*`?|「[^」]*」?|『[^』]*』?|“[^”]*”?|‘(?:[^’]|’(?=\w))*’?|"(?:\\[\s\S]|[^"\\])*\\?"?|(^|[^\w])'(?:\\[\s\S]|[^'\\]|'(?=\w))*\\?'?/gmu;
const NO_SEARCH_INSTRUCTION = new RegExp(
  '(' +
    /(?:(?:请|麻烦)\s*)?(?:不要|不用|无需|别|请勿|禁止)\s*(?:再\s*)?(?:(?:联网|上网)(?:\s*(?:查(?:询|找)?|搜(?:索)?|核实)(?:一下)?)?|(?:查|搜(?:索)?|检索)\s*(?:网页|网上|网络|互联网))/.source +
    '|' +
    /\b(?:please\s+(?:(?:make\s+sure|ensure)\s+(?:that\s+)?you\s+)?)?(?:do\s+not|don['’]t)\s+/.source +
    /(?:(?:browse|search)\s+(?:(?:on\s+)?(?:the\s+)?(?:web|internet)|online)\b|browse\b|search\b(?=\s*(?:$|(?:and|then|at\s+all)\b))|(?:go|look\s+(?:it\s+)?up)\s+online\b|use\s+(?:the\s+)?(?:internet|web(?:\s+search)?)\b)/.source +
    ')',
  'iu',
);
const NON_COMMAND_PREFIX = /(?:(?:不是|并非|不能|没有|没)(?:\s*(?:说|请|让|要求)(?:\s*[你我他她]们?)?)?|(?:是否|是不是|能否|能不能|可不可以)(?:\s*(?:可以|需要|应该))?|如果|假如|除非|为何|为什么|怎么|如何|(?:说|写|问|翻译|解释|提到)(?:一下|过|了)?|叫作?|短语|术语|\b(?:i|we|you|they|if|why|say|said|says|saying|mean|meant|mention|phrase|term|words?|what\s+(?:does|is)))(?:\s*[：:])?$/iu;
const NON_COMMAND_SUFFIX = /^(?:的|是(?:什么意思|啥意思|什么|个(?:词|术语))|这(?:个(?:词|术语|短语|说法)|句话|条指令)|功能|选项|模式|设置|提示|开关|怎么|如何|为什么|行不行|好不好|(?:就|也)\s*(?:能|可以|会)|(?:means?|refers?\s+to|is\s+(?:an?|the)\s+(?:term|phrase))\b)/iu;
const SEARCH_QUESTION_SUFFIX = /^(?:[吗么呢呀啊]?|可以吗|行吗|好吗|能行吗|能不能|可不可以|for\b.*)$/iu;
const EXPLICIT_SEARCH = /(?:联网|上网)\s*(?:帮我\s*)?(?:查|搜|核实)|(?:^|请|帮我|给我)\s*(?:搜索|检索)\s*(?:网页|网上|网络|互联网)|\b(?:search|browse)\s+(?:(?:on|the)\s+)?(?:web|internet)\b/iu;
const CURRENT_INFORMATION = /(?:今天|今日|昨晚|昨天|明天|本周|这周|今晚|现在|目前|最新|实时|正在进行).{0,32}(?:战况|比分|战绩|赛果|赛程|比赛|新闻|公告|政策|票价|余票|天气|股价|汇率|版本|补丁|营业|开放|打得怎么样|谁赢了)|(?:比赛实况|最新消息|现在还开门)|\b(?:live|current|latest|today(?:['’]s)?|yesterday(?:['’]s)?)\s+(?:nba\s+)?(?:scores?|news|results?|records?|weather|prices?|version)\b/iu;
const LOCAL_EDIT = /^(?:(?:请|帮我|请帮我)?\s*(?:翻译|润色|改写|总结|提取)[：:这以下上前我给发附]|(?:translate|rewrite|summarize) (?:this|the following|my)\b)/iu;
const CONCEPT = /^(?:什么是[^？?。\n]+|[^？?。\n]+(?:是什么意思|是什么))[？?。]?$/u;
const NEEDS_CONTEXT = /这[个条段]|那个|刚才|前面|最近|最新|目前|现在|今日|今天|实况|实时|比分|赛程|营业时间|开放时间|时刻表|票价|余票|预约|新闻|公告|发布|政策|法规|\b(?:latest|current|today|recent|live)\b/iu;

function withoutQuotedText(text: string): string {
  return text.replace(QUOTED_TEXT, (_quote, prefix?: string) => `${prefix ?? ''} `);
}

function hasNoSearchInstruction(unquotedText: string): boolean {
  const segments = unquotedText
    .replace(/([：:])[ \t]*[\r\n]\s*/gu, '$1 ')
    .split(/([，,。.!！?？;；\r\n]+)/u);
  for (let index = 0; index < segments.length; index += 2) {
    const parts = segments[index].split(NO_SEARCH_INSTRUCTION);
    const questionMark = /[?？]/u.test(segments[index + 1] ?? '');
    for (let part = 1; part < parts.length; part += 2) {
      const prefix = parts[part - 1];
      const before = prefix.trimEnd();
      const after = parts[part + 1].trim();
      if (NON_COMMAND_PREFIX.test(before) || NON_COMMAND_SUFFIX.test(after)) continue;
      if (/[：:]$/u.test(before) && LOCAL_EDIT.test(before.trimStart())) continue;
      // Match standalone 别 without taking the last character of words such as 区别.
      if (parts[part].startsWith('别') && before && !/(?:\s|但(?:是)?|并(?:且)?|而且|也|同时|然后|这次|本次|回答(?:时)?)$/u.test(prefix)) continue;
      if ((questionMark || /[吗么呢]$/u.test(after)) && SEARCH_QUESTION_SUFFIX.test(after)) continue;
      return true;
    }
  }
  return false;
}

export function forbidsSearch(text: string): boolean {
  return hasNoSearchInstruction(withoutQuotedText(text.trim()));
}

export function needsCurrentInformation(question: string): boolean {
  if (LOCAL_EDIT.test(question)) return false;
  const unquoted = withoutQuotedText(question);
  return CURRENT_INFORMATION.test(unquoted) && !hasNoSearchInstruction(unquoted);
}

export function resolveReplySearch(provider: ProviderId, usingExa: boolean, enabled: SearchPreference, text: string, retry = false): ReplySearch {
  if (!enabled) return 'off';
  if (retry) return provider === 'deepseek' && !usingExa ? 'auto' : 'required';
  const question = text.trim();
  const unquoted = withoutQuotedText(question);
  if (hasNoSearchInstruction(unquoted)) return 'off';
  if (enabled === 'required') return 'required';
  if (provider === 'deepseek' && !usingExa) return 'auto';
  if (LOCAL_EDIT.test(question)) return usingExa ? 'auto' : 'off';
  if (EXPLICIT_SEARCH.test(unquoted)) return 'required';
  if (usingExa) return 'auto';
  if (CURRENT_INFORMATION.test(unquoted)) return 'required';
  if (CONCEPT.test(question) && !NEEDS_CONTEXT.test(question)) return 'off';
  return 'auto';
}

export function searchRetryFailure(search: WebSearch | undefined): string | undefined {
  if (search?.status === 'searched') return undefined;
  return search?.status === 'skipped'
    ? '模型本次没有调用网页搜索工具。'
    : '本次联网重试未确认网页搜索完成。';
}
