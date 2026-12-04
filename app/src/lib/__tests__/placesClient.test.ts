import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applySearchResult,
  charCount,
  checkSearchQuery,
  createPlacesClient,
  describePlacesFailure,
  draftCoords,
  draftFromPlace,
  emptyDraft,
  parseMenu,
  placeInputFromDraft,
  placeInputFromSearchResult,
  toSearchResult,
  withPlacesAuth,
  type PlacesConfig,
  type PlacesFailure,
} from '../placesClient.ts';

type Call = { url: string; init: RequestInit };

function fakeFetch(responses: Array<(() => Response) | Error>) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error('no more responses');
    if (next instanceof Error) throw next;
    return next();
  };
  return { fetch, calls };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

function client(responses: Array<(() => Response) | Error>, over: Partial<PlacesConfig> = {}) {
  const f = fakeFetch(responses);
  const sleeps: number[] = [];
  const c = createPlacesClient({
    supabaseUrl: 'https://abc.supabase.co/',
    anonKey: 'anon-key',
    fetch: f.fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...over,
  });
  return { c, calls: f.calls, sleeps };
}

const savedPlaceRow = {
  id: 'place-1',
  post_id: 'post-1',
  position: 2,
  place_name: '송리단길 카페',
  address: '서울 송파구 백제고분로 1',
  category: '카페',
  recommended_menu: ['라떼'],
  mood: '조용함',
  lat: 37.5,
  lng: 127.1,
  naver_map_url: 'https://map.naver.com/p/search/x',
  kakao_map_url: 'https://map.kakao.com/link/map/x',
  origin: 'user',
  created_at: '2026-12-02T00:00:00Z',
  updated_at: '2026-12-02T01:00:00Z',
};

// ---- 요청 형식 ----

test('search: 엔드포인트·헤더·본문이 계약대로', async () => {
  const { c, calls } = client([json(200, { ok: true, results: [] })]);
  await c.search('카페', 'user-token');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://abc.supabase.co/functions/v1/places');
  assert.equal(calls[0].init.method, 'POST');
  const h = calls[0].init.headers as Record<string, string>;
  assert.equal(h.Authorization, 'Bearer user-token');
  assert.equal(h.apikey, 'anon-key');
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { action: 'search', query: '카페' });
});

test('add·update: 본문에 postId·placeId 와 place', async () => {
  const { c, calls } = client([json(200, { ok: true, place: savedPlaceRow }), json(200, { ok: true, place: savedPlaceRow })]);
  await c.add('post-1', { place_name: 'A' }, 't');
  await c.update('place-1', { place_name: 'B', address: '주소' }, 't');
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { action: 'add', postId: 'post-1', place: { place_name: 'A' } });
  assert.deepEqual(JSON.parse(String(calls[1].init.body)), {
    action: 'update',
    placeId: 'place-1',
    place: { place_name: 'B', address: '주소' },
  });
});

test('토큰이 없으면 요청하지 않고 AUTH_REQUIRED', async () => {
  const { c, calls } = client([]);
  const r = await c.search('카페', null);
  assert.equal(r.ok, false);
  assert.equal((r as PlacesFailure).error.code, 'AUTH_REQUIRED');
  assert.equal(calls.length, 0);
});

test('앱 설정이 비어 있으면 CONFIG_MISSING', async () => {
  const { c, calls } = client([], { supabaseUrl: '' });
  const r = await c.add('p', { place_name: 'A' }, 't');
  assert.equal((r as PlacesFailure).error.code, 'CONFIG_MISSING');
  assert.equal(calls.length, 0);
});

// ---- 성공 응답 정규화 ----

