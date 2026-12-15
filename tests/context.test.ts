import assert from 'node:assert/strict';
import test from 'node:test';

import { estimateMessageTokens, prepareContext, referencedTurns } from '../src/lib/context';
import { messageImages, modelText } from '../src/lib/attachments';
import { createProviderState } from '../src/lib/providers';
import type { ChatMessage, ConversationMemory } from '../src/types';

function message(id: string, role: ChatMessage['role'], content: string): ChatMessage {
  return { id, role, content, status: 'complete' };
}

test('pins an explicitly quoted old answer in its original role under budget pressure', () => {
  const target = message('old', 'assistant', 'old reply');
  const current = { ...message('new', 'user', '请解释第二句'), replyToId: target.id };
  const settings = { inputBudgetTokens: 2000, autoMemory: false };
  const messages = [message('topic', 'user', '原始主题'), target,
    ...Array.from({ length: 20 }, (_, index) => message(`topic-${index}`, 'user', ' unrelated'.repeat(180))), current];
  const context = prepareContext(messages, settings);
  assert.deepEqual(context.messages.slice(0, 2).map(({ role }) => role), ['user', 'assistant']);
  assert.match(context.messages[1].content, /本次追问引用的原消息.*\s+old reply/u);
  assert.equal(target.content, 'old reply');
  assert.equal(context.messages.at(-1)?.content, current.content);
  assert.throws(() => prepareContext([current], settings), /引用/);
  assert.throws(() => prepareContext([messages[0], { ...target, content: ' long'.repeat(4000) }, current], settings), /引用.*预算/);
});

test('keeps the current question intact and preserves complete recent turns', () => {
  const messages: ChatMessage[] = [];
  for (let turn = 0; turn < 20; turn += 1) {
    messages.push(message(`user-${turn}`, 'user', `Question ${turn} asks about a topic.`));
    messages.push(message(`assistant-${turn}`, 'assistant', `Answer ${turn} explains the topic.`));
  }
  messages.push(message('current', 'user', 'Please compare the latest two answers.'));

  const context = prepareContext(messages, createProviderState().profiles.openai);
  const outgoingIds = context.messages.map((item) => item.id);
  assert.equal(outgoingIds.at(-1), 'current');
  assert.ok(outgoingIds.includes('user-19'));
  assert.ok(outgoingIds.includes('assistant-19'));
  assert.equal(context.messages.find((item) => item.id === 'current')?.content, 'Please compare the latest two answers.');
});

test('bounds a large active transcript to the configured input budget', () => {
  const messages: ChatMessage[] = [];
  for (let index = 0; index < 1000; index += 1) {
    messages.push(message(`turn-${index}-user`, 'user', `Record ${index} includes a repeated but useful description of a long running project.`));
    messages.push(message(`turn-${index}-assistant`, 'assistant', `Response ${index} gives additional detail about the same project and its current decisions.`));
  }
  messages.push(message('latest', 'user', 'Summarize the recent decision.'));

  const context = prepareContext(messages, createProviderState().profiles.openai);
  assert.ok(context.summary.estimatedTokens <= 10200);
  assert.ok(context.summary.omittedMessages > 0);
  assert.equal(context.messages.at(-1)?.id, 'latest');
});

test('recalls complete archived turns by identifiers introduced by the assistant and keeps the best hit under budget', () => {
  const original = message('relay-question', 'user', '怎么定位中转站连接断开？');
  const answer = message('relay-answer', 'assistant', '日志中出现 ECONNRESET 或 UnknownHostException。');
  const partial = { ...message('partial', 'assistant', '也看到 ECONNRESET。'), status: 'cancelled' as const };
  const history = [original, answer,
    message('wrong', 'user', '另一个项目的网络日志'), message('wrong-answer', 'assistant', 'ECONNRESET_LIMIT'),
    message('unfinished', 'user', '说到其他连接时'), partial,
  ];
  const recent = Array.from({ length: 13 }, (_, index) => [
    message(`other-${index}`, 'user', '旅行路线'),
    message(`other-answer-${index}`, 'assistant', '路线说明 '.repeat(210)),
  ]).flat();
  const settings = { ...createProviderState().profiles.openai, inputBudgetTokens: 4000 };
  for (const identifier of ['ＥＣＯＮＮＲＥＳＥＴ', 'UnknownHostException']) {
    const question = message('current', 'user', identifier);
    const result = prepareContext([...history, ...recent, question], settings);
    assert.deepEqual(result.messages.filter(({ id }) => !id.startsWith('other-')), [original, answer, question]);
    assert.ok(result.messages.includes(recent.at(-1)!));
    assert.ok(result.summary.estimatedTokens <= 3400);
    assert.equal(result.summary.retrievedMessages, 2);
  }
});

