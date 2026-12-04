// QA (독립 검증): 장소 편집 + 좌표 보강 + My Page 검색·필터.
// 계약: docs/api-contract.md "좌표 보강", "장소 편집 — places 함수". 찾은 문제는 올바른 기대값의 todo 로 남긴다 (고쳐지면 todo 를 뗀다).
// 실행: node --experimental-strip-types --no-warnings --test tests/e2e/*.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { handlePlaces, rpcErrorCode } from "../../supabase/functions/places/handler.ts";
import type { PlacesDeps } from "../../supabase/functions/places/handler.ts";
import { geocodePlaces } from "../../supabase/functions/_shared/kakao.ts";
import type { LocatedPlace } from "../../supabase/functions/_shared/types.ts";
import { fakeStore } from "../../supabase/functions/_shared/__tests__/fake-store.ts";
import { createPlacesClient, describePlacesFailure, draftFromPlace, placeInputFromDraft } from "../../app/src/lib/placesClient.ts";
import { isMissingColumnError, selectPostsWithFallback, POSTS_SELECT, POSTS_SELECT_LEGACY } from "../../app/src/lib/myPosts.ts";
import { filterPlaces, regionOf } from "../../app/src/lib/postFilter.ts";
import type { SavedPost } from "../../app/src/lib/myPosts.ts";
import { SUPABASE_ANON, SUPABASE_HOST, SUPABASE_URL, YT_ID, json, shareToAnalyze } from "./helpers.ts";

const UID = "6f1c2b3a-1234-4abc-8def-0123456789ab";
const POST_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const PLACE_ID = "bbbbbbbb-2222-4333-8444-555555555555";
const KAKAO_KEY = "kakao-QA-SECRET-0007";