test('search: 결과 정규화 (이름 없는 항목 제외, 한쪽 좌표 버림)', async () => {
  const { c } = client([
    json(200, {
      ok: true,
      results: [
        { place_name: 'A', address: '서울 송파구', category: '카페', lat: 37.5, lng: 127.1 },
        { place_name: '', address: 'x' },
        { place_name: 'B', address: null, category: null, lat: 37.5, lng: null },
        'bad',
      ],
    }),
  ]);
  const r = await c.search('A', 't');
  assert.ok(r.ok);
  assert.deepEqual(r.results, [
    { place_name: 'A', address: '서울 송파구', category: '카페', lat: 37.5, lng: 127.1 },
    { place_name: 'B', address: null, category: null, lat: null, lng: null },
  ]);
});

test('add: SavedPlace → 화면 모델 (id·origin·updatedAt, 지도 링크 검증)', async () => {
  const { c } = client([json(200, { ok: true, place: { ...savedPlaceRow, naver_map_url: 'https://evil.example/x' } })]);
  const r = await c.add('post-1', { place_name: 'A' }, 't');
  assert.ok(r.ok);
  assert.equal(r.place.id, 'place-1');
  assert.equal(r.place.origin, 'user');
  assert.equal(r.place.updatedAt, '2026-12-02T01:00:00Z');
  assert.equal(r.place.naver_map_url, null);
  assert.equal(r.place.kakao_map_url, 'https://map.kakao.com/link/map/x');
  assert.deepEqual(r.place.recommended_menu, ['라떼']);
});

test('성공인데 형식이 어긋나면 INVALID_RESPONSE', async () => {
  const { c } = client([json(200, { ok: true }), json(200, { ok: true, place: { place_name: 'A' } })]);
  assert.equal(((await c.search('A', 't')) as PlacesFailure).error.code, 'INVALID_RESPONSE');
  // id 없는 place 는 편집할 수 없으니 실패로
  assert.equal(((await c.add('p', { place_name: 'A' }, 't')) as PlacesFailure).error.code, 'INVALID_RESPONSE');
});

// ---- 실패 응답 ----

test('계약 오류 코드는 그대로 (message·HTTP 상태 포함)', async () => {
  for (const [status, code] of [
    [400, 'BAD_REQUEST'],
    [401, 'AUTH_REQUIRED'],
    [404, 'NOT_FOUND'],
    [409, 'LIMIT_EXCEEDED'],
    [502, 'SEARCH_FAILED'],
    [500, 'CONFIG_MISSING'],
  ] as const) {
    const { c } = client([json(status, { ok: false, error: { code, message: `m-${code}` } })]);
    const r = (await c.update('x', { place_name: 'A' }, 't')) as PlacesFailure;
    assert.equal(r.error.code, code);
    assert.equal(r.error.message, `m-${code}`);
    assert.equal(r.error.httpStatus, status);
  }
});

test('RATE_LIMITED: Retry-After 를 숫자로', async () => {
  const { c } = client([json(429, { ok: false, error: { code: 'RATE_LIMITED', message: '많아요' } }, { 'retry-after': '120' })]);
  const r = (await c.search('A', 't')) as PlacesFailure;
  assert.equal(r.error.code, 'RATE_LIMITED');
  assert.equal(r.retryAfterSeconds, 120);
});

test('계약 형식이 아닌 404 → NOT_DEPLOYED, 401 → UNAUTHORIZED, 그 외 → INVALID_RESPONSE', async () => {
  const { c } = client([
    json(404, { code: 'NOT_FOUND', message: 'Requested function was not found' }),
    () => new Response('<html>', { status: 401 }),
    () => new Response('<html>bad gateway</html>', { status: 502 }),
    json(200, { ok: false, error: { code: 'WHATEVER', message: 'x' } }),
  ]);
  assert.equal(((await c.search('A', 't')) as PlacesFailure).error.code, 'NOT_DEPLOYED');
  assert.equal(((await c.search('A', 't')) as PlacesFailure).error.code, 'UNAUTHORIZED');
  for (let i = 0; i < 2; i++) {
    const f = (await c.search('A', 't')) as PlacesFailure;
    assert.equal(f.error.code, 'INVALID_RESPONSE');
    assert.doesNotMatch(describePlacesFailure(f).message, /HTTP|\d/);
  }
});

