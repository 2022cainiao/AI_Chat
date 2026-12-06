import { searchTerms } from './context';

const CHINESE_FILLERS = /请问|帮忙|帮我|我要|搜索|查询|查找|一下|怎么|如何|是什么意思|是什么|什么|哪些|有哪|有没有|是不是|这个|那个|一份|相关|有关|信息|资料|网站|网页|新闻|最新|近期|今天|今日|目前|现在|昨天|明天|本周|这周|周末|官方|公告|报道|文档|版本|攻略|介绍|教程|推荐|发布|更新|说明|情况|已隐藏(?:密钥)?/g;
const GENERIC_TERMS = new Set(searchTerms(
  'a an the how what which where when who show tell me find search about for of to and or in on is are ' +
  'today latest current recent news official guide docs version update',
));

function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase();
}

function pageTerms(value: string): Set<string> {
  return new Set(searchTerms(value.replace(/(\p{Script=Han}+)/gu, ' $1 ')));
}

const PLATFORM_NAMES = [
  /\b(?:pc|steam|windows)\b|电脑(?:版|端)/i,
  /\b(?:ps\s*4|playstation\s*4)\b/i,
  /\b(?:ps\s*5|playstation\s*5)\b/i,
  /\bxbox\s+one\b/i,
  /\bxbox\s+series\b/i,
  /\bnintendo\s+switch\b|\bswitch\s*(?:版|平台|edition|version)/i,
  /\bandroid\b|安卓/i,
  /\b(?:ios|iphone|ipad)\b/i,
];
const VERSION = /(?:\b(?:v(?:ersion\s*)?|patch\s*|(?:react|vue|typescript|python|node(?:\.js)?)\s+v?)|版本\s*|补丁\s*)(\d{1,3}(?:\.\d+){0,2})(?!\d|\.\d)\b/giu;
const DOTTED_VERSION = /(?:^|[^\d.])\b(\d{1,3}(?:\.\d+){1,2})(?!\d|\.\d)\b(?!\s*(?:[%‰年月日]|个百分点|元|美元|公里|km\b))/gu;
const EXCLUSION = /(?:不(?:要|考虑|包含|包括|接受|看|查)|排除|\b(?:exclude|excluding|except)\b)/iu;
const SEARCH_REQUEST_PREFIX = /^[ \t]*(?:请[ \t]*)?(?:(?:帮我|给我)[ \t]*)?(?:(?:联网|上网)[ \t]*(?:(?:帮我|给我)[ \t]*)?)?(?:查询|查找|搜索|检索|核实|查|搜)[ \t]*(?:一下[ \t]*)?[：:]?[ \t]*/gmu;

export function explicitVersions(value: string, allowDotted = false): string[] {
  const text = normalize(value);
  const versions = Array.from(text.matchAll(VERSION), ([, version]) => version);
  if (allowDotted) versions.push(...Array.from(text.matchAll(DOTTED_VERSION), ([, version]) => version));
  return [...new Set(versions)];
}

