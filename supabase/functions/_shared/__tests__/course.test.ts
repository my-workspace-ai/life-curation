// 코스 자동 추천: 순수 로직(_shared/course.ts) + places 함수 course action (계약 "코스 만들기 — course action")
import { test } from "node:test";
import assert from "node:assert/strict";
import { handlePlaces } from "../../places/handler.ts";
import type { PlacesDeps } from "../../places/handler.ts";
import {
  TRANSPORT_RULES, arrangeSaved, centroid, fillAnchor, kindOfCategory, legDistances, normalizeSlots, pickFill,
} from "../course.ts";
import type { CourseCandidate } from "../course.ts";
import type { SearchResult } from "../kakao.ts";
import type { FetchLike } from "../types.ts";
import { fakeFetch, jsonResponse } from "./fake-fetch.ts";
import type { Route } from "./fake-fetch.ts";

const C_LAT = 37.5445;
const C_LNG = 127.0557;
/** 북쪽으로 m미터 떨어진 위도 */
const north = (m: number) => C_LAT + (m / 6_371_008.8) * (180 / Math.PI);

const cand = (id: string, name: string, category: string | null, m: number): CourseCandidate => ({
  id, place_name: name, address: "서울 성동구 성수동 1", category, lat: north(m), lng: C_LNG,
});

// ---- 장소 종류 ----

test("kindOfCategory: 카페·볼거리·식사·제외·알 수 없음", () => {
  assert.equal(kindOfCategory("카페"), "cafe");
  assert.equal(kindOfCategory("커피전문점"), "cafe");
  assert.equal(kindOfCategory("제과,베이커리"), "cafe");
  assert.equal(kindOfCategory("디저트"), "cafe");
  assert.equal(kindOfCategory("관광지"), "sight");
  assert.equal(kindOfCategory("미술관"), "sight");
  assert.equal(kindOfCategory("공원"), "sight");
  assert.equal(kindOfCategory("데이트"), "sight");
  assert.equal(kindOfCategory("한식"), "meal");
  assert.equal(kindOfCategory("일식"), "meal");
  assert.equal(kindOfCategory("궁중요리"), "meal");
  assert.equal(kindOfCategory("바베큐"), "meal");
  assert.equal(kindOfCategory("술집"), null);
  assert.equal(kindOfCategory("호프,요리주점"), null);
  assert.equal(kindOfCategory("와인바"), null);
  assert.equal(kindOfCategory("바"), null);
  assert.equal(kindOfCategory("숙소"), null);
  assert.equal(kindOfCategory("호텔"), null);
  assert.equal(kindOfCategory(null), null);
  assert.equal(kindOfCategory("  "), null);
});

test("normalizeSlots: 코스 순서로 정리, 모르는 값·중복 제거", () => {
  assert.deepEqual(normalizeSlots(["dinner", "lunch", "cafe"]), ["lunch", "cafe", "dinner"]);
  assert.deepEqual(normalizeSlots(["cafe", "cafe", "brunch", 3]), ["cafe"]);
  assert.deepEqual(normalizeSlots([]), []);
});

// ---- 배치 ----

test("arrangeSaved: 칸마다 맞는 종류, 점심·저녁은 서로 다른 식당, 총 거리 짧은 조합", () => {
  const cs = [
    cand("m1", "식당1", "한식", 0),
    cand("m2", "식당2", "일식", 300),
    cand("m3", "먼 식당", "양식", 1400),
    cand("s1", "공원", "공원", 100),
    cand("c1", "카페1", "카페", 200),
  ];
  const r = arrangeSaved(cs, ["lunch", "sight", "cafe", "dinner"], TRANSPORT_RULES.walk.legMaxM);
  assert.deepEqual(r.map((c) => c?.id ?? null), ["m1", "s1", "c1", "m2"]);
});

test("arrangeSaved: 상한을 넘는 구간이 생기면 그 장소를 빼고 빈 칸으로 둔다", () => {
  const cs = [cand("m1", "식당1", "한식", 0), cand("c-far", "먼 카페", "카페", 4000)];
  const walk = arrangeSaved(cs, ["lunch", "cafe"], TRANSPORT_RULES.walk.legMaxM);
  // 둘 다 넣으면 4km 구간(걷기 상한 1.5km 초과) → 하나만 남긴다. 같은 1곳이면 id 순으로 앞선 쪽
  assert.equal(walk.filter((c) => c !== null).length, 1);
  const transit = arrangeSaved(cs, ["lunch", "cafe"], TRANSPORT_RULES.transit.legMaxM);
  assert.deepEqual(transit.map((c) => c?.id ?? null), ["m1", "c-far"]);
});