test('recalls an identifier from the middle of a long completed answer within the input budget', () => {
  const original = message('long-question', 'user', '请解释服务端日志中的重试行为。');
  const repeatedText = 'The server log describes a retry after the connection reset. ';
  const identifier = 'ECONNRESET';
  const answerText = `${repeatedText.repeat(150)} ${identifier} ${repeatedText.repeat(150)}`;
  const identifierOffset = answerText.indexOf(identifier);
  assert.ok(identifierOffset > 8192);
  assert.ok(answerText.length - identifierOffset - identifier.length > 8192);

  const answer = message('long-answer', 'assistant', answerText);
  const recent = Array.from({ length: 13 }, (_, index) => [
    message(`unrelated-${index}`, 'user', `无关话题 ${index}`),
    message(`unrelated-answer-${index}`, 'assistant', '简短回答。'),
  ]).flat();
  const question = message('current', 'user', identifier);
  const settings = { ...createProviderState().profiles.openai, inputBudgetTokens: 12000 };
  const context = prepareContext([original, answer, ...recent, question], settings);

  assert.ok(context.messages.includes(original));
  assert.ok(context.messages.includes(answer));
  assert.equal(context.summary.retrievedMessages, 2);
  assert.ok(context.summary.estimatedTokens <= 10200);
});

test('prefers the newest archived exact match when candidates are otherwise equal', () => {
  const first = message('first-question', 'user', '调试连接行为');
  const second = message('second-question', 'user', '调试连接行为');
  const firstAnswer = message('first-answer', 'assistant', '中转站提示 socket.reset。');
  const secondAnswer = message('second-answer', 'assistant', '另一次出现 socket.reset。');
  const recent = Array.from({ length: 13 }, (_, index) => [
    message(`other-${index}`, 'user', '旅行路线'),
    message(`other-answer-${index}`, 'assistant', '路线说明 '.repeat(210)),
  ]).flat();
  const question = message('current', 'user', 'socket.reset');
  const settings = { ...createProviderState().profiles.openai, inputBudgetTokens: 4000 };
  const { messages } = prepareContext([first, firstAnswer, second, secondAnswer, ...recent, question], settings);
  assert.deepEqual(messages.filter(({ id }) => !id.startsWith('other-')), [second, secondAnswer, question]);
});

test('keeps the referenced turn and the latest related correction ahead of unrelated recent history', () => {
  const original = message('react-question', 'user', 'React 18 的 API 写法');
  const response = message('react-answer', 'assistant', 'React API 的示例');
  const correction = message('react-correction', 'user', '更正：改用 React 19');
  const followUp = message('follow-up', 'user', 'React 的 API 写法还能用吗？');
  const unrelated = Array.from({ length: 14 }, (_, index) => [
    message(`travel-${index}`, 'user', '旅行路线'),
    message(`travel-answer-${index}`, 'assistant', '路线说明 '.repeat(500)),
  ]).flat();
  const settings = { ...createProviderState().profiles.openai, inputBudgetTokens: 2000 };
  const messages = prepareContext([original, response, correction, ...unrelated, followUp], settings).messages;
  assert.deepEqual(messages.filter(({ id }) => !id.startsWith('travel')), [original, response, correction, followUp]);
});

test('preserves a version-only correction next to the referenced topic without attaching an unrelated correction', () => {
  const original = message('react-question', 'user', 'React 18 的 API 写法');
  const response = message('react-answer', 'assistant', 'React API 的示例');
  const correction = message('react-correction', 'user', '更正，改用 19');
  const unrelatedCorrection = message('python-correction', 'user', '更正，改用 3.12');
  const followUp = message('follow-up', 'user', '那 React 的写法还能用吗？');
  const recent = Array.from({ length: 14 }, (_, index) => [
    message(`travel-${index}`, 'user', '旅行路线'),
    message(`travel-answer-${index}`, 'assistant', '路线说明 '.repeat(500)),
  ]).flat();
  const settings = { ...createProviderState().profiles.openai, inputBudgetTokens: 2000 };
  const history = [original, response, correction, message('python', 'user', 'Python 的安装步骤'), unrelatedCorrection];
  const { messages } = prepareContext([...history, ...recent, followUp], settings);
  assert.deepEqual(messages.filter(({ id }) => !id.startsWith('travel')), [original, response, correction, followUp]);
});