test('NETWORK_ERROR: search·update 는 짧게 다시 시도', async () => {
  const { c, calls, sleeps } = client([new TypeError('Network request failed'), json(200, { ok: true, results: [] })]);
  const r = await c.search('A', 't');
  assert.ok(r.ok);
  assert.equal(calls.length, 2);
  assert.deepEqual(sleeps, [700]);

  const u = client([new TypeError('x'), new TypeError('x'), new TypeError('x')]);
  const ur = (await u.c.update('p', { place_name: 'A' }, 't')) as PlacesFailure;
  assert.equal(ur.error.code, 'NETWORK_ERROR');
  assert.equal(u.calls.length, 3);
  assert.deepEqual(u.sleeps, [700, 2000]);
});

test('NETWORK_ERROR: add 는 중복 추가를 막으려고 다시 보내지 않음', async () => {
  const { c, calls } = client([new TypeError('Network request failed'), json(200, { ok: true, place: savedPlaceRow })]);
  const r = (await c.add('p', { place_name: 'A' }, 't')) as PlacesFailure;
  assert.equal(r.error.code, 'NETWORK_ERROR');
  assert.equal(calls.length, 1);
});

test('서버 오류는 다시 보내지 않음', async () => {
  const { c, calls } = client([json(502, { ok: false, error: { code: 'SEARCH_FAILED', message: 'x' } })]);
  await c.search('A', 't');
  assert.equal(calls.length, 1);
});

test('시간 초과 → TIMEOUT', async () => {
  const c = createPlacesClient({
    supabaseUrl: 'https://abc.supabase.co',
    anonKey: 'k',
    timeoutMs: 10,
    networkRetryDelaysMs: [],
    fetch: (_u, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      }),
  });
  const r = (await c.search('A', 't')) as PlacesFailure;
  assert.equal(r.error.code, 'TIMEOUT');
});

// ---- 로그인 토큰 ----

test('withPlacesAuth: AUTH_REQUIRED 면 세션을 새로 고쳐 한 번 더', async () => {
  const tokens: Array<string | null> = [];
  const r = await withPlacesAuth(
    async (t) => {
      tokens.push(t);
      return t === 'new'
        ? { ok: true as const, results: [] }
        : ({ ok: false, error: { code: 'AUTH_REQUIRED', message: '' } } as PlacesFailure);
    },
    { getAccessToken: async () => 'old', refreshAccessToken: async () => 'new' },
  );
  assert.equal(r.ok, true);
  assert.deepEqual(tokens, ['old', 'new']);
});

test('withPlacesAuth: 갱신 실패·토큰 없음·다른 오류는 그대로', async () => {
  const authFail = { ok: false, error: { code: 'AUTH_REQUIRED', message: '' } } as PlacesFailure;
  let n = 0;
  const r1 = await withPlacesAuth(async () => (n++, authFail), {
    getAccessToken: async () => 'old',
    refreshAccessToken: async () => {
      throw new Error('boom');
    },
  });
  assert.equal(r1, authFail);
  assert.equal(n, 1);

  n = 0;
  await withPlacesAuth(async () => (n++, authFail), { getAccessToken: async () => null, refreshAccessToken: async () => 'x' });
  assert.equal(n, 1);

  n = 0;
  const other = { ok: false, error: { code: 'NOT_FOUND', message: '' } } as PlacesFailure;
  await withPlacesAuth(async () => (n++, other), { getAccessToken: async () => 't', refreshAccessToken: async () => 'x' });
  assert.equal(n, 1);
});

// ---- 화면 문구 ----

