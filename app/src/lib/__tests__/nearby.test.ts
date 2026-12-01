import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canAddMore, canShowNearby, describeNearbyFailure, formatDistance, spokenDistance, suggestionKey } from '../nearby.ts';
import {
  createPlacesClient,
  parseNearbyBody,
  toNearbySaved,
  toNearbySuggestion,
  withPlacesAuth,
  type PlacesConfig,
  type PlacesFailure,
} from '../placesClient.ts';

type Call = { url: string; init: RequestInit };

function client(responses: Array<(() => Response) | Error>, over: Partial<PlacesConfig> = {}) {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  const c = createPlacesClient({
    supabaseUrl: 'https://abc.supabase.co',
    anonKey: 'anon-key',
    fetch: async (url, init) => {
      calls.push({ url, init });
      const next = responses.shift();
      if (!next) throw new Error('no more responses');
      if (next instanceof Error) throw next;
      return next();
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...over,
  });
  return { c, calls, sleeps };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const okBody = {
  ok: true,
  center: { place_name: '기준 카페', lat: 37.5, lng: 127.1 },
  saved: [{ id: 'pl-9', post_id: 'post-9', place_name: '예전 식당', address: '서울 송파구 1', category: '한식', lat: 37.501, lng: 127.101, distance_m: 140 }],
  suggestions: [
    { place_name: '근처 카페', address: '서울 송파구 2', category: '카페', lat: 37.502, lng: 127.102, distance_m: 230 },
    { place_name: '근처 식당', address: null, category: null, lat: 37.503, lng: 127.103, distance_m: 780 },
  ],
};

// ---- formatDistance ----

test('formatDistance: 1km 미만은 m, 이상은 소수 한 자리 km', () => {
  assert.equal(formatDistance(0), '0m');
  assert.equal(formatDistance(350), '350m');
  assert.equal(formatDistance(349.6), '350m');
  assert.equal(formatDistance(999.4), '999m');
  assert.equal(formatDistance(999.6), '1km');
  assert.equal(formatDistance(1000), '1km');
  assert.equal(formatDistance(1234), '1.2km');
  assert.equal(formatDistance(1250), '1.3km');
  assert.equal(formatDistance(9949), '9.9km');
  assert.equal(formatDistance(12345), '12km');
});

test('formatDistance: 값이 이상하면 null', () => {
  assert.equal(formatDistance(null), null);
  assert.equal(formatDistance(undefined), null);
  assert.equal(formatDistance(-1), null);
  assert.equal(formatDistance(Number.NaN), null);
  assert.equal(formatDistance(Number.POSITIVE_INFINITY), null);
});

test('spokenDistance: 화면 낭독기용 단위', () => {
  assert.equal(spokenDistance(350), '350미터');
  assert.equal(spokenDistance(1234), '1.2킬로미터');
  assert.equal(spokenDistance(null), null);
});

// ---- 화면 판단 ----

test('canShowNearby: id 와 좌표 둘 다 있어야', () => {
  assert.equal(canShowNearby({ id: 'a', lat: 37.5, lng: 127 }), true);
  assert.equal(canShowNearby({ id: 'a', lat: 0, lng: 0 }), true);
  assert.equal(canShowNearby({ id: null, lat: 37.5, lng: 127 }), false);
  assert.equal(canShowNearby({ id: '', lat: 37.5, lng: 127 }), false);
  assert.equal(canShowNearby({ id: 'a', lat: null, lng: 127 }), false);
  assert.equal(canShowNearby({ id: 'a', lat: 37.5, lng: null }), false);
});

test('suggestionKey: 같은 이름의 다른 지점은 다른 키', () => {
  const a = { place_name: '스타벅스', address: '서울 A', lat: 1, lng: 2 };
  const b = { place_name: '스타벅스', address: '서울 B', lat: 3, lng: 4 };
  assert.notEqual(suggestionKey(a), suggestionKey(b));
  assert.equal(suggestionKey(a), suggestionKey({ ...a }));
  assert.equal(suggestionKey({ place_name: 'x', address: null, lat: null, lng: null }), 'x|||');
});

test('canAddMore: 시트를 열 때 남은 자리에서 담은 수를 뺀다', () => {
  assert.equal(canAddMore(2, 0), true);
  assert.equal(canAddMore(2, 1), true);
  assert.equal(canAddMore(2, 2), false);
  assert.equal(canAddMore(0, 0), false);
});

// ---- 응답 정규화 ----

test('parseNearbyBody: 계약 형식을 그대로 옮긴다', () => {
  const r = parseNearbyBody(okBody);
  assert.ok(r);
  assert.deepEqual(r.center, { place_name: '기준 카페', lat: 37.5, lng: 127.1 });
  assert.equal(r.saved.length, 1);
  assert.deepEqual(r.saved[0], {
    id: 'pl-9',
    post_id: 'post-9',
    place_name: '예전 식당',
    address: '서울 송파구 1',
    category: '한식',
    lat: 37.501,
    lng: 127.101,
    distance_m: 140,
  });
  assert.deepEqual(r.suggestions[1], { place_name: '근처 식당', address: null, category: null, lat: 37.503, lng: 127.103, distance_m: 780 });
});

test('parseNearbyBody: saved·suggestions 가 배열이 아니면 null', () => {
  assert.equal(parseNearbyBody({ ok: true, saved: [], suggestions: null }), null);
  assert.equal(parseNearbyBody({ ok: true, suggestions: [] }), null);
  assert.equal(parseNearbyBody({ ok: true, saved: {}, suggestions: [] }), null);
});

test('parseNearbyBody: center 가 어긋나면 center 만 null, 빈 배열은 그대로', () => {
  const r = parseNearbyBody({ ok: true, center: { place_name: 'x' }, saved: [], suggestions: [] });
  assert.deepEqual(r, { center: null, saved: [], suggestions: [] });
});

test('toNearbySaved: 이동에 필요한 id·post_id·이름이 없으면 뺀다', () => {
  assert.equal(toNearbySaved({ post_id: 'p', place_name: 'A' }), null);
  assert.equal(toNearbySaved({ id: 'a', place_name: 'A' }), null);
  assert.equal(toNearbySaved({ id: 'a', post_id: 'p', place_name: ' ' }), null);
  assert.equal(toNearbySaved('x'), null);
  const s = toNearbySaved({ id: 'a', post_id: 'p', place_name: 'A', lat: 1, distance_m: -5 });
  assert.deepEqual(s, { id: 'a', post_id: 'p', place_name: 'A', address: null, category: null, lat: null, lng: null, distance_m: null });
});

test('toNearbySuggestion: 거리가 숫자가 아니면 null, 이름 없으면 제외', () => {
  assert.deepEqual(toNearbySuggestion({ place_name: 'A', distance_m: '120' }), {
    place_name: 'A',
    address: null,
    category: null,
    lat: null,
    lng: null,
    distance_m: null,
  });
  assert.equal(toNearbySuggestion({ address: '서울' }), null);
});

// ---- 클라이언트 ----

test('nearby: 본문은 action·placeId, 성공이면 정규화한 결과', async () => {
  const { c, calls } = client([json(200, { ...okBody, saved: [...okBody.saved, { place_name: 'id 없음' }] })]);
  const r = await c.nearby('pl-1', 'user-token');
  assert.equal(calls[0].url, 'https://abc.supabase.co/functions/v1/places');
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { action: 'nearby', placeId: 'pl-1' });
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, 'Bearer user-token');
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.saved.length, 1);
  assert.equal(r.suggestions.length, 2);
  assert.equal(r.center?.place_name, '기준 카페');
});

