import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AnalyzeOptions, AnalyzeOutcome } from '../analyzeClient.ts';
import { withNetworkRetry } from '../networkRetry.ts';

const OK: AnalyzeOutcome = {
  ok: true,
  platform: 'youtube',
  sourceUrl: 'https://www.youtube.com/watch?v=x',
  caption: '',
  thumbnailUrl: null,
  places: [],
  saved: null,
};
const NETWORK: AnalyzeOutcome = { ok: false, platform: null, error: { code: 'NETWORK_ERROR', message: 'Network request failed' } };
const TIMEOUT: AnalyzeOutcome = { ok: false, platform: null, error: { code: 'TIMEOUT', message: 'x' } };

function scripted(outcomes: AnalyzeOutcome[]) {
  const calls: (AnalyzeOptions | undefined)[] = [];
  const analyze = async (_url: string, opts?: AnalyzeOptions) => {
    calls.push(opts);
    return outcomes[Math.min(calls.length - 1, outcomes.length - 1)];
  };
  const waits: number[] = [];
  const sleep = async (ms: number) => {
    waits.push(ms);
  };
  return { analyze, calls, waits, sleep };
}

test('NETWORK_ERROR 뒤 성공하면 성공을 돌려준다', async () => {
  const s = scripted([NETWORK, OK]);
  const res = await withNetworkRetry(s.analyze, { delaysMs: [700, 2000], sleep: s.sleep })('u', { accessToken: 't' });
  assert.equal(res.ok, true);
  assert.equal(s.calls.length, 2);
  assert.deepEqual(s.waits, [700]);
  assert.deepEqual(s.calls[1], { accessToken: 't' });
});

test('NETWORK_ERROR가 계속되면 지정한 횟수만 재시도하고 마지막 실패를 돌려준다', async () => {
  const s = scripted([NETWORK]);
  const res = await withNetworkRetry(s.analyze, { delaysMs: [700, 2000], sleep: s.sleep })('u');
  assert.equal(res.ok, false);
  assert.equal(s.calls.length, 3);
  assert.deepEqual(s.waits, [700, 2000]);
});

test('NETWORK_ERROR가 아닌 실패는 재시도하지 않는다', async () => {
  const s = scripted([TIMEOUT, OK]);
  const res = await withNetworkRetry(s.analyze, { delaysMs: [700, 2000], sleep: s.sleep })('u');
  assert.equal(res.ok, false);
  assert.equal(s.calls.length, 1);
  assert.deepEqual(s.waits, []);
});

test('첫 요청이 성공하면 기다리지 않는다', async () => {
  const s = scripted([OK]);
  await withNetworkRetry(s.analyze, { delaysMs: [700, 2000], sleep: s.sleep })('u');
  assert.equal(s.calls.length, 1);
  assert.deepEqual(s.waits, []);
});