function b64url(s: string): string {
  return Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const USER_TOKEN = `${b64url('{"alg":"HS256","typ":"JWT"}')}.${b64url(JSON.stringify({ sub: UID, role: "authenticated", exp: 9999999999 }))}.QA-USER-sig-0008`;

function placesReq(body: unknown, token: string | null = USER_TOKEN): Request {
  const headers: Record<string, string> = { "content-type": "application/json", apikey: SUPABASE_ANON };
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request("http://localhost/functions/v1/places", { method: "POST", headers, body: JSON.stringify(body) });
}

function placeRow(o: Record<string, unknown> = {}) {
  return {
    id: PLACE_ID, post_id: POST_ID, user_id: UID, position: 0, place_name: "x", address: null, category: null,
    recommended_menu: [], mood: null, lat: null, lng: null,
    naver_map_url: "https://map.naver.com/p/search/x", kakao_map_url: "https://map.kakao.com/link/search/x",
    is_public: false, origin: "user", created_at: "2026-12-02T00:00:00Z", updated_at: "2026-12-02T00:00:00Z", ...o,
  };
}

/** 가짜 Supabase(auth + rpc). rpc 는 받은 본문을 기록하고 주어진 응답을 돌려준다 */
function placesDeps(rpc: (fn: string, body: any) => Response, kakao?: (url: string) => Response) {
  const lines: string[] = [];
  const rpcBodies: any[] = [];
  const d: PlacesDeps = {
    fetch: async (url, init) => {
      const u = new URL(url);
      if (u.hostname === "dapi.kakao.com") {
        if (!kakao) throw new Error("unexpected kakao call");
        return kakao(url);
      }
      if (u.hostname !== SUPABASE_HOST) throw new Error(`unexpected outbound: ${url}`);
      if (u.pathname === "/auth/v1/user") return json({ id: UID });
      const m = /^\/rest\/v1\/rpc\/(add_place|update_place)$/.exec(u.pathname);
      if (m) {
        const body = JSON.parse(String(init?.body));
        rpcBodies.push({ fn: m[1], body });
        return rpc(m[1], body);
      }
      throw new Error(`unexpected supabase call: ${url}`);
    },
    supabaseUrl: SUPABASE_URL,
    supabaseAnonKey: SUPABASE_ANON,
    kakaoRestApiKey: KAKAO_KEY,
    log: (l) => lines.push(l),
  };
  return { d, lines, rpcBodies };
}

// ---------------------------------------------------------------- places 함수: 경계 입력

test("places add: 경계 입력은 RPC 전에 BAD_REQUEST (좌표 한쪽·범위 밖·메뉴 타입 혼합·공백뿐 이름·이름 201자)", async () => {
  const cases: Array<[string, unknown]> = [
    ["lat만", { place_name: "a", lat: 37.5 }],
    ["lng만", { place_name: "a", lng: 127 }],
    ["lat 범위 밖", { place_name: "a", lat: 90.0001, lng: 127 }],
    ["lng 범위 밖", { place_name: "a", lat: 37, lng: -180.5 }],
    ["lat 문자열", { place_name: "a", lat: "37.5", lng: 127 }],
    ["메뉴 타입 혼합", { place_name: "a", recommended_menu: ["라떼", 3] }],
    ["메뉴 21개", { place_name: "a", recommended_menu: Array.from({ length: 21 }, (_, i) => `m${i}`) }],
    ["이름 공백뿐", { place_name: "   " }],
    ["이름 201자", { place_name: "가".repeat(201) }],
    ["주소 숫자", { place_name: "a", address: 12 }],
  ];
  for (const [name, place] of cases) {
    const { d, rpcBodies } = placesDeps(() => json(placeRow()));
    const res = await handlePlaces(placesReq({ action: "add", postId: POST_ID, place }), d);
    assert.equal(res.status, 400, name);
    assert.equal((await res.json()).error.code, "BAD_REQUEST", name);
    assert.equal(rpcBodies.length, 0, `${name}: RPC 호출 없음`);
  }
});

test("places add: 이모지 200자(코드 포인트) 이름은 서버가 받는다 (DB length()도 코드 포인트)", async () => {
  const name = "🍝".repeat(200);
  const { d, rpcBodies } = placesDeps((_, body) => json(placeRow({ place_name: body.p_place.place_name })));
  const res = await handlePlaces(placesReq({ action: "add", postId: POST_ID, place: { place_name: name } }), d);
  assert.equal(res.status, 200);
  assert.equal(rpcBodies[0].body.p_place.place_name, name);
  assert.match(rpcBodies[0].body.p_naver_map_url, /^https:\/\/map\.naver\.com\//);
  assert.match(rpcBodies[0].body.p_kakao_map_url, /^https:\/\/map\.kakao\.com\//);
});

test("places add: 21번째 장소 → RPC LIMIT_EXCEEDED(P0001) → 409", async () => {
  const { d } = placesDeps(() => json({ code: "P0001", message: "LIMIT_EXCEEDED", details: null, hint: null }, 400));
  const res = await handlePlaces(placesReq({ action: "add", postId: POST_ID, place: { place_name: "a" } }), d);
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "LIMIT_EXCEEDED");
});

test("places update: 남의 장소(P0002) → 404, 키·토큰은 응답·로그에 없음", async () => {
  const { d, lines } = placesDeps(() => json({ code: "P0002", message: "NOT_FOUND" }, 404));
  const res = await handlePlaces(placesReq({ action: "update", placeId: PLACE_ID, place: { place_name: "a" } }), d);
  const raw = await res.text();
  assert.equal(res.status, 404);
  for (const s of [KAKAO_KEY, USER_TOKEN, "QA-USER-sig-0008", SUPABASE_ANON]) {
    assert.ok(!raw.includes(s) && !lines.join("\n").includes(s), `노출: ${s}`);
  }
});

test("places search: 카카오 401 → 502 SEARCH_FAILED, 키는 응답·로그에 없음, 검색어 줄바꿈은 로그 한 줄", async () => {
  const { d, lines } = placesDeps(() => json({}), () => json({ errorType: "AccessDeniedError", message: `bad key ${KAKAO_KEY}` }, 401));
  const res = await handlePlaces(placesReq({ action: "search", query: "성수\n[places] error=FAKE" }), d);
  const raw = await res.text();
  assert.equal(res.status, 502);
  assert.ok(!raw.includes(KAKAO_KEY));
  assert.ok(!lines.join("\n").includes(KAKAO_KEY), lines.join("\n"));
  assert.ok(!lines.some((l) => l.startsWith("[places] error=FAKE")), "로그 인젝션");
});

test("places search: 사용자 한도 60회 뒤 429 + Retry-After, 카카오 호출 없음", async () => {
  let kakaoCalls = 0;
  const { d } = placesDeps(() => json({}), () => {
    kakaoCalls++;
    return json({ documents: [] });
  });
  d.store = fakeStore();
  d.now = () => new Date("2026-12-02T01:10:00Z");
  for (let i = 0; i < 60; i++) assert.equal((await handlePlaces(placesReq({ action: "search", query: "카페" }), d)).status, 200);
  const res = await handlePlaces(placesReq({ action: "search", query: "카페" }), d);
  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get("retry-after")) > 0);
  assert.equal(kakaoCalls, 60);
});