test('recalls a named older topic without a follow-up prefix and follows consecutive corrections', () => {
  const original = message('native', 'user', 'React Native 版本 0.76 的配置写法');
  const firstCorrection = message('native-77', 'user', '更正，改用 0.77');
  const latestCorrection = message('native-78', 'user', '更正，改用 0.78');
  const unrelated = Array.from({ length: 13 }, (_, index) => message(`travel-${index}`, 'user', '旅行路线'));
  const history = [original, firstCorrection, latestCorrection, ...unrelated,
    message('react', 'user', 'React 18 的配置写法'), message('react-19', 'user', '更正，改用 19')];
  const current = message('current', 'user', 'React Native 的配置写法还能用吗？');
  const settings = createProviderState().profiles.openai;
  const { messages } = prepareContext([...history, current], settings);
  assert.ok(messages.includes(original));
  assert.ok(messages.includes(latestCorrection));
  assert.ok(!messages.includes(firstCorrection));
});

test('does not import a version correction across names that share only a word', () => {
  const recent = Array.from({ length: 13 }, (_, index) => message(`recent-${index}`, 'user', '旅行路线'));
  const settings = createProviderState().profiles.openai;
  for (const [olderName, currentName] of [['React', 'React Native'], ['React Native', 'React']]) {
    const original = message('question', 'user', `${olderName} 版本 18 的配置写法`);
    const correction = message('correction', 'user', `更正，改用 ${olderName} 19`);
    const current = message('current', 'user', `那 ${currentName} 的配置怎么写？`);
    const history = [original, correction, ...recent];
    assert.deepEqual(referencedTurns(history, current.content), []);
    const { messages } = prepareContext([...history, current], settings);
    assert.ok(!messages.includes(original));
    assert.ok(!messages.includes(correction));
  }
});

test('uses summaries to recall verbatim evidence outside the recent window', () => {
  const original = message('decision', 'user', '大文件上传最多等 60 秒。');
  const other = message('unrelated', 'user', '周末去杭州。');
  const recent = Array.from({ length: 13 }, (_, index) => message(`recent-${index}`, 'user', '今天吃面。'));
  const current = message('current', 'user', '传输超时时间是多久？');
  const memory: ConversationMemory = {
    summarizedThrough: other.id,
    updatedAt: 1,
    facts: [
      { id: 'decision-fact', kind: 'decision', text: '传输超时时间', quote: original.content, sourceIds: [original.id] },
      { id: 'false-fact', kind: 'decision', text: '传输超时时间', quote: '120 秒', sourceIds: [original.id] },
      { id: 'other-fact', kind: 'fact', text: '旅行目的地', quote: other.content, sourceIds: [other.id] },
    ],
  };
  const settings = { ...createProviderState().profiles.openai, autoMemory: true };
  const context = prepareContext([original, other, ...recent, current], settings, memory);
  assert.equal(context.summary.memoryFacts, 1);
  assert.match(context.systemContext, /大文件上传最多等 60 秒/);
  assert.doesNotMatch(context.systemContext, /传输超时时间|120 秒|杭州/);
  assert.equal(prepareContext([original, current], settings, memory).summary.memoryFacts, 0);
  assert.equal(prepareContext([original, other, ...recent, current], { ...settings, autoMemory: false }, memory).systemContext, '');
});

