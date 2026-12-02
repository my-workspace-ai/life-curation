import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeFailure, parseRetryAfter, isRetryable, placesOf, safeHttpsUrl, safeMapUrl, TIMEOUT_MS, type FailureCode } from '../analyzeClient.ts';

test('타임아웃은 45초 (백엔드 Claude 20초 + 캡션 수집 10초 + 여유)', () => {
  assert.equal(TIMEOUT_MS, 45_000);
});

test('재시도해도 소용없는 오류는 retryable=false', () => {
  const never: FailureCode[] = ['UNSUPPORTED_URL', 'BAD_REQUEST', 'CONFIG_MISSING', 'UNAUTHORIZED'];
  for (const code of never) assert.equal(isRetryable(code), false, code);
});

test('일시적일 수 있는 오류는 retryable=true', () => {
  const maybe: FailureCode[] = ['CAPTION_FETCH_FAILED', 'LLM_FAILED', 'TIMEOUT', 'NETWORK_ERROR', 'INVALID_RESPONSE'];
  for (const code of maybe) assert.equal(isRetryable(code), true, code);
});

test('describeFailure: 원인이 드러나는 제목 + 서버 메시지 유지', () => {
  const d = describeFailure({
    ok: false,
    platform: null,
    error: { code: 'UNAUTHORIZED', message: 'HTTP 401', httpStatus: 401 },
  });
  assert.equal(d.title, '앱 설정(Supabase 키)을 확인하세요');
  assert.equal(d.message, 'HTTP 401');
  assert.equal(d.retryable, false);

  const u = describeFailure({
    ok: false,
    platform: null,
    error: { code: 'UNSUPPORTED_URL', message: 'naver blog' },
  });
  assert.match(u.title, /지원하지 않는 링크/);
  assert.equal(u.retryable, false);
});

test('describeFailure: hint 는 사용자가 할 일, 원문은 message 에 남김', () => {
  const n = describeFailure({ ok: false, platform: null, error: { code: 'NETWORK_ERROR', message: '네트워크 오류: TypeError' } });
  assert.equal(n.hint, '인터넷 연결을 확인한 뒤 다시 시도해 주세요.');
  assert.equal(n.message, '네트워크 오류: TypeError');

  // 서버 메시지가 다시 할 시점을 알려 주는 RATE_LIMITED 와 개발자용 설정 오류는 원문을 그대로 쓴다
  const r = describeFailure({ ok: false, platform: null, error: { code: 'RATE_LIMITED', message: '1시간 뒤 다시 시도해 주세요' } });
  assert.equal(r.hint, '1시간 뒤 다시 시도해 주세요');
  const u = describeFailure({ ok: false, platform: null, error: { code: 'UNAUTHORIZED', message: 'HTTP 401', httpStatus: 401 } });
  assert.equal(u.hint, 'HTTP 401');
});

const R = { place_name: 'A', address: '부산 기장', category: '카페', recommended_menu: ['라떼'], mood: null };

test('placesOf: places 배열 그대로 (좌표 포함)', () => {
  const places = placesOf({ places: [{ ...R, lat: 35.1, lng: 129.1 }, { ...R, place_name: 'B', lat: null, lng: null }] });
  assert.deepEqual(places.map((p) => [p.place_name, p.lat, p.lng]), [['A', 35.1, 129.1], ['B', null, null]]);
});

test('placesOf: 구버전 서버 응답(result만) → 1개, place_name null 이면 0개', () => {
  assert.deepEqual(placesOf({ result: R }), [{ ...R, lat: null, lng: null, naver_map_url: null, kakao_map_url: null }]);
  assert.deepEqual(placesOf({ result: { ...R, place_name: null } }), []);
  assert.deepEqual(placesOf({}), []);
});

test('placesOf: places 가 있으면 result 는 무시, 형식이 어긋난 항목·필드는 걸러냄', () => {
  const places = placesOf({
    places: [null, 'x', { place_name: '' }, { place_name: 'C', address: 3, recommended_menu: ['a', 1, ''], lat: 1, lng: 'x' }],
    result: R,
  });
  assert.deepEqual(places, [
    { place_name: 'C', address: null, category: null, recommended_menu: ['a'], mood: null, lat: null, lng: null, naver_map_url: null, kakao_map_url: null },
  ]);
});