test("arrangeSaved: 종류를 모르거나 제외된 장소는 놓지 않고, 맞는 후보가 없으면 빈 칸", () => {
  const cs = [cand("x1", "모름", null, 0), cand("b1", "술집", "술집", 10), cand("c1", "카페", "카페", 20)];
  const r = arrangeSaved(cs, ["lunch", "cafe", "dinner"], 1500);
  assert.deepEqual(r.map((c) => c?.id ?? null), [null, "c1", null]);
  assert.deepEqual(arrangeSaved([], ["lunch"], 1500), [null]);
});

test("arrangeSaved: 같은 입력이면 순서와 관계없이 같은 결과", () => {
  const cs = [cand("m1", "A", "한식", 0), cand("m2", "B", "한식", 0), cand("c1", "C", "카페", 0)];
  const a = arrangeSaved(cs, ["lunch", "cafe", "dinner"], 1500).map((c) => c?.id);
  const b = arrangeSaved([...cs].reverse(), ["lunch", "cafe", "dinner"], 1500).map((c) => c?.id);
  assert.deepEqual(a, b);
  assert.deepEqual(a, ["m1", "c1", "m2"]);
});

test("arrangeSaved: 후보 30곳 전부 식당이어도 빠르게 끝난다", () => {
  const cs = Array.from({ length: 30 }, (_, i) => cand(`m${String(i).padStart(2, "0")}`, `식당${i}`, "한식", i * 20));
  const t0 = Date.now();
  const r = arrangeSaved(cs, ["lunch", "sight", "cafe", "dinner"], 1500);
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(r.filter((c) => c !== null).length, 2);
});

// ---- 빈 칸 ----

test("fillAnchor: 앞 칸, 없으면 뒤 칸, 둘 다 없으면 fallback", () => {
  const a = { lat: 1, lng: 1 };
  const b = { lat: 2, lng: 2 };
  assert.deepEqual(fillAnchor([a, null, b], 1, null), a);
  assert.deepEqual(fillAnchor([null, null, b], 0, null), b);
  assert.deepEqual(fillAnchor([null, null], 1, { lat: 9, lng: 9 }), { lat: 9, lng: 9 });
  assert.equal(fillAnchor([null], 0, null), null);
  assert.deepEqual(centroid([a, b]), { lat: 1.5, lng: 1.5 });
  assert.equal(centroid([]), null);
});

const sr = (name: string, m: number): SearchResult => ({ place_name: name, address: null, category: "한식", lat: north(m), lng: C_LNG });

test("pickFill: 앞·뒤 칸 거리 합이 가장 짧은 곳, 저장·코스 장소 이름은 뺀다", () => {
  const prev = { lat: north(0), lng: C_LNG };
  const next = { lat: north(1000), lng: C_LNG };
  // 사이에 있는 곳은 합이 1000으로 같다 → 이름 순. 바깥쪽은 더 길다
  const r = pickFill([sr("바깥", 1500), sr("나 사이", 500), sr("가 사이", 200)], prev, next, prev, []);
  assert.equal(r?.place_name, "가 사이");
  const excluded = pickFill([sr("가 사이", 200), sr("바깥", 1500)], prev, next, prev, ["가사이"]);
  assert.equal(excluded?.place_name, "바깥");
  assert.equal(pickFill([], prev, next, prev, []), null);
  // 이웃이 없으면 기준점에서 가까운 곳
  assert.equal(pickFill([sr("먼 곳", 900), sr("가까운 곳", 100)], null, null, prev, [])?.place_name, "가까운 곳");
});

test("legDistances: 첫 칸 null, 나머지 앞 칸에서 직선 거리, 합계", () => {
  const { legs, total } = legDistances([{ lat: north(0), lng: C_LNG }, { lat: north(300), lng: C_LNG }, { lat: north(500), lng: C_LNG }]);
  assert.deepEqual(legs, [null, 300, 200]);
  assert.equal(total, 500);
  assert.deepEqual(legDistances([]), { legs: [], total: 0 });
});

