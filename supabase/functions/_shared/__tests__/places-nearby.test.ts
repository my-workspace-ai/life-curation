// places 함수 nearby action (계약 "주변 추천 — nearby action") + 순수 로직(_shared/nearby.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import { handlePlaces } from "../../places/handler.ts";
import type { PlacesDeps } from "../../places/handler.ts";
import { boundingBox, haversineMeters, mergeSuggestions, pickNearbySaved, toPlaceRow } from "../nearby.ts";
import type { NearbyCenter, PlaceRow } from "../nearby.ts";
import type { NearbySuggestion } from "../kakao.ts";
import type { FetchLike } from "../types.ts";
import { fakeFetch, jsonResponse } from "./fake-fetch.ts";
import type { Route } from "./fake-fetch.ts";
import { fakeStore } from "./fake-store.ts";

const UID = "11111111-2222-4333-8444-555555555555";
const POST_ID = "aaaaaaaa-2222-4333-8444-555555555555";
const OTHER_POST = "cccccccc-2222-4333-8444-555555555555";
const PLACE_ID = "bbbbbbbb-2222-4333-8444-555555555555";
const SUPABASE_URL = "https://proj.supabase.co";
const ANON = "sb_publishable_ANON";
const KAKAO_KEY = "kakao-SECRET-key";
const C_LAT = 37.5445;
const C_LNG = 127.0557;

function b64url(s: string): string {
  return Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const TOKEN = `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ sub: UID, role: "authenticated" }))}.c2ln`;
const authOk: Route = [/\/auth\/v1\/user$/, () => jsonResponse({ id: UID })];

/** 북쪽으로 m미터 떨어진 위도 */
const north = (m: number) => C_LAT + (m / 6_371_008.8) * (180 / Math.PI);

const centerRow = (o: Record<string, unknown> = {}) => ({
  id: PLACE_ID, post_id: POST_ID, place_name: "성수 파스타집", address: "서울 성동구 연무장길 1", category: "양식", lat: C_LAT, lng: C_LNG, ...o,
});
const savedRow = (id: string, name: string, m: number, o: Record<string, unknown> = {}) => ({
  id, post_id: OTHER_POST, place_name: name, address: null, category: "카페", lat: north(m), lng: C_LNG, ...o,
});
const kdoc = (name: string, distance: number, o: Record<string, unknown> = {}) => ({
  place_name: name, category_name: "음식점 > 한식", road_address_name: "서울 성동구 성수이로 1", address_name: "서울 성동구 성수동 1",
  x: String(C_LNG), y: String(north(distance)), distance: String(distance), ...o,
});

interface Scenario {
  center?: () => Response;
  box?: () => Response;
  siblings?: () => Response;
  fd6?: () => Response | Promise<Response>;
  ce7?: () => Response | Promise<Response>;
}

function routes(s: Scenario = {}): Route[] {
  return [
    authOk,
    [/\/rest\/v1\/places\?/, (url) => {
      const p = new URL(url).searchParams;
      if (p.get("id")?.startsWith("eq.")) return (s.center ?? (() => jsonResponse([centerRow()])))();
      if (p.get("post_id")?.startsWith("eq.")) return (s.siblings ?? (() => jsonResponse([{ place_name: "성수 파스타집" }, { place_name: "같은 게시물 카페" }])))();
      return (s.box ?? (() => jsonResponse([])))();
    }],
    [/category\.json\?.*category_group_code=FD6/, () => (s.fd6 ?? (() => jsonResponse({ documents: [] })))()],
    [/category\.json\?.*category_group_code=CE7/, () => (s.ce7 ?? (() => jsonResponse({ documents: [] })))()],
  ];
}

function deps(fetch: FetchLike, overrides: Partial<PlacesDeps> = {}) {
  const lines: string[] = [];
  const d: PlacesDeps = {
    fetch, supabaseUrl: SUPABASE_URL, supabaseAnonKey: ANON, kakaoRestApiKey: KAKAO_KEY,
    log: (l) => lines.push(l), now: () => new Date("2026-12-02T01:10:00Z"), ...overrides,
  };
  return { d, lines };
}

function req(body: unknown, token: string | null = TOKEN): Request {
  const headers: Record<string, string> = { "content-type": "application/json", apikey: ANON };
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request("http://localhost/functions/v1/places", { method: "POST", headers, body: JSON.stringify(body) });
}

const nearbyReq = (token: string | null = TOKEN) => req({ action: "nearby", placeId: PLACE_ID }, token);

async function expectError(res: Response, status: number, code: string) {
  assert.equal(res.status, status);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.error.code, code);
  return body;
}