test('keeps the latest scoped correction when the question matches an old memory by its summary', () => {
  const original = message('original', 'user', '上传接口最多等待 30 秒，其余接口也等 30 秒。');
  const correction = message('correction', 'user', '更正：上传接口改成 60 秒。');
  const unrelatedCorrection = message('other-correction', 'user', '更正：下载接口改成 90 秒。');
  const recent = Array.from({ length: 13 }, (_, index) => message(`recent-${index}`, 'user', '今天吃面。'));
  const current = message('current', 'user', '传输超时时间是多久？');
  const memory: ConversationMemory = {
    summarizedThrough: original.id,
    updatedAt: 1,
    facts: [
      { id: 'original-fact', kind: 'decision', text: '传输超时时间', quote: original.content, sourceIds: [original.id] },
    ],
  };
  const settings = { ...createProviderState().profiles.openai, autoMemory: true, inputBudgetTokens: 2000 };
  const context = prepareContext([original, correction, unrelatedCorrection, ...recent, current], settings, memory);
  assert.match(context.systemContext, /上传接口最多等待 30 秒/);
  assert.match(context.systemContext, /更正：上传接口改成 60 秒/);
  assert.doesNotMatch(context.systemContext, /下载接口|90 秒/);
  assert.ok(context.systemContext.indexOf(original.content) < context.systemContext.indexOf(correction.content));
  assert.ok(context.summary.estimatedTokens <= 1700);
});

test('makes room for relevant memory by dropping an unrelated turn and retaining the latest two', () => {
  const original = message('decision', 'user', '大文件上传最多等 60 秒。');
  const recent = Array.from({ length: 12 }, (_, index) => [
    message(`recent-${index}`, 'user', '旅行路线'),
    message(`reply-${index}`, 'assistant', ' route'.repeat(100)),
  ]).flat();
  const current = message('current', 'user', '传输超时时间是多久？');
  const history = [original, ...recent, current];
  const settings = { ...createProviderState().profiles.openai, autoMemory: true, inputBudgetTokens: 2000 };
  const memory: ConversationMemory = {
    summarizedThrough: original.id, updatedAt: 1,
    facts: [{ id: 'decision-fact', kind: 'decision', text: '传输超时时间', quote: original.content, sourceIds: [original.id] }],
  };
  const baseline = prepareContext(history, settings);
  const evidence = ' evidence'.repeat(1700 - baseline.summary.estimatedTokens);
  const context = prepareContext(history, settings, memory, evidence);
  assert.match(context.systemContext, /大文件上传最多等 60 秒/);
  assert.ok(!context.messages.includes(recent[0]));
  assert.ok(recent.slice(-4).every((entry) => context.messages.includes(entry)));
  assert.ok(context.summary.estimatedTokens <= 1700);
});

test('drops an oversized excerpt and its correction without evicting any history', () => {
  const original = message('decision', 'user', '上传接口最多等 30 秒。');
  const correction = message('correction', 'user', `更正：上传接口改成 60 秒。附加条件${' detail'.repeat(650)}`);
  const recent = Array.from({ length: 13 }, (_, index) => message(`recent-${index}`, 'user', '旅行路线'));
  const current = message('current', 'user', '传输超时时间是多久？');
  const history = [original, correction, ...recent, current];
  const settings = { ...createProviderState().profiles.openai, autoMemory: true, inputBudgetTokens: 2000 };
  const memory: ConversationMemory = {
    summarizedThrough: original.id, updatedAt: 1,
    facts: [{ id: 'decision-fact', kind: 'decision', text: '传输超时时间', quote: original.content, sourceIds: [original.id] }],
  };
  assert.deepEqual(prepareContext(history, settings, memory), prepareContext(history, settings));
});

function screenshot(id: string, content = ''): ChatMessage {
  return { ...message(id, 'user', content), image: { id, uri: `file:///${id}.jpg`, width: 640, height: 480, mimeType: 'image/jpeg' } };
}

test('keeps a newly attached pair in order and can later retrieve only the second image of the pair', () => {
  const settings = { inputBudgetTokens: 6000, autoMemory: false };
  const first = screenshot('first');
  const pair = { ...screenshot('second', '比较第一张和第二张图'), additionalImages: [screenshot('third').image!] };
  const sent = prepareContext([first, pair], settings);
  assert.deepEqual(sent.messages.flatMap(messageImages).map(({ id }) => id), ['second', 'third']);
  assert.equal(sent.summary.omittedImages, 1);
  assert.equal(sent.summary.sentImages, 2);
  assert.equal(estimateMessageTokens(pair) - estimateMessageTokens({ ...pair, additionalImages: undefined }), 1800);
  assert.throws(() => prepareContext([pair], { ...settings, inputBudgetTokens: 4000 }), /输入预算/);
  const question = message('compare', 'user', '对比第一张和第三张图');
  const later = prepareContext([first, pair, question], settings);
  assert.deepEqual(later.messages.flatMap(messageImages).map(({ id }) => id), ['first', 'third']);
  assert.match(later.systemContext, /第 1、3 张/);
  assert.equal(later.summary.omittedImages, 1);
  const quote = { ...message('quote', 'user', '再看看'), replyToId: pair.id };
  assert.deepEqual(prepareContext([first, pair, quote], settings).messages.flatMap(messageImages), messageImages(pair));
});

