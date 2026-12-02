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
  // Plain decimal numbers can be prices, tax rates, or measurements.
  const versions = [...new Set(Array.from(topic.matchAll(/(?:\bv(?:ersion\s*)?|版本\s*|`\s+)(\d{1,3}(?:\.\d+){1,2})\b/g), ([, version]) => version))];

  const ranked = candidates.map((candidate) => {
    const title = normalize(candidate.title);
    const body = normalize(candidate.excerpt);
    const titleTerms = pageTerms(`${title} ${candidate.domain}`);
    const bodyTerms = pageTerms(body);
    const matched = terms.filter((term) => titleTerms.has(term) || bodyTerms.has(term));
    const exact = phrases.filter((phrase) => title.includes(phrase) || body.includes(phrase)).length;
    const titleVersions = Array.from(title.matchAll(/\bv?(\d+(?:\.\d+){1,2})\b/g), ([, version]) => version);
    const bodyVersions = Array.from(body.matchAll(/\bv?(\d+(?:\.\d+){1,2})\b/g), ([, version]) => version);
    const matchesVersion = [...titleVersions, ...bodyVersions].some((found) =>
      versions.some((requested) => found === requested || found.startsWith(`${requested}.`)),
    );
    const score = matched.length + matched.filter((term) => titleTerms.has(term)).length + exact * 4 + (matchesVersion ? 2 : 0);
    return { candidate, score, matchesVersion, titleHasVersion: titleVersions.length > 0, qualifies: exact > 0 || matched.length >= minimumMatches };
  }).filter(({ qualifies }) => qualifies).sort((left, right) => right.score - left.score);

  if (!ranked.length) return [];
  const minimum = ranked[0].score * 0.55;
  const relevant = ranked.filter(({ score }) => score >= minimum);
  const canVerifyVersion = versions.length === 1 && relevant.some(({ matchesVersion }) => matchesVersion);
  const remaining = relevant.filter(({ matchesVersion, titleHasVersion }) => !canVerifyVersion || matchesVersion || !titleHasVersion);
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