test('nearby: 둘 다 빈 배열이어도 성공', async () => {
  const { c } = client([json(200, { ok: true, center: okBody.center, saved: [], suggestions: [] })]);
  const r = await c.nearby('pl-1', 't');
  assert.deepEqual(r, { ok: true, center: okBody.center, saved: [], suggestions: [] });
});

test('nearby: 형식이 어긋나면 INVALID_RESPONSE', async () => {
  const { c } = client([json(200, { ok: true, center: okBody.center, saved: [] })]);
  const r = await c.nearby('pl-1', 't');
  assert.equal((r as PlacesFailure).error.code, 'INVALID_RESPONSE');
});

test('nearby: 계약 오류 코드는 그대로 (좌표 없음 400, 남의 장소 404, 429 Retry-After)', async () => {
  const { c } = client([
    json(400, { ok: false, error: { code: 'BAD_REQUEST', message: '좌표가 없는 장소예요' } }),
    json(404, { ok: false, error: { code: 'NOT_FOUND', message: 'x' } }),
    json(429, { ok: false, error: { code: 'RATE_LIMITED', message: '1시간 뒤 다시' } }, { 'retry-after': '120' }),
  ]);
  const a = (await c.nearby('pl-1', 't')) as PlacesFailure;
  assert.equal(a.error.code, 'BAD_REQUEST');
  assert.equal(a.error.message, '좌표가 없는 장소예요');
  assert.equal(((await c.nearby('pl-1', 't')) as PlacesFailure).error.code, 'NOT_FOUND');
  const rl = (await c.nearby('pl-1', 't')) as PlacesFailure;
  assert.equal(rl.error.code, 'RATE_LIMITED');
  assert.equal(rl.retryAfterSeconds, 120);
});

