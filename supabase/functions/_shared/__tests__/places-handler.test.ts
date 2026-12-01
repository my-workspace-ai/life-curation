// places 함수 (계약 "장소 편집 — places 함수"): 각 action 성공·오류 코드, 인증, 검색 한도, 키 노출 방지
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SEARCH_LIMITS, handlePlaces, parsePlaceInput, rpcErrorCode, searchQuotaPlan } from "../../places/handler.ts";
import type { PlacesDeps } from "../../places/handler.ts";
import type { FetchLike } from "../types.ts";
import { fakeFetch, jsonResponse } from "./fake-fetch.ts";
import type { Route } from "./fake-fetch.ts";
import { fakeStore } from "./fake-store.ts";

const UID = "11111111-2222-4333-8444-555555555555";
const POST_ID = "aaaaaaaa-2222-4333-8444-555555555555";
const PLACE_ID = "bbbbbbbb-2222-4333-8444-555555555555";
const SUPABASE_URL = "https://proj.supabase.co";
const ANON = "sb_publishable_ANON";
const KAKAO_KEY = "kakao-SECRET-key";

function b64url(s: string): string {
  return Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const TOKEN = `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ sub: UID, role: "authenticated" }))}.c2ln`;

const authOk: Route = [/\/auth\/v1\/user$/, () => jsonResponse({ id: UID })];

function savedRow(o: Record<string, unknown> = {}) {
  return {
    id: PLACE_ID,
    post_id: POST_ID,
    user_id: UID,
    position: 3,
    place_name: "성수 파스타집",
    address: "서울 성동구 연무장길 1",
    category: "양식",
    recommended_menu: ["파스타"],
    mood: null,
    lat: 37.544,
    lng: 127.056,
    naver_map_url: "https://map.naver.com/p/search/x",
    kakao_map_url: "https://map.kakao.com/link/map/x",
    is_public: false,
    origin: "user",
    created_at: "2026-12-02T00:00:00+00:00",
    updated_at: "2026-12-02T00:00:00+00:00",
    ...o,
  };
}

function deps(fetch: FetchLike, overrides: Partial<PlacesDeps> = {}) {
  const lines: string[] = [];
  const d: PlacesDeps = {
    fetch,
    supabaseUrl: SUPABASE_URL,
    supabaseAnonKey: ANON,
    kakaoRestApiKey: KAKAO_KEY,
    log: (l) => lines.push(l),
    now: () => new Date("2026-12-02T01:10:00Z"), // KST 10:10
    ...overrides,
  };
  return { d, lines };
}

function req(body: unknown, token: string | null = TOKEN, raw = false): Request {
  const headers: Record<string, string> = { "content-type": "application/json", apikey: ANON };
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request("http://localhost/functions/v1/places", { method: "POST", headers, body: raw ? (body as string) : JSON.stringify(body) });
}

async function expectError(res: Response, status: number, code: string) {
  assert.equal(res.status, status);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.error.code, code);
  assert.equal(typeof body.error.message, "string");
  return body;
}

const kakaoDocs = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    place_name: `가게 ${i}`,
    category_name: "음식점 > 카페",
    address_name: "서울 성동구 성수동 1",
    road_address_name: i === 0 ? "" : "서울 성동구 연무장길 1",
    x: "127.05",
    y: "37.54",
  }));

// ---- 공통 ----

test("OPTIONS → CORS 204", async () => {
  const res = await handlePlaces(new Request("http://localhost/", { method: "OPTIONS" }), deps(fakeFetch([]).fetch).d);
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(res.headers.get("access-control-allow-headers") ?? "", /authorization/);
});

test("GET → BAD_REQUEST 400", async () => {
  const res = await handlePlaces(new Request("http://localhost/", { method: "GET" }), deps(fakeFetch([]).fetch).d);
  await expectError(res, 400, "BAD_REQUEST");
});

