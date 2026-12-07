import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isNaverListOff,
  naverEntryVisible,
  parseStatusBody,
  NAVER_LIST_OFF,
  NAVER_LIST_STATUS_TIMEOUT_MS,
} from '../naverList.ts';
import { createPlacesClient, type PlacesConfig } from '../placesClient.ts';

type Call = { url: string; init: RequestInit };

function client(respond: (init: RequestInit) => Promise<Response>, over: Partial<PlacesConfig> = {}) {
  const calls: Call[] = [];
  const c = createPlacesClient({
    supabaseUrl: 'https://abc.supabase.co',
    anonKey: 'anon-key',
    fetch: async (url, init) => {
      calls.push({ url, init });
      return respond(init);
    },
    sleep: async () => {},
    ...over,
  });
  return { c, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// ---- 순수 판정 ----

test('parseStatusBody: enabled 가 불리언일 때만 값, 아니면 null', () => {
  assert.equal(parseStatusBody({ ok: true, enabled: true }), true);
  assert.equal(parseStatusBody({ ok: true, enabled: false }), false);
  assert.equal(parseStatusBody({ ok: true, enabled: 1 }), null);
  assert.equal(parseStatusBody({ ok: true, enabled: 'true' }), null);
  assert.equal(parseStatusBody({ ok: true }), null);
});

test('naverEntryVisible: 켜져 있다고 분명히 답한 때만 보인다', () => {
  assert.equal(naverEntryVisible({ ok: true, enabled: true }), true);
  assert.equal(naverEntryVisible({ ok: true, enabled: false }), false);
  assert.equal(naverEntryVisible({ ok: false }), false);
  assert.equal(naverEntryVisible(null), false);
  assert.equal(naverEntryVisible(undefined), false);
});

test('isNaverListOff: NAVER_LIST_UNAVAILABLE 만 꺼짐으로 본다', () => {
  assert.equal(isNaverListOff({ error: { code: 'NAVER_LIST_UNAVAILABLE', message: '' } }), true);
  assert.equal(isNaverListOff({ error: { code: 'SERVICE_UNAVAILABLE', message: '' } }), false);
  assert.equal(isNaverListOff({ error: { code: 'NAVER_FAILED', message: '' } }), false);
  assert.equal(isNaverListOff({ error: { code: 'TIMEOUT', message: '' } }), false);
});

test('꺼짐 화면 문구: 버튼 하나, 다른 장소는 그대로라는 안내', () => {
  assert.equal(NAVER_LIST_OFF.title, '지금은 네이버 리스트를 가져올 수 없어요');
  assert.match(NAVER_LIST_OFF.body, /잠시 뒤 다시 해 주세요/);
  assert.match(NAVER_LIST_OFF.body, /다른 장소는 그대로/);
  assert.equal(NAVER_LIST_OFF.button, '확인');
});

// ---- 클라이언트 ----

test('naverListStatus: 비로그인이면 Authorization 없이 apikey 만 보낸다', async () => {
  const { c, calls } = client(async () => json(200, { ok: true, enabled: true }));
  const r = await c.naverListStatus(null);
  assert.deepEqual(r, { ok: true, enabled: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://abc.supabase.co/functions/v1/places');
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers.apikey, 'anon-key');
  assert.equal('Authorization' in headers, false);
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { action: 'naver-list-status' });
});

test('naverListStatus: 로그인했으면 토큰을 함께 보낸다', async () => {
  const { c, calls } = client(async () => json(200, { ok: true, enabled: false }));
  const r = await c.naverListStatus('user-token');
  assert.deepEqual(r, { ok: true, enabled: false });
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, 'Bearer user-token');
});

test('naverListStatus: enabled 형식이 틀리면 INVALID_RESPONSE → 숨김', async () => {
  const { c } = client(async () => json(200, { ok: true, enabled: 'yes' }));
  const r = await c.naverListStatus(null);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error.code, 'INVALID_RESPONSE');
  assert.equal(naverEntryVisible(r), false);
});

test('naverListStatus: 액션이 없는 서버(BAD_REQUEST)·404 면 숨김', async () => {
  const bad = client(async () => json(400, { ok: false, error: { code: 'BAD_REQUEST', message: 'action must be one of ...' } }));
  assert.equal(naverEntryVisible(await bad.c.naverListStatus(null)), false);
  const missing = client(async () => new Response('Not Found', { status: 404 }));
  assert.equal(naverEntryVisible(await missing.c.naverListStatus(null)), false);
});

test('naverListStatus: 네트워크 오류는 다시 보내지 않고 숨김', async () => {
  const { c, calls } = client(async () => {
    throw new TypeError('Network request failed');
  });
  const r = await c.naverListStatus(null);
  assert.equal(calls.length, 1);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error.code, 'NETWORK_ERROR');
});

test('naverListStatus: 3초 안에 답이 없으면 TIMEOUT', async () => {
  assert.equal(NAVER_LIST_STATUS_TIMEOUT_MS, 3_000);
  const started = Date.now();
  const { c } = client(
    (init) =>
      new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      }),
  );
  const r = await c.naverListStatus(null);
  const waited = Date.now() - started;
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error.code, 'TIMEOUT');
  assert.ok(waited >= 2_900 && waited < 4_500, `waited ${waited}ms`);
});

test('preview·import 의 503 NAVER_LIST_UNAVAILABLE 은 계약 코드로 그대로 받는다', async () => {
  const body = { ok: false, error: { code: 'NAVER_LIST_UNAVAILABLE', message: '지금은 쓸 수 없어요' } };
  const { c } = client(async () => json(503, body));
  const p = await c.naverListPreview('https://naver.me/abcd', 'token');
  assert.equal(p.ok, false);
  if (!p.ok) {
    assert.equal(p.error.code, 'NAVER_LIST_UNAVAILABLE');
    assert.equal(p.error.httpStatus, 503);
    assert.equal(isNaverListOff(p), true);
  }
  const i = await c.naverListImport('https://naver.me/abcd', 'token');
  assert.equal(i.ok, false);
  if (!i.ok) assert.equal(isNaverListOff(i), true);
});
