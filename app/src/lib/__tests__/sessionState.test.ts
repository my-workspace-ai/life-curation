// 오프라인 빈 세션과 로그아웃 구분 (sessionState.ts, analyzeWithAuth.ts)
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { analyzeWithAuth, type AnalyzeAuthDeps } from '../analyzeWithAuth.ts';
import { effectiveSession, parseStoredSession, sessionFollower } from '../sessionState.ts';

const raw = JSON.stringify({ access_token: 'a', refresh_token: 'r', user: { id: 'u' } });
const stored = parseStoredSession(raw);
const read = async () => stored;

test('저장한 세션의 형식을 확인한다', () => {
  assert.equal(stored?.user.id, 'u');
  for (const bad of [null, '', '{', 'null', '{"access_token":"a"}', '{"access_token":"a","refresh_token":"r","user":{}}']) assert.equal(parseStoredSession(bad), null);
});

test('로그아웃이 아닌 빈 세션이면 저장한 세션을 유지한다', async () => {
  assert.equal((await effectiveSession('INITIAL_SESSION', null, read))?.user.id, 'u');
  assert.equal(await effectiveSession('SIGNED_OUT', null, read), null);
  assert.equal(await effectiveSession('INITIAL_SESSION', null, async () => null), null);
  assert.equal(await effectiveSession(null, null, async () => { throw new Error('x'); }), null);
});

test('저장한 세션을 읽는 동안 로그아웃하면 되살리지 않는다', async () => {
  const seen: Array<string | null> = [];
  let done!: (v: typeof stored) => void;
  const follow = sessionFollower(() => new Promise((r) => (done = r)), (_e, s) => seen.push(s?.user.id ?? null));
  follow('INITIAL_SESSION', null);
  follow('SIGNED_OUT', null);
  done(stored);
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(seen, [null]);
});

const invalid = { ok: false as const, platform: null, error: { code: 'AUTH_INVALID' as const, message: '' } };
const deps = (over: Partial<AnalyzeAuthDeps>, log: string[]): AnalyzeAuthDeps => ({
  analyze: async () => invalid, getAccessToken: async () => 'a', refreshAccessToken: async () => null,
  signOut: async () => void log.push('out'), ...over,
});

test('연결 문제로 토큰을 갱신하지 못하면 로그아웃하지 않는다', async () => {
  const log: string[] = [];
  assert.equal((await analyzeWithAuth('u', deps({ keepsSession: async () => true }, log))).signedOut, false);
  assert.deepEqual(log, []);
});

test('서버가 거부했거나 새 토큰도 무효면 로그아웃한다', async () => {
  const log: string[] = [];
  assert.equal((await analyzeWithAuth('u', deps({ keepsSession: async () => false }, log))).signedOut, true);
  assert.equal((await analyzeWithAuth('u', deps({ keepsSession: async () => true, refreshAccessToken: async () => 'b' }, log))).signedOut, true);
  assert.deepEqual(log, ['out', 'out']);
});