test("인증 없음·anon 키·검증 실패 → AUTH_REQUIRED 401 (auth 장애는 SERVICE_UNAVAILABLE 503)", async () => {
  const { fetch, calls } = fakeFetch([]);
  await expectError(await handlePlaces(req({ action: "search", query: "x" }, null), deps(fetch).d), 401, "AUTH_REQUIRED");
  await expectError(await handlePlaces(req({ action: "search", query: "x" }, ANON), deps(fetch).d), 401, "AUTH_REQUIRED");
  assert.equal(calls.length, 0);

  const bad = fakeFetch([[/\/auth\/v1\/user$/, () => jsonResponse({ error_code: "bad_jwt" }, 401)]]);
  await expectError(await handlePlaces(req({ action: "search", query: "x" }), deps(bad.fetch).d), 401, "AUTH_REQUIRED");
  assert.equal(bad.calls.length, 1); // 카카오 호출 없음

  const down = fakeFetch([[/\/auth\/v1\/user$/, () => jsonResponse({ message: "Invalid API key" }, 401)]]);
  await expectError(await handlePlaces(req({ action: "search", query: "x" }), deps(down.fetch).d), 503, "SERVICE_UNAVAILABLE");
});

test("Supabase 설정 없음 → CONFIG_MISSING 500", async () => {
  const { fetch } = fakeFetch([]);
  await expectError(await handlePlaces(req({ action: "search", query: "x" }), deps(fetch, { supabaseUrl: undefined }).d), 500, "CONFIG_MISSING");
});

test("본문 오류: JSON 아님·객체 아님·action 모름 → BAD_REQUEST", async () => {
  const { fetch } = fakeFetch([authOk]);
  await expectError(await handlePlaces(req("{bad", TOKEN, true), deps(fetch).d), 400, "BAD_REQUEST");
  await expectError(await handlePlaces(req([1]), deps(fetch).d), 400, "BAD_REQUEST");
  await expectError(await handlePlaces(req({ action: "delete" }), deps(fetch).d), 400, "BAD_REQUEST");
});

// ---- search ----

test("search 성공: 최대 10개 SearchResult, 키는 헤더에만", async () => {
  const { fetch, calls } = fakeFetch([authOk, [/dapi\.kakao\.com/, () => jsonResponse({ documents: [...kakaoDocs(11), { place_name: "좌표 없음" }] })]]);
  const { d, lines } = deps(fetch);
  const res = await handlePlaces(req({ action: "search", query: "  성수 카페 " }), d);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.results.length, 10);
  assert.deepEqual(body.results[0], { place_name: "가게 0", address: "서울 성동구 성수동 1", category: "카페", lat: 37.54, lng: 127.05 });
  assert.equal(body.results[1].address, "서울 성동구 연무장길 1");
  const kakao = calls.find((c) => c.url.includes("dapi.kakao.com"))!;
  assert.match(kakao.url, /query=%EC%84%B1%EC%88%98\+%EC%B9%B4%ED%8E%98&size=10$/);
  assert.equal((kakao.init?.headers as Record<string, string>).Authorization, `KakaoAK ${KAKAO_KEY}`);
  assert.ok(!lines.join("\n").includes(KAKAO_KEY));
  assert.ok(lines.includes('[places] query="성수 카페"'));
});

test("search 입력 검증: query 없음·빈 문자열·100자 초과 → BAD_REQUEST (카카오 호출 없음)", async () => {
  const { fetch, calls } = fakeFetch([authOk]);
  for (const query of [undefined, "  ", "가".repeat(101), 1]) {
    await expectError(await handlePlaces(req({ action: "search", query }), deps(fetch).d), 400, "BAD_REQUEST");
  }
  assert.ok(calls.every((c) => !c.url.includes("kakao")));
  const ok = fakeFetch([authOk, [/kakao/, () => jsonResponse({ documents: [] })]]);
  assert.equal((await handlePlaces(req({ action: "search", query: "가".repeat(100) }), deps(ok.fetch).d)).status, 200);
});

test("search: 카카오 키 없음 → CONFIG_MISSING 500", async () => {
  const { fetch } = fakeFetch([authOk]);
  await expectError(await handlePlaces(req({ action: "search", query: "x" }), deps(fetch, { kakaoRestApiKey: undefined }).d), 500, "CONFIG_MISSING");
});