test('describePlacesFailure: 제목·본문은 앱 문구, RATE_LIMITED·BAD_REQUEST 는 서버 message', () => {
  const d = describePlacesFailure({ ok: false, error: { code: 'RATE_LIMITED', message: '50분 뒤에 다시 시도해 주세요' } });
  assert.equal(d.title, '검색을 너무 많이 했어요');
  assert.equal(d.message, '50분 뒤에 다시 시도해 주세요');
  assert.equal(d.retryable, true);
  assert.equal(describePlacesFailure({ ok: false, error: { code: 'RATE_LIMITED', message: '' } }).message, '잠시 후 다시 검색해 주세요.');
  assert.equal(describePlacesFailure({ ok: false, error: { code: 'BAD_REQUEST', message: 'place_name 길이' } }).message, 'place_name 길이');

  // 서버 문구(합니다체) 대신 앱 문구(해요체)
  const n = describePlacesFailure({ ok: false, error: { code: 'NOT_FOUND', message: '게시물이나 장소를 찾을 수 없습니다' } });
  assert.match(n.message, /삭제됐을 수 있어요/);
  assert.equal(n.retryable, false);
  assert.match(describePlacesFailure({ ok: false, error: { code: 'AUTH_REQUIRED', message: '로그인이 필요합니다' } }).message, /다시 로그인/);
  // 앱 자체 오류는 클라이언트가 만든 message 그대로
  assert.equal(describePlacesFailure({ ok: false, error: { code: 'NETWORK_ERROR', message: '네트워크 오류: x' } }).message, '네트워크 오류: x');

  assert.equal(describePlacesFailure({ ok: false, error: { code: 'LIMIT_EXCEEDED', message: '' } }).title, '게시물 하나에는 장소를 20곳까지 저장할 수 있어요');
  assert.equal(describePlacesFailure({ ok: false, error: { code: 'NETWORK_ERROR', message: 'x' } }).retryable, true);
  assert.equal(describePlacesFailure({ ok: false, error: { code: 'NOT_DEPLOYED', message: '' } }).retryable, false);
});

// ---- 편집 폼 ----

const place = {
  place_name: '송리단길 카페',
  address: '서울 송파구 백제고분로 1',
  category: '카페',
  recommended_menu: ['라떼', '스콘'],
  mood: '조용함',
  lat: 37.5,
  lng: 127.1,
};

test('draftFromPlace → placeInputFromDraft: 바꾸지 않으면 기존 값 전부(좌표 포함) 그대로', () => {
  const d = draftFromPlace(place);
  assert.equal(d.menuText, '라떼, 스콘');
  const r = placeInputFromDraft(d);
  assert.ok(r.ok);
  assert.deepEqual(r.input, place);
});

test('이름이나 주소를 직접 고치면 좌표를 빼고 보낸다', () => {
  const renamed = { ...draftFromPlace(place), place_name: '송리단길 카페 2호점' };
  const r1 = placeInputFromDraft(renamed);
  assert.ok(r1.ok);
  assert.equal(r1.input.lat, undefined);
  assert.equal(r1.input.lng, undefined);
  assert.equal(r1.input.place_name, '송리단길 카페 2호점');

  const moved = { ...draftFromPlace(place), address: '서울 송파구 다른길 2' };
  assert.equal(draftCoords(moved), null);

  // 앞뒤 공백만 바뀐 건 같은 값으로 본다
  assert.deepEqual(draftCoords({ ...draftFromPlace(place), place_name: ' 송리단길 카페 ' }), { lat: 37.5, lng: 127.1 });
  // 카테고리·메뉴·분위기만 바꾸면 좌표 유지
  const r2 = placeInputFromDraft({ ...draftFromPlace(place), category: '디저트', menuText: '케이크' });
  assert.ok(r2.ok);
  assert.equal(r2.input.lat, 37.5);
  assert.deepEqual(r2.input.recommended_menu, ['케이크']);
});