test("rpcErrorCode: PostgREST/게이트웨이 401 'Invalid API key'는 계약상 503 SERVICE_UNAVAILABLE", () => {
  assert.equal(rpcErrorCode(401, JSON.stringify({ message: "Invalid API key", hint: "Double check your Supabase `anon` or `service_role` API key." })), "SERVICE_UNAVAILABLE");
});

// ---------------------------------------------------------------- 앱 placesClient ↔ 서버 오류 코드

function clientWith(res: () => Response) {
  return createPlacesClient({ supabaseUrl: SUPABASE_URL, anonKey: SUPABASE_ANON, fetch: async () => res(), networkRetryDelaysMs: [], sleep: async () => {} });
}

test("앱: 서버 BAD_REQUEST·LIMIT_EXCEEDED·NOT_FOUND·RATE_LIMITED 코드를 그대로 읽는다", async () => {
  for (const [code, status] of [["BAD_REQUEST", 400], ["LIMIT_EXCEEDED", 409], ["NOT_FOUND", 404], ["RATE_LIMITED", 429]] as const) {
    const c = clientWith(() => json({ ok: false, error: { code, message: "m" } }, status));
    const r = await c.add(POST_ID, { place_name: "a" }, "tok");
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.error.code, code);
  }
});

test("앱: 서버 503 SERVICE_UNAVAILABLE을 계약 코드로 읽고 '잠시 후 다시' 안내", async () => {
  const c = clientWith(() => json({ ok: false, error: { code: "SERVICE_UNAVAILABLE", message: "잠시 후 다시 시도해 주세요" } }, 503));
  const r = await c.update(PLACE_ID, { place_name: "a" }, "tok");
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.error.code, "SERVICE_UNAVAILABLE");
  const d = describePlacesFailure(r);
  assert.equal(d.retryable, true);
  assert.notEqual(d.title, "서버 응답을 이해하지 못했어요");
});

test("앱: 503 SERVICE_UNAVAILABLE이 와도 AUTH_REQUIRED·UNAUTHORIZED로 바뀌지 않는다 (로그아웃·키 안내 없음)", async () => {
  const c = clientWith(() => json({ ok: false, error: { code: "SERVICE_UNAVAILABLE", message: "x" } }, 503));
  const r = await c.search("카페", "tok");
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.notEqual(r.error.code, "AUTH_REQUIRED");
    assert.notEqual(r.error.code, "UNAUTHORIZED");
    assert.equal(describePlacesFailure(r).retryable, true);
  }
});

test("앱: 이모지 이름 200자(코드 포인트)는 서버가 받으므로 앱도 막지 않는다", () => {
  const draft = { ...draftFromPlace({ place_name: "🍝".repeat(150), address: null, category: null, lat: null, lng: null }) };
  assert.equal(placeInputFromDraft(draft).ok, true);
});