test('placesOf: 지도 링크는 허용 호스트 https 만 통과', () => {
  const [p] = placesOf({
    places: [{ ...R, naver_map_url: 'https://map.naver.com/p/search/A', kakao_map_url: 'https://evil.example/link/search/A' }],
  });
  assert.equal(p.naver_map_url, 'https://map.naver.com/p/search/A');
  assert.equal(p.kakao_map_url, null);
});

test('safeMapUrl: 스킴·호스트·계정정보·포트 검사', () => {
  const host = 'map.kakao.com';
  assert.equal(safeMapUrl('https://map.kakao.com/link/map/A,1,2', host), 'https://map.kakao.com/link/map/A,1,2');
  for (const bad of [
    'http://map.kakao.com/link/search/A',
    'javascript:alert(1)',
    'https://map.kakao.com.evil.example/',
    'https://user@map.kakao.com/',
    'https://map.kakao.com:8443/',
    'kakaomap://search?q=A',
    'not a url',
    3,
    null,
  ]) {
    assert.equal(safeMapUrl(bad, host), null, String(bad));
  }
});

test('safeHttpsUrl: https 만 (썸네일)', () => {
  assert.equal(safeHttpsUrl('https://i.ytimg.com/vi/x/hq.jpg'), 'https://i.ytimg.com/vi/x/hq.jpg');
  for (const bad of ['http://i.ytimg.com/x.jpg', 'data:image/png;base64,AA', 'file:///etc/passwd', 'https://u:p@x.com/a.jpg', '', null, 1]) {
    assert.equal(safeHttpsUrl(bad), null, String(bad));
  }
});

test('describeFailure: RATE_LIMITED(429) 는 서버 메시지(언제 다시 할지) 유지, 나중에 재시도 가능', () => {
  const d = describeFailure({
    ok: false,
    platform: 'youtube',
    error: { code: 'RATE_LIMITED', message: '요청이 너무 많아요. 50분 뒤에 다시 시도해 주세요' },
  });
  assert.equal(d.title, '잠시 후 다시 시도해 주세요');
  assert.equal(d.message, '요청이 너무 많아요. 50분 뒤에 다시 시도해 주세요');
  assert.equal(d.code, 'RATE_LIMITED');
  assert.equal(d.retryable, true);
});

test('parseRetryAfter: 초 단위 정수만', () => {
  assert.equal(parseRetryAfter('3000'), 3000);
  assert.equal(parseRetryAfter(' 60 '), 60);
  assert.equal(parseRetryAfter(null), undefined);
  assert.equal(parseRetryAfter(''), undefined);
  assert.equal(parseRetryAfter('Wed, 21 Oct 2026 07:28:00 GMT'), undefined);
  assert.equal(parseRetryAfter('-5'), undefined);
});

test('describeFailure: RATE_LIMITED 는 Retry-After 1시간 이내면 재시도 가능, 더 길면(일일·전체 한도) 불가', () => {
  const f = (retryAfterSeconds?: number) =>
    describeFailure({ ok: false, platform: null, error: { code: 'RATE_LIMITED', message: 'm' }, retryAfterSeconds });
  assert.equal(f(3000).retryable, true);
  assert.equal(f(3600).retryable, true);
  assert.equal(f(3601).retryable, false);
  assert.equal(f(40000).retryable, false);
  assert.equal(f(undefined).retryable, true);
});

test('placesOf: 편집으로 늘어난 저장분(최대 20곳)도 자르지 않는다', () => {
  const twenty = Array.from({ length: 20 }, (_, i) => ({ ...R, place_name: `장소 ${i + 1}` }));
  const places = placesOf({ places: twenty });
  assert.equal(places.length, 20);
  assert.equal(places[19].place_name, '장소 20');
});

test('describeFailure: SERVICE_UNAVAILABLE(503) 은 서버 문구를 보여 주고 다시 시도할 수 있다', () => {
  const code: FailureCode = 'SERVICE_UNAVAILABLE';
  const d = describeFailure({ ok: false, platform: 'instagram', error: { code, message: '게시물 문제는 아니에요' } });
  assert.deepEqual([d.title, d.hint, d.retryable], ['분석하지 못했어요', '게시물 문제는 아니에요', true]);
});