test("search: 카카오 실패 → SEARCH_FAILED 502, 응답·로그에 키 없음", async () => {
  const { fetch } = fakeFetch([authOk, [/kakao/, () => jsonResponse({ message: `denied ${KAKAO_KEY}` }, 401)]]);
  const { d, lines } = deps(fetch);
  const body = await expectError(await handlePlaces(req({ action: "search", query: "x" }), d), 502, "SEARCH_FAILED");
  assert.ok(!JSON.stringify(body).includes(KAKAO_KEY));
  assert.ok(!lines.join("\n").includes(KAKAO_KEY), lines.join("\n"));
  assert.ok(!lines.join("\n").includes(TOKEN));
  assert.ok(lines.some((l) => l.startsWith("[places] error=SEARCH_FAILED")));
});

test("search: 시간 초과(3초)는 SEARCH_FAILED — 카카오 호출에 타임아웃 signal", async () => {
  const { fetch, calls } = fakeFetch([authOk, [/kakao/, () => Promise.reject(new DOMException("timed out", "TimeoutError"))]]);
  await expectError(await handlePlaces(req({ action: "search", query: "x" }), deps(fetch).d), 502, "SEARCH_FAILED");
  assert.ok(calls.find((c) => c.url.includes("kakao"))?.init?.signal instanceof AbortSignal);
});

test("search 한도: 사용자당 시간 60회 → RATE_LIMITED 429 + Retry-After, 키 접두사 places-search", async () => {
  const { fetch, calls } = fakeFetch([authOk, [/kakao/, () => jsonResponse({ documents: [] })]]);
  const store = fakeStore();
  const { d } = deps(fetch, { store, searchLimits: { perHour: 2, perDay: 300 } });
  assert.equal((await handlePlaces(req({ action: "search", query: "a" }), d)).status, 200);
  assert.equal((await handlePlaces(req({ action: "search", query: "b" }), d)).status, 200);
  const res = await handlePlaces(req({ action: "search", query: "c" }), d);
  const body = await expectError(res, 429, "RATE_LIMITED");
  assert.equal(res.headers.get("retry-after"), String(50 * 60)); // KST 10:10 → 11:00
  assert.match(body.error.message, /50분 뒤/);
  assert.equal(calls.filter((c) => c.url.includes("kakao")).length, 2);
  assert.deepEqual([...store.counters.keys()].sort(), [
    `places-search:user:${UID}:d:2026-12-02`,
    `places-search:user:${UID}:h:2026-12-02T10`,
  ]);
});

test("search 한도: 하루 한도 → 내일 안내, 저장소 오류면 허용(fail-open)", async () => {
  const { fetch } = fakeFetch([authOk, [/kakao/, () => jsonResponse({ documents: [] })]]);
  const store = fakeStore();
  const { d } = deps(fetch, { store, searchLimits: { perHour: 60, perDay: 1 } });
  assert.equal((await handlePlaces(req({ action: "search", query: "a" }), d)).status, 200);
  const body = await expectError(await handlePlaces(req({ action: "search", query: "b" }), d), 429, "RATE_LIMITED");
  assert.match(body.error.message, /내일/);

  const broken = fakeStore();
  broken.failWith = new Error("db down");
  const { d: d2, lines } = deps(fetch, { store: broken });
  assert.equal((await handlePlaces(req({ action: "search", query: "a" }), d2)).status, 200);
  assert.ok(lines.some((l) => l.startsWith("[places] quota=error")));
});

test("searchQuotaPlan: 기본 시간 60·하루 300, KST 창", () => {
  assert.deepEqual(DEFAULT_SEARCH_LIMITS, { perHour: 60, perDay: 300 });
  const plan = searchQuotaPlan(UID, DEFAULT_SEARCH_LIMITS, new Date("2026-12-01T15:30:00Z")); // KST 12-02 00:30
  assert.deepEqual(plan.map((p) => [p.kind, p.key, p.limit, p.retryAfterSeconds]), [
    ["day", `places-search:user:${UID}:d:2026-12-02`, 300, 84600],
    ["hour", `places-search:user:${UID}:h:2026-12-02T00`, 60, 1800],
  ]);
});

// ---- add / update ----