test('narrows a quoted pair to the explicitly requested image when adding a third picture', () => {
  const settings = { inputBudgetTokens: 6000, autoMemory: false };
  const pair = { ...screenshot('first'), additionalImages: [screenshot('second').image!] };
  const next = { ...screenshot('third', '只对比第二张图和这张图'), replyToId: pair.id };
  const result = prepareContext([pair, next], settings);
  assert.deepEqual(result.messages.flatMap(messageImages).map(({ id }) => id), ['second', 'third']);
  assert.match(result.systemContext, /第 2、3 张/);
  assert.equal(prepareContext([pair, { ...next, image: undefined, content: '只看第一张图' }], settings).summary.sentImages, 1);
  assert.throws(() => prepareContext([pair, { ...next, content: '一起对比' }], settings), /最多发送 2 张/);
  const earlier = screenshot('earlier');
  const explicit = { ...next, content: '对比引用消息中的第二张图和这张图' };
  const quoted = prepareContext([earlier, pair, explicit], settings);
  assert.deepEqual(quoted.messages.flatMap(messageImages).map(({ id }) => id), ['second', 'third']);
  assert.match(quoted.systemContext, /第 3、4 张/);
  assert.match(quoted.messages.find((item) => item.id === pair.id)!.content, /第 2 张图/);
  const global = prepareContext([earlier, pair, { ...next, content: '对比会话第二张图和这张图' }], settings);
  assert.deepEqual(global.messages.flatMap(messageImages).map(({ id }) => id), ['first', 'third']);
});

test('charges the complete serialized attachment against the current message budget', () => {
  const question = { ...message('file', 'user', ''), file: { name: '课堂笔记.txt', text: '今天的内容\n第二行' } };
  assert.match(modelText(question), /请概括/);
  assert.ok(modelText(question).includes(JSON.stringify(question.file)));
  assert.equal(estimateMessageTokens(question), estimateMessageTokens(message('inline', 'user', modelText(question))));
  const long = { ...question, file: { ...question.file, text: '详细内容\n'.repeat(2000) } };
  assert.throws(() => prepareContext([long], { inputBudgetTokens: 2000, autoMemory: false }), /当前消息.*输入预算/);
});

test('resolves this image to the quoted screenshot when comparing two earlier pictures', () => {
  const current = { ...message('compare', 'user', '对比这张图和第二张图'), replyToId: 'first' };
  const context = prepareContext([screenshot('first'), screenshot('second'), screenshot('third'), current], createProviderState().profiles.openai);
  assert.deepEqual(context.messages.filter(({ image }) => image).map(({ id }) => id), ['first', 'second']);
  assert.match(context.systemContext, /第 1、2 张/);
});

test('reused text counts still charge for each message and its own image', () => {
  const text = '请继续分析';
  const messages = [screenshot('image', text), message('reply', 'assistant', '好的'), message('latest', 'user', text)];
  const context = prepareContext(messages, createProviderState().profiles.openai);
  assert.equal(context.summary.sentImages, 1);
  assert.equal(context.summary.estimatedTokens, messages.reduce((total, item) => total + estimateMessageTokens(item), 12));
});

test('recalls explicitly numbered images after the recent-turn window and keeps their original numbering', () => {
  const first = screenshot('first');
  const second = screenshot('second');
  const third = screenshot('third');
  const recent = Array.from({ length: 13 }, (_, index) => message(`recent-${index}`, 'user', '其他话题'));
  const question = message('compare', 'user', '对比第 1 张和第三张，不看第二张');
  const context = prepareContext([first, second, third, ...recent, question], createProviderState().profiles.openai);
  assert.deepEqual(context.messages.filter(({ image }) => image), [first, third]);
  assert.match(context.systemContext, /第 1、3 张/);
  assert.equal(context.summary.omittedImages, 1);
});

