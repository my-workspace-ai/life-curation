// analyze(url, { accessToken }) 헤더와 saved 정규화. env 를 먼저 넣고 import 한다 (모듈 로드 시 읽음)
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://abc.supabase.co';
process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = 'sb_publishable_TEST';
const { analyze, describeFailure, isRetryable, savedOf } = await import('../analyzeClient.ts');

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stub(status: number, body: unknown) {
  const seen: Record<string, string>[] = [];
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    seen.push({ ...(init?.headers as Record<string, string>) });
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return seen;
}

const success = (saved: unknown) => ({
  ok: true,
  platform: 'youtube',
  sourceUrl: 'https://www.youtube.com/watch?v=x',
  caption: 'c',
  thumbnailUrl: null,
  places: [],
  saved,
});

test('accessToken 이 있으면 Authorization 은 사용자 토큰, apikey 는 anon 키', async () => {
  const seen = stub(200, success(null));
  await analyze('https://youtu.be/x', { accessToken: 'user.jwt.token' });
  assert.equal(seen[0].Authorization, 'Bearer user.jwt.token');
  assert.equal(seen[0].apikey, 'sb_publishable_TEST');
});

test('accessToken 이 없으면(null·빈 문자열 포함) anon 키', async () => {
  for (const opts of [undefined, {}, { accessToken: null }, { accessToken: '' }]) {
    const seen = stub(200, success(null));
    await analyze('https://youtu.be/x', opts);
    assert.equal(seen[0].Authorization, 'Bearer sb_publishable_TEST');
  }
});

test('saved 정규화: 올바르면 그대로, 없거나 어긋나면 null', async () => {
  stub(200, success({ postId: 'p-1', existing: true }));
  const r = await analyze('https://youtu.be/x');
  if (!r.ok) throw new Error('expected ok');
  assert.deepEqual(r.saved, { postId: 'p-1', existing: true });

  for (const bad of [undefined, null, 'x', { postId: '', existing: false }, { postId: 'p', existing: 'no' }, { existing: false }]) {
    stub(200, success(bad));
    const b = await analyze('https://youtu.be/x');
    if (!b.ok) throw new Error('expected ok');
    assert.equal(b.saved, null, JSON.stringify(bad));
  }
});

test('savedOf 단독', () => {
  assert.deepEqual(savedOf({ postId: 'a', existing: false }), { postId: 'a', existing: false });
  assert.equal(savedOf([]), null);
});

test('AUTH_INVALID 401 은 계약 응답 그대로 (UNAUTHORIZED 로 바꾸지 않음), 재시도 불가·제목', async () => {
  stub(401, { ok: false, platform: null, error: { code: 'AUTH_INVALID', message: 'token expired' } });
  const r = await analyze('https://youtu.be/x', { accessToken: 't' });
  if (r.ok) throw new Error('expected failure');
  assert.equal(r.error.code, 'AUTH_INVALID');
  const d = describeFailure(r);
  assert.match(d.title, /로그인/);
  assert.equal(d.retryable, false);
  assert.equal(isRetryable('AUTH_INVALID'), false);
});