test("앱 편집 시트: 이름·주소를 고치면 좌표를 빼고, 메뉴만 고치면 좌표 유지, 되돌리면 다시 실음", () => {
  const base = draftFromPlace({ place_name: "성수 파스타집", address: "서울 성동구 연무장길 1", category: "양식", recommended_menu: ["파스타"], mood: null, lat: 37.5, lng: 127.05 });
  const menuOnly = placeInputFromDraft({ ...base, menuText: "라자냐" });
  assert.ok(menuOnly.ok && menuOnly.input.lat === 37.5 && menuOnly.input.lng === 127.05);
  const renamed = placeInputFromDraft({ ...base, place_name: "성수 파스타" });
  assert.ok(renamed.ok && renamed.input.lat === undefined && renamed.input.lng === undefined);
  const readdr = placeInputFromDraft({ ...base, address: "서울 성동구" });
  assert.ok(readdr.ok && readdr.input.lat === undefined);
  const spaced = placeInputFromDraft({ ...base, place_name: "  성수 파스타집  " });
  assert.ok(spaced.ok && spaced.input.lat === 37.5, "앞뒤 공백만 다르면 같은 이름");
  // 주소 칸을 비우면(통째 교체) 서버에서 주소·좌표 모두 지워진다
  const cleared = placeInputFromDraft({ ...base, address: "" });
  assert.ok(cleared.ok && cleared.input.address === undefined && cleared.input.lat === undefined);
});

// ---------------------------------------------------------------- 마이그레이션 전 서버 대체 조회

test("selectPostsWithFallback: PostgREST 42703(places_1.origin 없음) → 기존 select로 다시, 다른 오류는 그대로", async () => {
  const seen: string[] = [];
  const r = await selectPostsWithFallback(async (select) => {
    seen.push(select);
    return select === POSTS_SELECT
      ? { data: null, error: { code: "42703", message: "column places_1.origin does not exist" } }
      : { data: [], error: null };
  });
  assert.deepEqual(seen, [POSTS_SELECT, POSTS_SELECT_LEGACY]);
  assert.equal(r.error, null);

  const seen2: string[] = [];
  const r2 = await selectPostsWithFallback(async (select) => {
    seen2.push(select);
    return { data: null, error: { code: "42501", message: "permission denied for table posts" } };
  });
  assert.equal(seen2.length, 1);
  assert.equal(r2.error?.code, "42501");
  assert.equal(isMissingColumnError({ code: "PGRST204", message: "Could not find the 'updated_at' column of 'places' in the schema cache" }), true);
});

// ---------------------------------------------------------------- My Page 필터

function savedPost(id: string, caption: string, places: Array<{ place_name: string; address: string | null; category: string | null }>): SavedPost {
  return {
    id, platform: "youtube", sourceUrl: "https://www.youtube.com/shorts/x", caption, thumbnailPath: null, thumbnailUrl: null, createdAt: null,
    places: places.map((p, i) => ({ ...p, recommended_menu: [], mood: null, lat: null, lng: null, naver_map_url: "https://map.naver.com/p/search/x", kakao_map_url: "https://map.kakao.com/link/search/x", id: `${id}-${i}`, origin: "ai", updatedAt: null })),
  } as SavedPost;
}

test("My Page 필터: 카테고리·지역은 한 장소가 함께 만족, 검색어는 공백·대소문자 무시", () => {
  const posts = [
    savedPost("a", "송리단길 투어", [{ place_name: "카페 A", address: "서울 송파구 백제고분로 1", category: "카페" }, { place_name: "식당 B", address: "서울 성동구 1", category: "한식" }]),
    savedPost("b", "Cafe Tour", [{ place_name: "카페 C", address: "서울특별시 성동구 2", category: "카페" }]),
    savedPost("c", "없음", []),
  ];
  assert.deepEqual(filterPlaces(posts, { category: "카페", region: "서울 성동구" }).map((h) => h.post.id), ["b"]);
  assert.deepEqual(filterPlaces(posts, { query: "cafetour" }).map((h) => h.post.id), ["b"]);
  assert.deepEqual(filterPlaces(posts, { query: "송파구백제" }).map((h) => h.post.id), ["a"]);
  assert.deepEqual(filterPlaces(posts, { category: "카페" }).map((h) => h.post.id), ["a", "b"]);
  assert.equal(regionOf("경기 광주시 오포읍"), "경기 광주시");
  assert.equal(regionOf("성수동"), null);
});

// ---------------------------------------------------------------- 좌표 보강: 이름 일치 오탐