// ---- 핸들러 ----

const UID = "11111111-2222-4333-8444-555555555555";
const P1 = "aaaaaaaa-0000-4000-8000-000000000001";
const P2 = "aaaaaaaa-0000-4000-8000-000000000002";
const P3 = "aaaaaaaa-0000-4000-8000-000000000003";
const POST = "bbbbbbbb-0000-4000-8000-000000000001";
const SUPABASE_URL = "https://proj.supabase.co";
const ANON = "sb_publishable_ANON";
const KAKAO_KEY = "kakao-SECRET-key";

function b64url(s: string): string {
  return Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const TOKEN = `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ sub: UID, role: "authenticated" }))}.c2ln`;
const authOk: Route = [/\/auth\/v1\/user$/, () => jsonResponse({ id: UID })];

const row = (id: string, name: string, category: string | null, m: number | null) => ({
  id, post_id: POST, place_name: name, address: "서울 성동구 성수동 1", category,
  lat: m === null ? null : north(m), lng: m === null ? null : C_LNG,
});
const kdoc = (name: string, m: number, category = "음식점 > 한식") => ({
  place_name: name, category_name: category, road_address_name: "서울 성동구 성수이로 1", address_name: "서울 성동구 성수동 1",
  x: String(C_LNG), y: String(north(m)), distance: String(m),
});

interface Scenario {
  places?: () => Response;
  fd6?: () => Response;
  ce7?: () => Response;
  at4?: () => Response;
  ct1?: () => Response;
}

function routes(s: Scenario): Route[] {
  const empty = () => jsonResponse({ documents: [] });
  return [
    authOk,
    [/\/rest\/v1\/places\?/, () => (s.places ?? (() => jsonResponse([])))()],
    [/category_group_code=FD6/, () => (s.fd6 ?? empty)()],
    [/category_group_code=CE7/, () => (s.ce7 ?? empty)()],
    [/category_group_code=AT4/, () => (s.at4 ?? empty)()],
    [/category_group_code=CT1/, () => (s.ct1 ?? empty)()],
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

function req(body: unknown): Request {
  return new Request("http://localhost/functions/v1/places", {
    method: "POST",
    headers: { "content-type": "application/json", apikey: ANON, authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  });
}

const courseBody = (o: Record<string, unknown> = {}) => ({
  action: "course", placeIds: [P1, P2, P3], slots: ["lunch", "sight", "cafe", "dinner"], transport: "walk", ...o,
});

test("course 성공: 저장 장소 배치 + 빈 칸 카카오 채우기 + 거리·지도 링크, 본인 장소만 조회", async () => {
  const { fetch, calls } = fakeFetch(routes({
    places: () => jsonResponse([row(P1, "성수 국밥", "한식", 0), row(P2, "성수 카페", "카페", 400), row(P3, "좌표 없는 곳", "일식", null)]),
    at4: () => jsonResponse({ documents: [kdoc("서울숲", 300, "여행 > 공원"), kdoc("성수 카페", 200, "여행 > 관광명소")] }),
    fd6: () => jsonResponse({ documents: [kdoc("성수 국밥", 100), kdoc("저녁 식당", 500), kdoc("먼 식당", 1500)] }),
  }));
  const { d, lines } = deps(fetch);
  const res = await handlePlaces(req(courseBody()), d);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  const c = body.course;
  assert.equal(c.transport, "walk");
  assert.deepEqual(c.missing, []);
  assert.deepEqual(c.stops.map((s: { slot: string }) => s.slot), ["lunch", "sight", "cafe", "dinner"]);
  assert.deepEqual(c.stops.map((s: { place_name: string }) => s.place_name), ["성수 국밥", "서울숲", "성수 카페", "저녁 식당"]);
  assert.deepEqual(c.stops.map((s: { source: string }) => s.source), ["saved", "suggested", "saved", "suggested"]);
  assert.equal(c.stops[0].place_id, P1);
  assert.equal(c.stops[1].place_id, null);
  assert.equal(c.stops[0].leg_distance_m, null);
  assert.equal(c.stops[1].leg_distance_m, 300);
  assert.equal(c.stops[2].leg_distance_m, 100);
  assert.equal(c.stops[3].leg_distance_m, 100);
  assert.equal(c.total_distance_m, 500);
  assert.match(c.stops[0].naver_map_url, /^https:\/\/map\.naver\.com\//);
  assert.match(c.stops[0].kakao_map_url, /^https:\/\/map\.kakao\.com\//);

  const placesCall = calls.find((x) => x.url.includes("/rest/v1/places?"));
  assert.ok(placesCall);
  const p = new URL(placesCall.url).searchParams;
  assert.equal(p.get("id"), `in.(${P1},${P2},${P3})`);
  assert.equal(p.get("user_id"), `eq.${UID}`);
  assert.equal(placesCall.init?.headers && (placesCall.init.headers as Record<string, string>).Authorization, `Bearer ${TOKEN}`);
  // 걷기 = 반경 800m, 카페 칸은 저장 장소로 찼으니 CE7 호출 없음, 볼거리는 AT4에서 찾아 CT1 호출 없음
  const kakao = calls.filter((x) => x.url.includes("category.json"));
  assert.ok(kakao.every((x) => new URL(x.url).searchParams.get("radius") === "800"));
  assert.ok(!kakao.some((x) => x.url.includes("CE7") || x.url.includes("CT1")));
  assert.ok(lines.some((l) => l.includes("[places] course candidates=2") && l.includes("saved=2 suggested=2") && l.includes("kakao=ok")));
  assert.ok(lines.every((l) => !l.includes(KAKAO_KEY)));
});

test("course: AT4 결과가 없으면 CT1, 카카오 실패 칸은 missing으로 200", async () => {
  const { fetch } = fakeFetch(routes({
    places: () => jsonResponse([row(P1, "성수 국밥", "한식", 0)]),
    ct1: () => jsonResponse({ documents: [kdoc("성수 미술관", 200, "문화,예술 > 미술관")] }),
    ce7: () => new Response("boom", { status: 500 }),
  }));
  const { d, lines } = deps(fetch);
  const res = await handlePlaces(req(courseBody({ slots: ["lunch", "sight", "cafe"], transport: "car" })), d);
  assert.equal(res.status, 200);
  const { course } = await res.json();
  assert.deepEqual(course.stops.map((s: { place_name: string }) => s.place_name), ["성수 국밥", "성수 미술관"]);
  assert.deepEqual(course.missing, ["cafe"]);
  assert.ok(lines.some((l) => l.includes("kakao=partial") && l.includes("CE7")));
});

test("course: 카카오 키가 없으면 저장 장소만으로 응답", async () => {
  const { fetch, calls } = fakeFetch(routes({ places: () => jsonResponse([row(P1, "성수 카페", "카페", 0)]) }));
  const { d } = deps(fetch, { kakaoRestApiKey: undefined });
  const res = await handlePlaces(req(courseBody()), d);
  assert.equal(res.status, 200);
  const { course } = await res.json();
  assert.deepEqual(course.stops.map((s: { slot: string }) => s.slot), ["cafe"]);
  assert.deepEqual(course.missing, ["lunch", "sight", "dinner"]);
  assert.ok(!calls.some((x) => x.url.includes("kakao")));
});

test("course: 좌표 있는 저장 장소가 없으면 400", async () => {
  const { fetch } = fakeFetch(routes({ places: () => jsonResponse([row(P3, "좌표 없는 곳", "한식", null)]) }));
  const res = await handlePlaces(req(courseBody()), deps(fetch).d);
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error.code, "BAD_REQUEST");
  assert.match(body.error.message, /좌표/);
});

test("course: 입력 검증 (placeIds·slots·transport)", async () => {
  const bad = [
    courseBody({ placeIds: [] }),
    courseBody({ placeIds: ["not-uuid"] }),
    courseBody({ placeIds: Array.from({ length: 31 }, () => P1) }),
    courseBody({ slots: [] }),
    courseBody({ slots: ["lunch", "lunch"] }),
    courseBody({ slots: ["brunch"] }),
    courseBody({ transport: "bike" }),
  ];
  for (const b of bad) {
    const { fetch, calls } = fakeFetch(routes({}));
    const res = await handlePlaces(req(b), deps(fetch).d);
    assert.equal(res.status, 400, JSON.stringify(b));
    assert.ok(!calls.some((x) => x.url.includes("/rest/v1/places")));
  }
});