// ---- 핸들러 ----

test("nearby 성공: center·saved(1km·가까운 순·5개)·suggestions(제외·번갈아·6개), 사용자 토큰·RLS 조회", async () => {
  const box = [
    savedRow("p-far", "1.2km 가게", 1200),
    savedRow("p-5", "다섯째", 900),
    savedRow("p-1", "첫째 카페", 50),
    savedRow("p-3", "셋째", 400),
    savedRow("p-2", "둘째", 200),
    savedRow("p-4", "넷째", 600),
    savedRow("p-6", "여섯째", 950),
    savedRow("p-nocoord", "좌표 없음", 0, { lat: null, lng: null }),
    savedRow("p-same-post", "같은 게시물", 10, { post_id: POST_ID }), // 서버 필터가 빠져도 뺀다
  ];
  const { fetch, calls } = fakeFetch(routes({
    box: () => jsonResponse(box),
    fd6: () => jsonResponse({ documents: [kdoc("성수 파스타집", 0), kdoc("밥집 B", 300), kdoc("밥집 A", 100), kdoc("밥집 C", 500), kdoc("밥집 D", 700), kdoc("첫째 카페", 50)] }),
    ce7: () => jsonResponse({ documents: [kdoc("같은 게시물 카페!", 30), kdoc("카페 X", 120, { category_name: "음식점 > 카페" }), kdoc("카페 Y", 400), { place_name: "좌표 없음" }] }),
  }));
  const { d, lines } = deps(fetch);
  const res = await handlePlaces(nearbyReq(), d);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.center, { place_name: "성수 파스타집", lat: C_LAT, lng: C_LNG });

  assert.deepEqual(body.saved.map((s: { id: string }) => s.id), ["p-1", "p-2", "p-3", "p-4", "p-5"]);
  assert.deepEqual(Object.keys(body.saved[0]).sort(), ["address", "category", "distance_m", "id", "lat", "lng", "place_name", "post_id"]);
  assert.equal(body.saved[0].distance_m, 50);
  assert.equal(body.saved[1].distance_m, 200);

  // 기준 장소 이름·saved 이름·같은 게시물 이름(정규화 기준)은 빼고 음식점·카페 번갈아
  assert.deepEqual(body.suggestions.map((s: { place_name: string }) => s.place_name), ["밥집 A", "카페 X", "밥집 B", "카페 Y", "밥집 C", "밥집 D"]);
  assert.deepEqual(body.suggestions[1], {
    place_name: "카페 X", address: "서울 성동구 성수이로 1", category: "카페", lat: north(120), lng: C_LNG, distance_m: 120,
  });

  // PostgREST 조회: 사용자 토큰 + user_id 조건 + 사각형
  const rest = calls.filter((c) => c.url.includes("/rest/v1/places"));
  assert.equal(rest.length, 3);
  for (const c of rest) {
    const h = c.init?.headers as Record<string, string>;
    assert.equal(h.Authorization, `Bearer ${TOKEN}`);
    assert.equal(h.apikey, ANON);
    assert.equal(new URL(c.url).searchParams.get("user_id"), `eq.${UID}`);
  }
  const boxCall = new URL(rest.find((c) => new URL(c.url).searchParams.getAll("lat").length === 2)!.url).searchParams;
  assert.deepEqual(boxCall.getAll("id"), [`neq.${PLACE_ID}`]);
  assert.deepEqual(boxCall.getAll("post_id"), [`neq.${POST_ID}`]);
  const [latMin, latMax] = boxCall.getAll("lat").map((v) => Number(v.slice(4)));
  assert.ok(latMin < north(-1000) && latMax > north(1000) && latMax < north(1100));

  // 카카오: 두 카테고리, 키는 헤더에만
  const kakao = calls.filter((c) => c.url.includes("dapi.kakao.com"));
  assert.equal(kakao.length, 2);
  for (const c of kakao) {
    const p = new URL(c.url).searchParams;
    assert.equal(p.get("x"), String(C_LNG));
    assert.equal(p.get("y"), String(C_LAT));
    assert.equal(p.get("radius"), "800");
    assert.equal(p.get("sort"), "distance");
    assert.ok(!c.url.includes(KAKAO_KEY));
    assert.ok(c.init?.signal instanceof AbortSignal);
  }
  assert.ok(lines.some((l) => /nearby place=.* saved=5 suggestions=6 kakao=ok/.test(l)), lines.join("\n"));
});