test('검색해서 다시 고르기: 이름·주소·카테고리·좌표를 채우고 메뉴·분위기는 유지', () => {
  const d = applySearchResult(draftFromPlace({ ...place, lat: null, lng: null }), {
    place_name: '새 카페',
    address: '서울 강남구 테헤란로 1',
    category: '카페',
    lat: 37.4,
    lng: 127.0,
  });
  const r = placeInputFromDraft(d);
  assert.ok(r.ok);
  assert.deepEqual(r.input, {
    place_name: '새 카페',
    address: '서울 강남구 테헤란로 1',
    category: '카페',
    lat: 37.4,
    lng: 127.0,
    recommended_menu: ['라떼', '스콘'],
    mood: '조용함',
  });
});

test('검색 결과에 좌표·주소·카테고리가 없으면 비운다', () => {
  const d = applySearchResult(draftFromPlace(place), { place_name: 'X', address: null, category: null, lat: null, lng: null });
  const r = placeInputFromDraft(d);
  assert.ok(r.ok);
  assert.deepEqual(r.input, { place_name: 'X', recommended_menu: ['라떼', '스콘'], mood: '조용함' });
});

test('placeInputFromDraft: 빈 선택 필드는 싣지 않음, 이름 필수, 길이 상한', () => {
  const ok = placeInputFromDraft({ ...emptyDraft('  가게  '), address: '  ' });
  assert.ok(ok.ok);
  assert.deepEqual(ok.input, { place_name: '가게' });

  assert.equal(placeInputFromDraft(emptyDraft('   ')).ok, false);
  assert.equal(placeInputFromDraft(emptyDraft('a'.repeat(201))).ok, false);
  assert.equal(placeInputFromDraft(emptyDraft('a'.repeat(200))).ok, true);
  assert.equal(placeInputFromDraft({ ...emptyDraft('a'), address: 'x'.repeat(301) }).ok, false);
  assert.equal(placeInputFromDraft({ ...emptyDraft('a'), category: 'x'.repeat(51) }).ok, false);
  assert.equal(placeInputFromDraft({ ...emptyDraft('a'), mood: 'x'.repeat(101) }).ok, false);
  assert.equal(placeInputFromDraft({ ...emptyDraft('a'), menuText: Array.from({ length: 21 }, (_, i) => `m${i}`).join(',') }).ok, false);
  assert.equal(placeInputFromDraft({ ...emptyDraft('a'), menuText: 'x'.repeat(101) }).ok, false);
});

test('parseMenu: 쉼표(전각 포함)·줄바꿈 구분, 공백·빈 항목·중복 제거', () => {
  assert.deepEqual(parseMenu('김치찌개, 계란말이,, ，제육\n김치찌개 '), ['김치찌개', '계란말이', '제육']);
  assert.deepEqual(parseMenu('   '), []);
});

test('placeInputFromSearchResult: 검색 결과 그대로 추가', () => {
  assert.deepEqual(placeInputFromSearchResult({ place_name: 'A', address: '서울 송파구', category: '카페', lat: 1, lng: 2 }), {
    place_name: 'A',
    address: '서울 송파구',
    category: '카페',
    lat: 1,
    lng: 2,
  });
});

test('toSearchResult·checkSearchQuery', () => {
  assert.equal(toSearchResult({ place_name: '  ' }), null);
  assert.equal(toSearchResult(null), null);
  assert.deepEqual(checkSearchQuery('  카페 '), { ok: true, query: '카페' });
  assert.equal(checkSearchQuery('  ').ok, false);
  assert.equal(checkSearchQuery('a'.repeat(101)).ok, false);
});

// ---- SERVICE_UNAVAILABLE (503, 서버 장애·설정 문제) ----