test('nearby: 계약 형식이 아닌 404 는 NOT_DEPLOYED', async () => {
  const { c } = client([() => new Response('Not Found', { status: 404 })]);
  const r = (await c.nearby('pl-1', 't')) as PlacesFailure;
  assert.equal(r.error.code, 'NOT_DEPLOYED');
});

test('nearby: 네트워크 오류는 짧게 다시 보낸다 (읽기 전용)', async () => {
  const { c, calls, sleeps } = client([new TypeError('Network request failed'), json(200, okBody)]);
  const r = await c.nearby('pl-1', 't');
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(sleeps, [700]);
});

test('nearby: 네트워크 오류가 계속되면 NETWORK_ERROR (재시도 2번까지)', async () => {
  const e = () => new TypeError('Network request failed');
  const { c, calls } = client([e(), e(), e()]);
  const r = (await c.nearby('pl-1', 't')) as PlacesFailure;
  assert.equal(r.error.code, 'NETWORK_ERROR');
  assert.equal(calls.length, 3);
});

test('nearby: AUTH_REQUIRED 면 세션을 새로 고쳐 한 번 더', async () => {
  const { c, calls } = client([json(401, { ok: false, error: { code: 'AUTH_REQUIRED', message: 'x' } }), json(200, okBody)]);
  const r = await withPlacesAuth((t) => c.nearby('pl-1', t), {
    getAccessToken: async () => 'old',
    refreshAccessToken: async () => 'new',
  });
  assert.equal(r.ok, true);
  assert.equal((calls[1].init.headers as Record<string, string>).Authorization, 'Bearer new');
});

// ---- 오류 문구 ----

test('describeNearbyFailure: SERVICE_UNAVAILABLE 은 다시 시도 가능한 문구', () => {
  const d = describeNearbyFailure({ ok: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'raw' } });
  assert.equal(d.retryable, true);
  assert.match(d.message, /다시 시도/);
  assert.doesNotMatch(d.message, /raw/);
});

test('describeNearbyFailure: 주변 보기에 맞춘 제목, 재시도 여부는 장소 편집과 같다', () => {
  const bad = describeNearbyFailure({ ok: false, error: { code: 'BAD_REQUEST', message: '좌표 없음' } });
  assert.equal(bad.title, '주변 장소를 볼 수 없어요');
  assert.equal(bad.retryable, false);
  assert.equal(describeNearbyFailure({ ok: false, error: { code: 'NOT_DEPLOYED', message: '' } }).title, '주변 보기를 아직 쓸 수 없어요');
  const rl = describeNearbyFailure({ ok: false, error: { code: 'RATE_LIMITED', message: '10분 뒤 다시 해 주세요.' } });
  assert.equal(rl.message, '10분 뒤 다시 해 주세요.');
  assert.equal(rl.retryable, true);
  assert.equal(describeNearbyFailure({ ok: false, error: { code: 'NETWORK_ERROR', message: '네트워크 오류: x' } }).retryable, true);
});