test("add 성공: 정리한 PlaceInput + 서버가 만든 지도 링크로 rpc/add_place, 사용자 토큰", async () => {
  const { fetch, calls } = fakeFetch([authOk, [/\/rest\/v1\/rpc\/add_place$/, () => jsonResponse(savedRow())]]);
  const { d, lines } = deps(fetch);
  const res = await handlePlaces(
    req({
      action: "add",
      postId: POST_ID,
      place: { place_name: " 성수 파스타집 ", address: "서울 성동구 연무장길 1", category: "", recommended_menu: ["파스타", " "], lat: 37.544, lng: 127.056 },
    }),
    d,
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body, {
    ok: true,
    place: {
      id: PLACE_ID,
      post_id: POST_ID,
      position: 3,
      place_name: "성수 파스타집",
      address: "서울 성동구 연무장길 1",
      category: "양식",
      recommended_menu: ["파스타"],
      mood: null,
      lat: 37.544,
      lng: 127.056,
      naver_map_url: "https://map.naver.com/p/search/x",
      kakao_map_url: "https://map.kakao.com/link/map/x",
      origin: "user",
      created_at: "2026-12-02T00:00:00+00:00",
      updated_at: "2026-12-02T00:00:00+00:00",
    },
  });
  const rpc = calls.find((c) => c.url.endsWith("/rpc/add_place"))!;
  assert.equal(rpc.url, `${SUPABASE_URL}/rest/v1/rpc/add_place`);
  const h = rpc.init?.headers as Record<string, string>;
  assert.equal(h.Authorization, `Bearer ${TOKEN}`);
  assert.equal(h.apikey, ANON);
  const sent = JSON.parse(String(rpc.init?.body));
  assert.equal(sent.p_post_id, POST_ID);
  assert.deepEqual(sent.p_place, {
    place_name: "성수 파스타집",
    address: "서울 성동구 연무장길 1",
    category: null,
    recommended_menu: ["파스타"],
    mood: null,
    lat: 37.544,
    lng: 127.056,
  });
  assert.match(sent.p_naver_map_url, /^https:\/\/map\.naver\.com\/p\/search\/.+\?c=127\.056,37\.544,17/);
  assert.equal(sent.p_kakao_map_url, "https://map.kakao.com/link/map/%EC%84%B1%EC%88%98%20%ED%8C%8C%EC%8A%A4%ED%83%80%EC%A7%91,37.544,127.056");
  assert.ok(lines.includes(`[places] added place=${PLACE_ID} post=${POST_ID} position=3`));
  assert.ok(!lines.join("\n").includes(TOKEN));
});

test("update 성공: 좌표 없이 보내면 좌표 없는 검색 링크, rpc/update_place", async () => {
  const { fetch, calls } = fakeFetch([authOk, [/\/rpc\/update_place$/, () => jsonResponse([savedRow({ lat: null, lng: null, origin: "user" })])]]);
  const res = await handlePlaces(req({ action: "update", placeId: PLACE_ID, place: { place_name: "새 이름" } }), deps(fetch).d);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.place.lat, null);
  const sent = JSON.parse(String(calls.find((c) => c.url.endsWith("/rpc/update_place"))!.init?.body));
  assert.equal(sent.p_place_id, PLACE_ID);
  assert.deepEqual(sent.p_place, { place_name: "새 이름", address: null, category: null, recommended_menu: [], mood: null, lat: null, lng: null });
  assert.equal(sent.p_kakao_map_url, `https://map.kakao.com/link/search/${encodeURIComponent("새 이름")}`);
});