test("nearby 제외: saved 상위 5곳 밖(6번째·1km 사각형 모서리) 저장 장소도 추천에서 뺀다", async () => {
  const box = [
    savedRow("p-1", "첫째", 100),
    savedRow("p-2", "둘째", 200),
    savedRow("p-3", "셋째", 300),
    savedRow("p-4", "넷째", 400),
    savedRow("p-5", "다섯째", 500),
    savedRow("p-6", "여섯째 식당", 600),
    savedRow("p-7", "일곱째 카페", 700),
    savedRow("p-corner", "모서리 가게", 1050), // 사각형 안이지만 1km 밖 → saved에는 없음
  ];
  const { fetch } = fakeFetch(routes({
    box: () => jsonResponse(box),
    fd6: () => jsonResponse({ documents: [kdoc("여섯째 식당", 600), kdoc("모서리 가게", 780), kdoc("새 밥집", 650)] }),
    ce7: () => jsonResponse({ documents: [kdoc("일곱째  카페", 700), kdoc("새 카페", 720), kdoc("같은 게시물 카페", 30)] }),
  }));
  const { d } = deps(fetch);
  const body = await (await handlePlaces(nearbyReq(), d)).json();
  assert.deepEqual(body.saved.map((s: { id: string }) => s.id), ["p-1", "p-2", "p-3", "p-4", "p-5"]);
  assert.deepEqual(body.suggestions.map((s: { place_name: string }) => s.place_name), ["새 밥집", "새 카페"]);
});

test("nearby: 기준 장소 없음·남의 것 → NOT_FOUND 404 (카카오 호출 없음)", async () => {
  const { fetch, calls } = fakeFetch(routes({ center: () => jsonResponse([]) }));
  await expectError(await handlePlaces(nearbyReq(), deps(fetch).d), 404, "NOT_FOUND");
  assert.equal(calls.filter((c) => c.url.includes("kakao")).length, 0);
});

test("nearby: 기준 장소 좌표 없음 → BAD_REQUEST 400 (message에 좌표 없음)", async () => {
  const { fetch, calls } = fakeFetch(routes({ center: () => jsonResponse([centerRow({ lat: null, lng: null })]) }));
  const body = await expectError(await handlePlaces(nearbyReq(), deps(fetch).d), 400, "BAD_REQUEST");
  assert.match(body.error.message, /좌표 없음/);
  assert.equal(calls.filter((c) => c.url.includes("kakao")).length, 0);
});

test("nearby 입력 검증: placeId 없음·uuid 아님 → BAD_REQUEST (조회 없음)", async () => {
  const { fetch, calls } = fakeFetch(routes());
  await expectError(await handlePlaces(req({ action: "nearby" }), deps(fetch).d), 400, "BAD_REQUEST");
  await expectError(await handlePlaces(req({ action: "nearby", placeId: "x'; drop" }), deps(fetch).d), 400, "BAD_REQUEST");
  assert.equal(calls.filter((c) => !c.url.includes("/auth/v1/")).length, 0);
});