test('rejects a new image compared with two historical images before either can be omitted', () => {
  const first = screenshot('first');
  const second = screenshot('second');
  const current = screenshot('current', '对比这张图和前两张截图');
  const settings = createProviderState().profiles.openai;
  assert.throws(() => prepareContext([first, second, current], settings), /一次最多发送 2 张图片/);
  for (const content of ['对比这三张截图', '对比全部截图']) {
    assert.throws(() => prepareContext([first, second, { ...current, content }], settings), /一次最多发送 2 张图片/);
  }

  const question = { ...current, content: '对比这张图和上一张截图' };
  assert.deepEqual(prepareContext([first, second, question], settings).messages.filter(({ image }) => image), [second, question]);
  assert.throws(() => prepareContext([first, second, question], { ...settings, inputBudgetTokens: 4000 }), /图片及相关消息超出输入预算/);
});

test('leaves numbered text comparisons alone in a chat containing screenshots', () => {
  const settings = { ...createProviderState().profiles.openai, inputBudgetTokens: 2000 };
  const image = screenshot('old-image');
  for (const content of [
    '比较第一张和第三张显卡的功耗',
    '比较第1张和第3张显卡的功耗',
    '比较第二张和第三张演唱会门票的价格',
    '比较第1张和第3张中国地图的气候',
  ]) {
    const question = message('compare', 'user', content);
    const context = prepareContext([image, question], settings);
    assert.equal(context.messages.at(-1), question);
    assert.equal(context.summary.sentImages, 0);
    assert.equal(context.systemContext, '');
  }
});

test('counts explicitly numbered images and additional images before sending', () => {
  const first = screenshot('first');
  const second = screenshot('second');
  const third = screenshot('third');
  const settings = createProviderState().profiles.openai;
  const history = [first, second, third];
  for (const content of ['对比第一张截图和另外两张截图', '对比第一张和两张截图']) {
    assert.throws(() => prepareContext([...history, message('compare', 'user', content)], settings), /一次最多发送 2 张图片/);
  }
  const pair = message('compare', 'user', '对比第一张截图和另一张截图');
  assert.deepEqual(prepareContext([...history, pair], settings).messages.filter(({ image }) => image), [first, third]);
  const shorthand = message('compare', 'user', '对比这张和上张');
  assert.deepEqual(prepareContext([...history, shorthand], settings).messages.filter(({ image }) => image), [second, third]);
});

test('recalls numbered images followed by common position qualifiers', () => {
  const first = screenshot('first');
  const second = screenshot('second');
  const third = screenshot('third');
  const history = [first, second, third];
  const settings = createProviderState().profiles.openai;

  for (const qualifier of ['里的商品', '中的商品', '上的商品']) {
    const question = message('compare', 'user', `对比第 1 张和第 3 张${qualifier}`);
    const context = prepareContext([...history, question], settings);
    assert.deepEqual(context.messages.filter(({ image }) => image), [first, third]);
    assert.match(context.systemContext, /第 1、3 张/);
  }

  const missingImage = message('missing', 'user', '对比第 1 张和第 3 张里的商品');
  assert.throws(
    () => prepareContext([first, second, missingImage], settings),
    /找不到提问中引用的图片/,
  );

  const tooManyImages = message('too-many', 'user', '对比第 1 张、第 2 张和第 3 张中的商品');
  assert.throws(
    () => prepareContext([...history, tooManyImages], settings),
    /一次最多发送 2 张图片/,
  );
});

test('rejects a current message that exceeds its input allowance instead of trimming it', () => {
  const settings = createProviderState().profiles.openai;
  settings.inputBudgetTokens = 2000;
  const current = message('latest', 'user', 'important '.repeat(3000));
  assert.throws(() => prepareContext([current], settings), /超过此模型的输入预算/);
});

test('includes web evidence in the budget without trimming the current question', () => {
  const settings = { ...createProviderState().profiles.openai, inputBudgetTokens: 2000 };
  const current = message('latest', 'user', '最新补丁改了什么？');
  const evidence = '官方公告 ' + 'patch '.repeat(100);
  const plain = prepareContext([current], settings);
  const withEvidence = prepareContext([current], settings, undefined, evidence);
  assert.deepEqual(withEvidence.messages, [current]);
  assert.ok(withEvidence.summary.estimatedTokens > plain.summary.estimatedTokens);
  assert.throws(() => prepareContext([current], settings, undefined, 'patch '.repeat(2000)), /网页资料超出输入预算/);
});
