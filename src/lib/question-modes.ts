export const QUESTION_MODES = {
  game: {
    label: '游戏攻略',
    detail: '任务、配装与版本变化',
    placeholder: '例如：某游戏 PC 版当前赛季，新手怎么配装？',
    useSearch: true,
    instructions: '先确认攻略适用的游戏、平台、版本或赛季。仅在缺失的信息会实质改变攻略时追问。先给推荐做法，再列前置条件、关键步骤和资源成本。版本、活动和机制优先核对官方补丁公告与游戏内说明；打法可参考注明版本的社区攻略，并区分社区经验与官方规则。涉及剧情结局时先提示剧透。',
  },
  code: {
    label: '代码知识',
    detail: '代码示例、排错与原理',
    placeholder: '例如：TypeScript 中 unknown 和 any 怎么选？',
    useSearch: false,
    instructions: '先给结论或解决步骤，再给最小可运行示例或有针对性的诊断方式。沿用用户指定的语言和工具；版本或环境影响结果时标明适用范围，必要时再问版本或完整报错。用带语言标识的代码块，说明如何验证。只描述实际完成的验证，不把未运行的代码说成已测试。涉及版本变化或 API 兼容性时，联网后优先查官方文档和发布说明；无法核实时注明。',
  },
  travel: {
    label: '旅游攻略',
    detail: '路线、交通与预算',
    placeholder: '例如：周末从上海去杭州，两天怎么安排？',
    useSearch: true,
    instructions: '先结合目的地、出行时间、人数与预算给出可执行路线。按需列出区域顺序、交通时间、费用与预约。仅在缺少会影响建议的必要条件时追问，或明确说明所用假设。优先核对官方开放时间、门票、预约与临时变动，区分已核实的费用与估算。',
  },
  entertainment: {
    label: '娱乐攻略',
    detail: '演出、展览与周末去处',
    placeholder: '例如：北京这周末有哪些适合两个人的展览？',
    useSearch: true,
    instructions: '围绕城市、日期、兴趣和预算给出少量可比较的选项，说明地点、场次、价格区间与适合人群。优先核对场馆、主办方或官方票务，区分公布的票价与实时余票。缺少地点或时间且会影响答案时先询问。',
  },
  knowledge: {
    label: '小知识',
    detail: '先看结论，再看原理',
    placeholder: '例如：为什么海水是咸的？',
    useSearch: false,
    instructions: '先用一句话直接回答，再用浅显语言解释原理。需要时加一个具体例子。区分事实、推测与有争议的说法，避免术语堆叠。按用户要求调整详略。',
  },
  news: {
    label: '实时新闻',
    detail: '最新进展、时间与出处',
    placeholder: '例如：整理今天我关注的行业新闻和来源。',
    useSearch: true,
    instructions: '按用户明确的主题、地区和时间范围核实进展，先概括已确认的最新事实。优先使用官方通报、当事方原始材料和可靠媒体。区分事件发生时间与报道发布时间，标注日期及必要时区。对来源冲突、传闻或尚未确认的细节明确说明。',
  },
} as const;

export type QuestionMode = keyof typeof QUESTION_MODES;
export const FEATURED_QUESTION_MODES = ['game', 'code', 'travel', 'news'] as const satisfies readonly QuestionMode[];
export const QUESTION_MODE_GROUPS = [
  { label: '娱乐', modes: ['game', 'entertainment'] },
  { label: '知识', modes: ['code', 'knowledge'] },
  { label: '旅游与新闻', modes: ['travel', 'news'] },
] as const satisfies readonly { label: string; modes: readonly QuestionMode[] }[];

export function isQuestionMode(value: unknown): value is QuestionMode {
  return typeof value === 'string' && Object.hasOwn(QUESTION_MODES, value);
}

export function localDate(now: Date): string {
  const pad = (number: number) => String(number).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function localTimeReference(now: Date): string {
  const offset = -now.getTimezoneOffset();
  const local = new Date(now.getTime() + offset * 60_000).toISOString().slice(0, 16).replace('T', ' ');
  const pad = (number: number) => String(number).padStart(2, '0');
  const timezone = `${offset < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
  return `提问设备时间为 ${local}（UTC${timezone}）。理解相对日期时可用此时间作参考，地点相关时间按当地时区。`;
}

export function questionInstructions(mode: QuestionMode | undefined, webSearch: boolean, now = new Date()): string {
  if (!mode) return '';
  const { useSearch, instructions } = QUESTION_MODES[mode];
  if (!useSearch) return instructions;
  const evidence = webSearch
    ? '关键结论附网页引用。若没有执行搜索或查不到现行信息，明确说明哪些内容未核实。'
    : '本次未启用网页搜索。对时效性信息说明无法实时核实，提供稳定背景和可查证的官方渠道。';
  return `${instructions}\n${localTimeReference(now)}\n${evidence}`;
}