test("nearby 인증: 토큰 없음 → AUTH_REQUIRED 401, PostgREST 토큰 오류 → 401, 그 밖 401·5xx → 503", async () => {
  const none = fakeFetch(routes());
  await expectError(await handlePlaces(nearbyReq(null), deps(none.fetch).d), 401, "AUTH_REQUIRED");
  assert.equal(none.calls.length, 0);

  const expired = fakeFetch(routes({ center: () => jsonResponse({ code: "PGRST303", message: "JWT expired" }, 401) }));
  await expectError(await handlePlaces(nearbyReq(), deps(expired.fetch).d), 401, "AUTH_REQUIRED");

  const gw = fakeFetch(routes({ center: () => jsonResponse({ message: "Invalid API key" }, 401) }));
  await expectError(await handlePlaces(nearbyReq(), deps(gw.fetch).d), 503, "SERVICE_UNAVAILABLE");

  const down = fakeFetch(routes({ box: () => jsonResponse({ message: `boom ${TOKEN}` }, 500) }));
  const { d, lines } = deps(down.fetch);
  await expectError(await handlePlaces(nearbyReq(), d), 503, "SERVICE_UNAVAILABLE");
  assert.ok(!lines.join("\n").includes(TOKEN));
});

test("nearby 한도: search와 같은 버킷 → RATE_LIMITED 429 + Retry-After (조회 없음)", async () => {
  const { fetch, calls } = fakeFetch(routes());
  const store = fakeStore();
  const { d } = deps(fetch, { store, searchLimits: { perHour: 2, perDay: 300 } });
  // search 1회 + nearby 1회로 시간 한도 2 소진
  const kakaoSearch: Route = [/keyword\.json/, () => jsonResponse({ documents: [] })];
  const withSearch = fakeFetch([kakaoSearch, ...routes()]);
  assert.equal((await handlePlaces(req({ action: "search", query: "성수" }), { ...d, fetch: withSearch.fetch })).status, 200);
  assert.equal((await handlePlaces(nearbyReq(), d)).status, 200);
  const before = calls.length;
  const res = await handlePlaces(nearbyReq(), d);
  await expectError(res, 429, "RATE_LIMITED");
  assert.ok(Number(res.headers.get("retry-after")) > 0);
  assert.equal(calls.length, before + 1); // auth만
  assert.ok([...store.counters.keys()].every((k) => k.startsWith(`places-search:user:${UID}:`)));
});

test("nearby: 카카오 한쪽 실패 → 나머지만, 로그에 partial·키 없음", async () => {
  const { fetch } = fakeFetch(routes({
    fd6: () => jsonResponse({ message: `bad ${KAKAO_KEY}` }, 500),
    ce7: () => jsonResponse({ documents: [kdoc("카페 X", 100), kdoc("카페 Y", 200)] }),
  }));
  const { d, lines } = deps(fetch);
  const res = await handlePlaces(nearbyReq(), d);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.suggestions.map((s: { place_name: string }) => s.place_name), ["카페 X", "카페 Y"]);
  assert.ok(lines.some((l) => l.includes("kakao=partial")));
  assert.ok(!lines.join("\n").includes(KAKAO_KEY));
  assert.ok(!JSON.stringify(body).includes(KAKAO_KEY));
});

test("nearby: 카카오 둘 다 실패·키 없음 → saved만, suggestions 빈 배열 200", async () => {
  const box = () => jsonResponse([savedRow("p-1", "근처 저장", 100)]);
  const failing = fakeFetch(routes({
    box,
    fd6: () => Promise.reject(new TypeError("network")),
    ce7: () => new Response("not json"),
  }));
  const { d, lines } = deps(failing.fetch);
  const res = await handlePlaces(nearbyReq(), d);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.saved.length, 1);
  assert.deepEqual(body.suggestions, []);
  assert.ok(lines.some((l) => l.includes("kakao=fail")));

  const noKey = fakeFetch(routes({ box }));
  const res2 = await handlePlaces(nearbyReq(), deps(noKey.fetch, { kakaoRestApiKey: undefined }).d);
  assert.equal(res2.status, 200);
  assert.deepEqual((await res2.json()).suggestions, []);
  assert.equal(noKey.calls.filter((c) => c.url.includes("kakao")).length, 0);
});

// ---- 순수 로직 ----

test("haversineMeters: 같은 점 0, 위도 0.01도 ≈ 1112m, 서울↔부산 ≈ 325km", () => {
  assert.equal(haversineMeters(C_LAT, C_LNG, C_LAT, C_LNG), 0);
  assert.ok(Math.abs(haversineMeters(37.5, 127, 37.51, 127) - 1112) < 2);
  const seoulBusan = haversineMeters(37.5665, 126.978, 35.1796, 129.0756);
  assert.ok(seoulBusan > 320_000 && seoulBusan < 330_000, String(seoulBusan));
});