function lp(place_name: string, address: string | null): LocatedPlace {
  return { place_name, address, category: null, recommended_menu: [], mood: null, lat: null, lng: null };
}
const kakaoFetch = (docs: unknown[]) => async () => json({ documents: docs });
const doc = (place_name: string, addr: string, x = "127.0", y = "37.5") => ({ place_name, road_address_name: addr, address_name: addr, category_name: "음식점 > 카페", x, y });

test("좌표 보강: 주소의 시·군·구가 다르면 같은 이름이어도 채우지 않는다", async () => {
  const g = await geocodePlaces([lp("성수 파스타집", "서울 성동구")], { apiKey: KAKAO_KEY, fetch: kakaoFetch([doc("성수 파스타집", "서울 마포구 망원로 1")]) });
  assert.equal(g.filled, 0);
  assert.equal(g.places[0].lat, null);
});

test("좌표 보강: 키 없음·카카오 장애면 그대로 (예외 없음)", async () => {
  const g1 = await geocodePlaces([lp("a", null)], { apiKey: undefined, fetch: async () => { throw new Error("no call"); } });
  assert.equal(g1.filled, 0);
  const g2 = await geocodePlaces([lp("성수 파스타집", null)], { apiKey: KAKAO_KEY, fetch: async () => json({ msg: "x" }, 500) });
  assert.equal(g2.filled, 0);
  assert.equal(g2.failures, 1);
});

test("좌표 보강: 주소 없는 체인 이름('스타벅스')은 첫 지점 좌표·주소로 확정하지 않는다", async () => {
  const g = await geocodePlaces([lp("스타벅스", null)], { apiKey: KAKAO_KEY, fetch: kakaoFetch([doc("스타벅스 강남R점", "서울 강남구 강남대로 390")]) });
  assert.equal(g.filled, 0);
  assert.equal(g.places[0].address, null);
});

test("좌표 보강: 일반명사 2글자 이름('카페')은 다른 가게('카페 어니언 성수')와 일치로 보지 않는다", async () => {
  const g = await geocodePlaces([lp("카페", null)], { apiKey: KAKAO_KEY, fetch: kakaoFetch([doc("카페 어니언 성수", "서울 성동구 아차산로9길 8")]) });
  assert.equal(g.filled, 0);
});

// ---------------------------------------------------------------- analyze 저장분 응답: 편집으로 10곳 초과

test("analyze 저장분(X-Analyze-Cache: saved): 편집으로 10곳을 넘은 게시물은 최대 20개까지 돌려주고 places_count check(0~20)와 맞는다", async () => {
  const store = fakeStore();
  const pending: Promise<unknown>[] = [];
  const places = Array.from({ length: 25 }, (_, i) => ({
    position: i, place_name: `장소 ${i}`, address: null, category: null, recommended_menu: [], mood: null, lat: null, lng: null,
    naver_map_url: "https://map.naver.com/p/search/x", kakao_map_url: "https://map.kakao.com/link/search/x",
  }));
  const r = await shareToAnalyze(
    `https://youtube.com/shorts/${YT_ID}`,
    {
      supabase: (url) => {
        const u = new URL(url);
        if (u.pathname === "/auth/v1/user") return json({ id: UID });
        if (u.pathname === "/rest/v1/posts") return json([{ id: POST_ID, caption: "c", thumbnail_path: null, thumbnail_source_url: null, places }]);
        throw new Error(`unexpected ${url}`);
      },
    },
    { supabaseUrl: SUPABASE_URL, supabaseAnonKey: SUPABASE_ANON, store, background: (p) => void pending.push(p) },
    `Bearer ${USER_TOKEN}`,
  );
  await Promise.all(pending);
  assert.equal(r.status, 200);
  assert.equal(store.events[0]?.cache, "saved");
  assert.equal(r.body.places.length, 20);
  assert.equal(r.body.places[19].place_name, "장소 19");
  assert.equal(r.body.result.place_name, "장소 0");
  const ev = store.events[0];
  assert.ok(ev && ev.places_count === 20, `places_count=${ev?.places_count}`);
});