export function conflictsWithSearchScope(question: string, title: string, excerpt = ''): boolean {
  const clauses = question.split(/[，,。；;\n]/u);
  const included: string[] = [];
  const excluded: string[] = [];
  for (const clause of clauses) {
    const exclusion = EXCLUSION.exec(clause);
    included.push(exclusion ? clause.slice(0, exclusion.index) : clause);
    if (exclusion) excluded.push(clause.slice(exclusion.index + exclusion[0].length));
  }
  const isIncluded = (name: RegExp) => included.some((part) => name.test(part));
  const requestedPlatforms = PLATFORM_NAMES.filter(isIncluded);
  const titlePlatforms = PLATFORM_NAMES.filter((name) => name.test(title));
  if (titlePlatforms.length && titlePlatforms.every((name) => excluded.some((part) => name.test(part)) && !isIncluded(name))) return true;
  // Multiple platforms can be an intentional comparison. Unspecified pages may still be relevant.
  if (requestedPlatforms.length === 1 && titlePlatforms.length && !titlePlatforms.includes(requestedPlatforms[0]) &&
      !requestedPlatforms[0].test(excerpt)) return true;

  const cities = (value: string) => [...new Set(Array.from(value.matchAll(/(?:^|[\s、，,。)）])(?:仅限|限定|只查|查找|查询|查|在)?([\p{Script=Han}]{1,5}?市)(?!场|民|区|政)/gu), ([, city]) => city))];
  const locations = cities(question.replace(SEARCH_REQUEST_PREFIX, ''));
  const titleLocations = cities(title);
  if (locations.length === 1 && titleLocations.length && !titleLocations.includes(locations[0]) &&
      !excerpt.includes(locations[0])) return true;

  const versionContext = /补丁|版本|\b(?:patch|version)\b|[`《“"][^`》”"]+[`》”"]\s+v?\d+\.\d+/iu.test(question);
  const versions = explicitVersions(question, versionContext);
  const titleVersions = explicitVersions(title, versionContext);
  if (versions.length !== 1 || !titleVersions.length) return false;
  const [version] = versions;
  const matches = (found: string) => found === version || found.startsWith(`${version}.`) || version.startsWith(`${found}.`);
  return ![...titleVersions, ...explicitVersions(excerpt, versionContext)].some(matches);
}

export function selectRelevantSources<T extends { title: string; domain: string; excerpt: string }>(question: string, candidates: T[], limit: number): T[] {
  // Score the question itself. Dates and source hints added for Exa are not relevance signals.
  const topic = normalize(question);
  const terms = [...pageTerms(topic.replace(CHINESE_FILLERS, ' '))].filter((term) =>
    !GENERIC_TERMS.has(term) && /\p{L}/u.test(term) && term.length > 1,
  );
  const minimumMatches = Math.min(terms.length, terms.length >= 6 ? 3 : 2);
  const phrases = Array.from(topic.matchAll(/《([^》]+)》|“([^”]+)”|"([^"]+)"|`([^`]+)`/g),
    ([, book, quoted, straight, code]) => (book ?? quoted ?? straight ?? code).trim(),
  ).filter((phrase) => phrase.length >= 2 && phrase.length <= 80);
  const versions = explicitVersions(topic);

  const ranked = candidates.filter(({ title, excerpt }) => !conflictsWithSearchScope(question, title, excerpt)).map((candidate) => {
    const title = normalize(candidate.title);
    const body = normalize(candidate.excerpt);
    const titleTerms = pageTerms(`${title} ${candidate.domain}`);
    const bodyTerms = pageTerms(body);
    const matched = terms.filter((term) => titleTerms.has(term) || bodyTerms.has(term));
    const exact = phrases.filter((phrase) => title.includes(phrase) || body.includes(phrase)).length;
    const matchesVersion = explicitVersions(`${title}\n${body}`).some((found) =>
      versions.some((requested) => found === requested || found.startsWith(`${requested}.`)),
    );
    const score = matched.length + matched.filter((term) => titleTerms.has(term)).length + exact * 4 + (matchesVersion ? 2 : 0);
    return { candidate, score, qualifies: exact > 0 || matched.length >= minimumMatches };
  }).filter(({ qualifies }) => qualifies).sort((left, right) => right.score - left.score);

  if (!ranked.length) return [];
  const minimum = ranked[0].score * 0.55;
  const remaining = ranked.filter(({ score }) => score >= minimum);
  const selected: T[] = [];
  const domains = new Set<string>();
  const site = (candidate: T) => candidate.domain.replace(/^www\./, '');
  while (remaining.length && selected.length < limit) {
    // Prefer another site only when its result is close in relevance.
    const alternative = remaining.findIndex(({ score, candidate }) => score >= remaining[0].score * 0.85 && !domains.has(site(candidate)));
    const [{ candidate }] = remaining.splice(Math.max(0, alternative), 1);
    domains.add(site(candidate));
    selected.push(candidate);
  }
  return selected;
}
