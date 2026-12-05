export type ReplySearch = 'off' | 'auto' | 'required';

export const SEARCH_COVERAGE_GUIDANCE = '检索时根据原问题列出会改变结论的核查项，保留用户明确指定的对象、时段、范围和排除条件。宽泛问题先找官方总览，再核对适用的子类、例外和后来发布的变更。按每个核查项检查所获证据，资料只覆盖部分范围或相互冲突时，针对缺口补查。合并重复信息。写明仍未核实的范围，区分暂未公布、待定与已确认不存在。';

const NO_SEARCH = /^(?:请)?\s*(?:不要|不用|无需|别)\s*(?:再)?\s*(?:联网|上网|搜索网页)|^\s*(?:please )?(?:do not|don.t) (?:browse|search)(?: the web)?\b/iu;
const EXPLICIT_SEARCH = /^(?:(?:请\s*)?(?:(?:帮我|给我)\s*)?(?:(?:联网|上网)\s*(?:帮我\s*)?(?:查|搜|核实)|(?:搜索|检索)\s*(?:网页|网络|互联网))|(?:please\s+)?(?:search|browse)\s+(?:the\s+)?(?:web|internet)\b)/iu;

export function resolveReplySearch(enabled: boolean, text: string): ReplySearch {
  const question = text.trim();
  if (!enabled || NO_SEARCH.test(question)) return 'off';
  return EXPLICIT_SEARCH.test(question) ? 'required' : 'auto';
}