test("add·update 입력 오류 → BAD_REQUEST (RPC 호출 없음)", async () => {
  const { fetch, calls } = fakeFetch([authOk]);
  const cases: unknown[] = [
    { action: "add", postId: "not-uuid", place: { place_name: "a" } },
    { action: "add", postId: POST_ID },
    { action: "add", postId: POST_ID, place: { place_name: " " } },
    { action: "add", postId: POST_ID, place: { place_name: "가".repeat(201) } },
    { action: "add", postId: POST_ID, place: { place_name: "a", address: "가".repeat(301) } },
    { action: "add", postId: POST_ID, place: { place_name: "a", category: "가".repeat(51) } },
    { action: "add", postId: POST_ID, place: { place_name: "a", mood: "가".repeat(101) } },
    { action: "add", postId: POST_ID, place: { place_name: "a", recommended_menu: Array(21).fill("m") } },
    { action: "add", postId: POST_ID, place: { place_name: "a", recommended_menu: ["가".repeat(101)] } },
    { action: "add", postId: POST_ID, place: { place_name: "a", recommended_menu: "파스타" } },
    { action: "add", postId: POST_ID, place: { place_name: "a", lat: 37.5 } },
    { action: "add", postId: POST_ID, place: { place_name: "a", lat: "37", lng: "127" } },
    { action: "add", postId: POST_ID, place: { place_name: "a", lat: 91, lng: 127 } },
    { action: "update", placeId: null, place: { place_name: "a" } },
    { action: "update", placeId: PLACE_ID, place: { place_name: 1 } },
  ];
  for (const c of cases) {
    await expectError(await handlePlaces(req(c), deps(fetch).d), 400, "BAD_REQUEST");
  }
  assert.ok(calls.every((c) => !c.url.includes("/rpc/")));
});

test("RPC 오류 매핑: P0002·NOT_FOUND → 404, LIMIT_EXCEEDED → 409, 22023 → 400, 토큰 오류 코드 401 → AUTH_REQUIRED, 그 밖 401·403 포함 → 503", async () => {
  const cases: Array<[Response, number, string]> = [
    [jsonResponse({ code: "P0002", message: "NOT_FOUND", details: null, hint: null }, 404), 404, "NOT_FOUND"],
    [jsonResponse({ code: "P0001", message: "LIMIT_EXCEEDED" }, 400), 409, "LIMIT_EXCEEDED"],
    [jsonResponse({ code: "22023", message: "place_input: 장소 필드 형식·길이" }, 400), 400, "BAD_REQUEST"],
    [jsonResponse({ code: "PGRST301", message: "JWT expired" }, 401), 401, "AUTH_REQUIRED"],
    [jsonResponse({ code: "PGRST303", message: "JWT expired" }, 401), 401, "AUTH_REQUIRED"],
    [jsonResponse({ code: 401, error_code: "bad_jwt", msg: "invalid JWT" }, 401), 401, "AUTH_REQUIRED"],
    [jsonResponse({ message: "Invalid API key", hint: "Double check your Supabase `anon` or `service_role` API key." }, 401), 503, "SERVICE_UNAVAILABLE"],
    [jsonResponse({ code: "42501", message: "permission denied for function add_place" }, 403), 503, "SERVICE_UNAVAILABLE"],
    [jsonResponse({ code: "XX000", message: "boom" }, 500), 503, "SERVICE_UNAVAILABLE"],
    [jsonResponse({ unexpected: true }), 503, "SERVICE_UNAVAILABLE"], // 200인데 행 모양이 다름
  ];
  for (const [response, status, code] of cases) {
    const { fetch } = fakeFetch([authOk, [/\/rpc\/add_place$/, () => response.clone()]]);
    await expectError(await handlePlaces(req({ action: "add", postId: POST_ID, place: { place_name: "a" } }), deps(fetch).d), status, code);
  }
  const net = fakeFetch([authOk, [/\/rpc\/update_place$/, () => Promise.reject(new TypeError("network"))]]);
  await expectError(await handlePlaces(req({ action: "update", placeId: PLACE_ID, place: { place_name: "a" } }), deps(net.fetch).d), 503, "SERVICE_UNAVAILABLE");
});

test("rpcErrorCode / parsePlaceInput 단위", () => {
  assert.equal(rpcErrorCode(400, "not json"), "SERVICE_UNAVAILABLE");
  assert.equal(rpcErrorCode(404, '{"code":"P0002","message":"x"}'), "NOT_FOUND");
  assert.deepEqual(parsePlaceInput({ place_name: "a", mood: " 데이트 ", recommended_menu: null }), {
    place_name: "a",
    address: null,
    category: null,
    recommended_menu: [],
    mood: "데이트",
    lat: null,
    lng: null,
  });
});