test("boundingBox: 1km 원을 모두 덮는다 (동서남북 1km 점 포함)", () => {
  const b = boundingBox(C_LAT, C_LNG, 1000);
  assert.ok(b.minLat < north(-1000) && b.maxLat > north(1000));
  // 동쪽 1km 지점의 경도
  const dLng = (1000 / (6_371_008.8 * Math.cos((C_LAT * Math.PI) / 180))) * (180 / Math.PI);
  assert.ok(b.maxLng > C_LNG + dLng && b.minLng < C_LNG - dLng);
  assert.ok(b.maxLng - C_LNG < dLng * 1.2);
  const pole = boundingBox(89.999, 10, 1000);
  assert.equal(pole.minLng, -180);
  assert.equal(pole.maxLng, 180);
});

test("toPlaceRow: 필수 필드·좌표 쌍 확인", () => {
  assert.equal(toPlaceRow(null), null);
  assert.equal(toPlaceRow({ id: "a", post_id: "b" }), null);
  assert.deepEqual(toPlaceRow({ id: "a", post_id: "b", place_name: "x", lat: 1, lng: null }), {
    id: "a", post_id: "b", place_name: "x", address: null, category: null, lat: null, lng: null,
  });
});

test("pickNearbySaved: 기준·같은 게시물·좌표 없음·1km 밖 제외, 가까운 순, 최대 개수, 같은 거리면 id 순", () => {
  const center: NearbyCenter = { id: "c", post_id: "P", place_name: "기준", lat: C_LAT, lng: C_LNG };
  const r = (id: string, m: number, o: Partial<PlaceRow> = {}): PlaceRow => ({ id, post_id: "Q", place_name: id, address: null, category: null, lat: north(m), lng: C_LNG, ...o });
  const picked = pickNearbySaved([
    r("c", 0, { post_id: "Q" }), r("same", 1, { post_id: "P" }), r("none", 0, { lat: null, lng: null }),
    r("out", 1001), r("edge", 999), r("b", 100), r("a", 100), r("near", 10),
  ], center, 1000, 3);
  assert.deepEqual(picked.map((p) => p.id), ["near", "a", "b"]);
  assert.equal(picked[1].distance_m, 100);
  assert.deepEqual(pickNearbySaved([r("edge", 999)], center).map((p) => p.id), ["edge"]);
});

test("mergeSuggestions: 이름 제외(정규화), 순번별 번갈아(같은 순번은 가까운 쪽 먼저), 한쪽 바닥나면 나머지, 중복 제거, 최대 6", () => {
  const s = (name: string, d: number): NearbySuggestion => ({ place_name: name, address: null, category: null, lat: 37 + d / 1e6, lng: 127, distance_m: d });
  const food = [s("밥 3", 300), s("밥 1", 100), s("Saved Place", 5), s("밥 5", 500)];
  const cafe = [s("카페 2", 50), s("saved-place", 1), s("카페 4", 400)];
  assert.deepEqual(
    mergeSuggestions(food, cafe, ["Saved  Place"]).map((x) => x.place_name),
    ["카페 2", "밥 1", "밥 3", "카페 4", "밥 5"],
  );
  const many = Array.from({ length: 5 }, (_, i) => s(`밥 ${i}`, i * 10));
  assert.deepEqual(mergeSuggestions(many, [], []).map((x) => x.place_name), ["밥 0", "밥 1", "밥 2", "밥 3", "밥 4"]);
  const dup = s("같은 곳", 10);
  assert.equal(mergeSuggestions([dup], [{ ...dup }], []).length, 1);
  assert.equal(mergeSuggestions([...many, ...many.map((x) => ({ ...x, place_name: x.place_name + "!" + x.distance_m }))], many.map((x) => ({ ...x, place_name: "c" + x.place_name })), []).length, 6);
  assert.deepEqual(mergeSuggestions([], [], ["x"]), []);
});
