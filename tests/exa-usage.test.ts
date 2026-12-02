import assert from 'node:assert/strict';
import test from 'node:test';

import { EXA_USAGE_KEY, exaUsageCount, readExaUsage, reserveExaSearch } from '../src/lib/exa-usage';
import { createHistoryWriteQueue } from '../src/lib/history-records';

const december = new Date('2026-12-31T23:59:59Z');
const january = new Date('2027-01-01T00:00:00Z');

function usageStore(initial: string | null = null) {
  let data = initial;
  return {
    getItem: async (key: string) => { assert.equal(key, EXA_USAGE_KEY); return data; },
    setItem: async (key: string, value: string) => { assert.equal(key, EXA_USAGE_KEY); data = value; },
  };
}

test('persists the count before the request and enforces a shared local limit', async () => {
  const store = usageStore();
  const signal = new AbortController().signal;
  const enqueue = createHistoryWriteQueue();
  const reserve = () => enqueue(() => reserveExaSearch(store, 1, signal, december));
  const first = reserve();
  const second = assert.rejects(reserve(), /已达到本机/);
  assert.deepEqual(await first, { month: '2026-12', count: 1 });
  await second;
  assert.deepEqual(await readExaUsage(store, december), { month: '2026-12', count: 1 });
});

test('resets the displayed and recorded count at a UTC month boundary without reopening the previous month', async () => {
  const store = usageStore('{"month":"2026-12","count":2000}');
  const signal = new AbortController().signal;
  assert.equal(exaUsageCount(await readExaUsage(store), january), 0);
  assert.deepEqual(await reserveExaSearch(store, 1, signal, january), { month: '2027-01', count: 1 });
  await assert.rejects(reserveExaSearch(store, 1, signal, december), /已达到本机/);
});

test('keeps corrupt counters intact and refuses reservations after write failures or cancellation', async () => {
  const controller = new AbortController();
  const corrupt = usageStore('{"month":"2026-13","count":0}');
  await assert.rejects(reserveExaSearch(corrupt, 1, controller.signal), /无法读取/);
  assert.equal(await corrupt.getItem(EXA_USAGE_KEY), '{"month":"2026-13","count":0}');
  const failed = { ...usageStore(), setItem: async () => { throw new Error('disk full'); } };
  await assert.rejects(reserveExaSearch(failed, 1, controller.signal), /无法保存/);
  controller.abort();
  const store = usageStore();
  await assert.rejects(reserveExaSearch(store, 1, controller.signal), { name: 'AbortError' });
  assert.equal(await store.getItem(EXA_USAGE_KEY), null);
});
