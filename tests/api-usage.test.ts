import assert from 'node:assert/strict';
import test from 'node:test';
import { appendApiUsage, readApiUsage, reportedTokens, summarizeUsage, usageEntry, usageForPeriod } from '../src/lib/api-usage';
import { createHistoryWriteQueue } from '../src/lib/history-records';
import { readChatStream, rejectsUsageOption } from '../src/lib/openai-protocol';

test('normalizes model-reported token counts and distinguishes missing data from actual zero', () => {
  assert.deepEqual(reportedTokens({ input_tokens: 42, output_tokens: 7 }), { input: 42, output: 7 });
  assert.deepEqual(reportedTokens({ prompt_tokens: 10, completion_tokens: 0 }), { input: 10, output: 0 });
  for (const invalid of [undefined, null, { total_tokens: 5 }, { input_tokens: 1 }, { input_tokens: '1', output_tokens: 2 },
    { prompt_tokens: -2, completion_tokens: 1 }, { prompt_tokens: 1, completion_tokens: 1.5 }]) {
    assert.equal(reportedTokens(invalid), undefined);
  }
});

test('aggregates by local day, provider and model, retaining only 90 days of numeric usage', async () => {
  let data: string | null = null;
  const store = {
    async getItem() { return data; },
    async setItem(_key: string, value: string) { data = value; },
  };
  const date = new Date(2026, 11, 15, 0, 10);
  const usage = { prompt_tokens: 9, completion_tokens: 8, content: 'sensitive text' };
  const now = usageEntry('openai', 'model', usage, [], date);
  const start = new Date(2026, 8, 1);
  await appendApiUsage(store, usageEntry('openai', 'expired', usage, [], start), start);
  const enqueue = createHistoryWriteQueue();
  await Promise.all([
    now, now, usageEntry('openai', 'model', undefined, [], date),
    usageEntry('openai', 'model', usage, [], new Date(2026, 11, 14)),
    usageEntry('deepseek', 'model', usage, [], new Date(2026, 10, 30)),
    usageEntry('openai', 'model-key-value', usage, ['key-value'], new Date(2026, 10, 30)),
  ].map((entry) => enqueue(() => appendApiUsage(store, entry, date))));
  assert.doesNotMatch(String(data), /sensitive text|key-value|expired/);
  const rows = await readApiUsage(store, date);
  assert.equal(rows.length, 4);
  assert.deepEqual(summarizeUsage(rows, '今天', date), [
    { provider: 'openai', model: 'model', responses: 3, reported: 2, input: 18, output: 16 },
  ]);
  assert.equal(summarizeUsage(rows, '本月', date)[0].input, 27);
  assert.deepEqual(usageForPeriod(rows, '本月', date).map((row) => row.day), ['2026-12-15', '2026-12-14']);
  assert.equal(summarizeUsage(rows, '近 90 天', date).length, 3);
  assert.equal(summarizeUsage(rows, '今天', date)[0].input, 18);
  data = 'bad record';
  await assert.rejects(appendApiUsage(store, now, date));
  assert.equal(data, 'bad record');
});

test('reads the final usage chunk after finish_reason and only falls back on explicit option rejection', async () => {
  const usage = { prompt_tokens: 10, completion_tokens: 7 };
  const response = new Response([
    { choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }], usage: {} }, { choices: [], usage },
  ].map((part) => `data: ${JSON.stringify(part)}\n\n`).join('') + 'data: [DONE]\n\n');
  const reports: unknown[] = [];
  const text: string[] = [];
  await readChatStream(response.body, new AbortController().signal, (value) => text.push(value), (value) => reports.push(value));
  assert.deepEqual(text, ['OK']);
  assert.deepEqual(reports, [usage]);
  assert.equal(rejectsUsageOption(400, { param: 'stream_options.include_usage' }), true);
  assert.equal(rejectsUsageOption(401, { message: 'stream_options' }), false);
  assert.equal(rejectsUsageOption(400, { param: 'model' }), false);
  assert.equal(rejectsUsageOption(400, { param: 'model', message: 'model missing, stream_options set' }), false);
});

test('a reset after finish only loses usage, while early resets, cancellation and truncation fail', async () => {
  function interrupted(reason?: string, abort?: AbortController) {
    const choice = { delta: { content: '正文' }, finish_reason: reason };
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [choice] })}\n\n`));
      },
      pull(controller) {
        abort?.abort();
        controller.error(new Error('connection reset'));
      },
    });
  }
  const signal = new AbortController().signal;
  const reports: unknown[] = [];
  const record = (value: unknown) => reports.push(value);
  const output: string[] = [];
  await readChatStream(interrupted('stop'), signal, (text) => output.push(text), record);
  assert.deepEqual(output, ['正文']);
  assert.deepEqual(reports, []);
  await assert.rejects(readChatStream(interrupted(), signal, () => {}, record), /connection reset/);
  await assert.rejects(readChatStream(interrupted('length'), signal, () => {}, record), /长度上限/);
  const abort = new AbortController();
  await assert.rejects(readChatStream(interrupted('stop', abort), abort.signal, () => {}, record), { name: 'AbortError' });
});