test('SERVICE_UNAVAILABLE: 계약 코드로 읽고, 다시 시도할 수 있고, 세션 갱신·로그아웃하지 않음', async () => {
  const { c, calls } = client([json(503, { ok: false, error: { code: 'SERVICE_UNAVAILABLE', message: '서버 오류' } })]);
  const r = await c.update('place-1', { place_name: 'a' }, 'tok');
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.error.code, 'SERVICE_UNAVAILABLE');
  assert.equal(r.error.httpStatus, 503);
  assert.equal(calls.length, 1, '서버 오류는 다시 보내지 않음');

  const d = describePlacesFailure(r);
  assert.equal(d.title, '잠시 후 다시 시도해 주세요');
  assert.equal(d.retryable, true);
  assert.notEqual(d.message, '');

  let refreshed = 0;
  let runs = 0;
  const w = await withPlacesAuth(async () => (runs++, r), {
    getAccessToken: async () => 'tok',
    refreshAccessToken: async () => (refreshed++, 'new'),
  });
  assert.equal(w, r);
  assert.equal(runs, 1);
  assert.equal(refreshed, 0);
});

// ---- 글자 수 = 코드 포인트 (서버와 같은 기준) ----

test('charCount: 이모지·결합 없는 서로게이트 쌍은 1자', () => {
  assert.equal(charCount('🍝'), 1);
  assert.equal('🍝'.length, 2);
  assert.equal(charCount('카페🍝a'), 4);
  assert.equal(charCount(''), 0);
});

test('placeInputFromDraft: 이모지는 코드 포인트로 세서 서버 상한까지 받는다', () => {
  assert.equal(placeInputFromDraft(emptyDraft('🍝'.repeat(200))).ok, true);
  assert.equal(placeInputFromDraft(emptyDraft('🍝'.repeat(201))).ok, false);
  assert.equal(placeInputFromDraft({ ...emptyDraft('a'), address: '🏠'.repeat(300) }).ok, true);
  assert.equal(placeInputFromDraft({ ...emptyDraft('a'), address: '🏠'.repeat(301) }).ok, false);
  assert.equal(placeInputFromDraft({ ...emptyDraft('a'), category: '☕️'.repeat(25) }).ok, true); // ☕ + VS16 = 2 코드 포인트
  assert.equal(placeInputFromDraft({ ...emptyDraft('a'), category: '🍰'.repeat(51) }).ok, false);
  assert.equal(placeInputFromDraft({ ...emptyDraft('a'), mood: '😊'.repeat(100) }).ok, true);
  assert.equal(placeInputFromDraft({ ...emptyDraft('a'), mood: '😊'.repeat(101) }).ok, false);
  assert.equal(placeInputFromDraft({ ...emptyDraft('a'), menuText: '🍜'.repeat(100) }).ok, true);
  assert.equal(placeInputFromDraft({ ...emptyDraft('a'), menuText: '🍜'.repeat(101) }).ok, false);
  assert.equal(placeInputFromDraft({ ...emptyDraft('a'), menuText: Array.from({ length: 20 }, (_, i) => `m${i}`).join(',') }).ok, true);
  // 앞뒤 공백은 빼고 센다, 공백만이면 거부
  assert.equal(placeInputFromDraft(emptyDraft(`  ${'🍝'.repeat(200)}  `)).ok, true);
  assert.equal(placeInputFromDraft(emptyDraft(' \n\t ')).ok, false);
});

test('checkSearchQuery: 코드 포인트 100자까지', () => {
  assert.equal(checkSearchQuery('🍝'.repeat(100)).ok, true);
  assert.equal(checkSearchQuery('🍝'.repeat(101)).ok, false);
});

test('이름, 주소, 위치가 바뀔 때만 약속이 끝나는 수정이다', async () => {
  const { changesPlace } = await import('../placesClient.ts');
  const place = { place_name: '로우키', address: null, lat: 37.5, lng: 127 };
  assert.equal(changesPlace(place, { place_name: '로우키', category: '카페', mood: '조용', lat: 37.5, lng: 127 }), false);
  assert.equal(changesPlace(place, { place_name: '로우키 성수', lat: 37.5, lng: 127 }), true);
  assert.equal(changesPlace(place, { place_name: '로우키', address: '서울', lat: 37.5, lng: 127 }), true);
  assert.equal(changesPlace(place, { place_name: '로우키' }), true);
});
