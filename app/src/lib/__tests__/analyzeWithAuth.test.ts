import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AnalyzeOptions, AnalyzeOutcome } from '../analyzeClient.ts';
import { analyzeWithAuth, type AnalyzeAuthDeps } from '../analyzeWithAuth.ts';

const OK: AnalyzeOutcome = {
  ok: true,
  platform: 'youtube',
  sourceUrl: 'https://www.youtube.com/watch?v=x',
  caption: '',
  thumbnailUrl: null,
  places: [],
  saved: null,
};
const AUTH_INVALID: AnalyzeOutcome = {
  ok: false,
  platform: null,
  error: { code: 'AUTH_INVALID', message: 'expired' },
};
const LLM_FAILED: AnalyzeOutcome = { ok: false, platform: 'youtube', error: { code: 'LLM_FAILED', message: 'x' } };

function deps(opts: {
  token: string | null;
  refreshed?: string | null;
  responses: (token: string | undefined) => AnalyzeOutcome;
  refreshThrows?: boolean;
}) {
  const calls: (string | undefined)[] = [];
  let signedOut = 0;
  let refreshed = 0;
  const d: AnalyzeAuthDeps = {
    analyze: async (_url: string, o?: AnalyzeOptions) => {
      const t = o?.accessToken ?? undefined;
      calls.push(t);
      return opts.responses(t);
    },
    getAccessToken: async () => opts.token,
    refreshAccessToken: async () => {
      refreshed++;
      if (opts.refreshThrows) throw new Error('boom');
      return opts.refreshed ?? null;
    },
    signOut: async () => {
      signedOut++;
    },
  };
  return { d, calls, get signedOut() { return signedOut; }, get refreshed() { return refreshed; } };
}

test('비로그인: 토큰 없이 한 번만 호출', async () => {
  const h = deps({ token: null, responses: () => OK });
  const r = await analyzeWithAuth('u', h.d);
  assert.deepEqual(h.calls, [undefined]);
  assert.equal(r.authed, false);
  assert.equal(r.signedOut, false);
  assert.equal(r.outcome, OK);
});

test('로그인: 사용자 토큰으로 호출, 성공하면 authed', async () => {
  const h = deps({ token: 'T1', responses: () => OK });
  const r = await analyzeWithAuth('u', h.d);
  assert.deepEqual(h.calls, ['T1']);
  assert.equal(r.authed, true);
  assert.equal(h.refreshed, 0);
});

test('로그인 + 다른 오류(LLM_FAILED)는 재시도·로그아웃 없이 그대로', async () => {
  const h = deps({ token: 'T1', responses: () => LLM_FAILED });
  const r = await analyzeWithAuth('u', h.d);
  assert.deepEqual(h.calls, ['T1']);
  assert.equal(r.outcome, LLM_FAILED);
  assert.equal(r.authed, true);
  assert.equal(h.signedOut, 0);
});

test('AUTH_INVALID → 세션 갱신 후 새 토큰으로 한 번 재시도', async () => {
  const h = deps({ token: 'OLD', refreshed: 'NEW', responses: (t) => (t === 'OLD' ? AUTH_INVALID : OK) });
  const r = await analyzeWithAuth('u', h.d);
  assert.deepEqual(h.calls, ['OLD', 'NEW']);
  assert.equal(r.authed, true);
  assert.equal(r.signedOut, false);
  assert.equal(h.signedOut, 0);
});

test('갱신 후에도 AUTH_INVALID → 로그아웃 후 비로그인으로 분석', async () => {
  const h = deps({ token: 'OLD', refreshed: 'NEW', responses: (t) => (t ? AUTH_INVALID : OK) });
  const r = await analyzeWithAuth('u', h.d);
  assert.deepEqual(h.calls, ['OLD', 'NEW', undefined]);
  assert.equal(h.signedOut, 1);
  assert.equal(r.authed, false);
  assert.equal(r.signedOut, true);
  assert.equal(r.outcome, OK);
});

test('갱신 실패(null·예외) → 바로 로그아웃 후 비로그인', async () => {
  for (const refreshThrows of [false, true]) {
    const h = deps({ token: 'OLD', refreshed: null, refreshThrows, responses: (t) => (t ? AUTH_INVALID : OK) });
    const r = await analyzeWithAuth('u', h.d);
    assert.deepEqual(h.calls, ['OLD', undefined]);
    assert.equal(h.signedOut, 1);
    assert.equal(r.signedOut, true);
  }
});
