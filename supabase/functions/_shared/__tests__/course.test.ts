// 코스 자동 추천: 순수 로직(_shared/course.ts) + places 함수 course action (계약 "코스 만들기 — course action")
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handlePlaces } from "../../places/handler.ts";
import type { PlacesDeps } from "../../places/handler.ts";
import {
  TRANSPORT_RULES, arrangeSaved, backtrackMeters, centroid, fillAnchor, isBarCategory, kindOfCategory, legDistances, normalizeSlots, pickFill,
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

test("kindOfCategory: 술집은 식사가 아니고 카페 브랜드, 볼거리, 갈 곳이 아닌 업종을 구분한다", () => {
  const want: Record<string, readonly string[]> = {
    null: ["이자카야", "일식 > 이자카야", "펍", "맥주", "수제맥주", "실내포장마차", "포장마차", "와인", "하이볼", "소주", "요리주점", "칵테일 바", "오뎅바", "양식 > 바",
      "미용실", "네일", "네일샵", "헤어샵", "옷가게", "의류", "패션", "헬스장", "필라테스", "병원", "치과", "약국", "찜질방", "사진관", "편의점", "대형마트", "주차장",
      "숙소", "한옥스테이", "글램핑", "호텔 레스토랑"],
    cafe: ["스타벅스", "투썸플레이스", "커피전문점 > 스타벅스", "메가MGC커피", "공차", "배스킨라빈스", "빵집", "소금빵", "베이글", "아이스크림", "도너츠", "전통찻집", "북카페", "케이크"],
    sight: ["수목원", "사찰", "산", "섬", "영화관", "캠핑장", "캠핑,야영장", "도서관", "식물원", "전통시장", "시장", "먹자골목 거리", "볼거리", "테마파크", "숲", "문화센터", "팝업스토어", "해수욕장", "온천", "편집샵", "소품샵", "수산시장, 명소"],
    meal: ["먹거리 식당", "시장통닭", "한식", "브런치", "바베큐", "스테이크", "스파게티", "생태탕", "국밥", "산채비빔밥", "섬진강재첩", "음식점", "삼겹살"],
  };
  for (const [kind, list] of Object.entries(want)) for (const c of list) assert.equal(String(kindOfCategory(c)), kind, c);
});

test("kindOfCategory: 함께 적힌 종류와 낱말 일부를 잘못 읽지 않는다 (독립 검증 회귀)", () => {
  const want: Record<string, readonly string[]> = {
    meal: ["치킨/맥주", "치킨,맥주", "피자/맥주", "양식/와인바", "일식/이자카야", "한식/막걸리", "전/막걸리", "와인숙성 삼겹살", "스파이시 치킨", "브런치/와인", "이탈리안 와인", "와인 레스토랑", "와인 다이닝",
      "와인&다이닝", "패션후르츠", "찐빵", "한식/스테이", "사찰음식", "정원식당"],
    cafe: ["카페/펍", "카페, 와인바", "카페, 칵테일", "베이커리/와인", "북카페/와인", "카페/스테이", "빵집"],
    sight: ["전통시장·먹거리", "시장(먹거리)", "카페거리", "전시/와인", "극장", "공연장", "정원", "한옥마을", "자연휴양림", "축제", "맥주 축제"],
    null: ["이자카야/일식", "와인", "수제맥주", "맥주집", "막걸리집", "와인 바", "음식점 > 술집 > 호프,요리주점", "양식 > 바", "호텔/레스토랑", "패션"],
  };
  for (const [kind, list] of Object.entries(want)) for (const c of list) assert.equal(String(kindOfCategory(c)), kind, c);
  for (const c of ["이자카야/일식", "와인", "맥주집"]) assert.ok(isBarCategory(c), c);
  for (const c of ["일식/이자카야", "치킨/맥주", "호텔 바"]) assert.ok(!isBarCategory(c), c);
});

test("arrangeSaved: 술집을 식사 칸에 놓지 않는다", () => {
  const cs = ["이자카야", "펍", "와인", "포장마차"].map((c, i) => cand(`b${i}`, `가게${i}`, c, i * 10));
  assert.deepEqual(arrangeSaved(cs, ["lunch", "dinner"], 1500), [null, null]);
});

test("poll_category_kind(SQL)의 정규식은 코스 짜기와 같다", () => {
  const ts = readFileSync(new URL("../course.ts", import.meta.url), "utf8");
  const sql = readFileSync(new URL("../../../migrations/20261204020000_plan_lifecycle.sql", import.meta.url), "utf8");
  const names = ["BAR_STRONG", "BAR_WEAK", "DRINK_ONLY", "MEAL_WORDS", "LODGING_WORDS", "CAFE_BRANDS", "CAFE_WORDS", "SIGHT_WORDS", "SIGHT_WORD_END", "ERRAND_WORDS", "KIND_SEPARATOR"];
  for (const n of names) {
    const source = new RegExp(`^const ${n} = /(.+)/i?;$`, "m").exec(ts)?.[1];
    assert.ok(source && sql.includes(`  ${n.toLowerCase()} constant text := '${source}';`), n);
  }
});

test("kindOfCategory: 카페·볼거리·식사·제외·알 수 없음", () => {
  assert.equal(kindOfCategory("카페"), "cafe");
  assert.equal(kindOfCategory("커피전문점"), "cafe");
  assert.equal(kindOfCategory("제과,베이커리"), "cafe");
  assert.equal(kindOfCategory("디저트"), "cafe");
  assert.equal(kindOfCategory("관광지"), "sight");
  for (const c of ["미술관", "뮤지엄", "아트센터", "공연장 > 아트센터"]) assert.equal(kindOfCategory(c), "sight");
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
  const r = pickFill([sr("바깥", 1500), sr("나 사이", 500), sr("가 사이", 200)], [prev], [next], prev, []);
  assert.equal(r?.place_name, "가 사이");
  const excluded = pickFill([sr("가 사이", 200), sr("바깥", 1500)], [prev], [next], prev, ["가사이"]);
  assert.equal(excluded?.place_name, "바깥");
  assert.equal(pickFill([], [prev], [next], prev, []), null);
  // 이웃이 없으면 기준점에서 가까운 곳
  assert.equal(pickFill([sr("먼 곳", 900), sr("가까운 곳", 100)], [], [], prev, [])?.place_name, "가까운 곳");
});

// ---- 되돌아가는 동선 ----

const east = (m: number) => C_LNG + (m / (6_371_008.8 * Math.cos((C_LAT * Math.PI) / 180))) * (180 / Math.PI);
/** 기준점에서 동쪽 x·북쪽 y 미터 */
const at = (x: number, y: number) => ({ lat: north(y), lng: east(x) });
const candAt = (id: string, category: string, x: number, y: number): CourseCandidate => ({ id, place_name: id, address: null, category, ...at(x, y) });
const near = (v: number, want: number, tol = 1) => assert.ok(Math.abs(v - want) <= tol, `${v} ≈ ${want}`);

test("backtrackMeters: 직진·직각은 0, 되돌아가면 짧은 쪽 구간만큼", () => {
  assert.equal(backtrackMeters([]), 0);
  assert.equal(backtrackMeters([at(0, 0), at(500, 0)]), 0);
  near(backtrackMeters([at(0, 0), at(500, 0), at(1000, 0)]), 0);
  near(backtrackMeters([at(0, 0), at(500, 0), at(500, 500)]), 0, 2);
  near(backtrackMeters([at(0, 0), at(1000, 0), at(700, 0)]), 300);
  near(backtrackMeters([at(0, 0), at(300, 0), at(-700, 0)]), 300);
  // 60도로 꺾이면 절반 (정삼각형)
  near(backtrackMeters([at(0, 0), at(600, 0), at(300, 519.6)]), 300, 2);
  // 같은 자리에 머무는 구간은 0
  assert.equal(backtrackMeters([at(0, 0), at(0, 0), at(300, 0)]), 0);
});

test("backtrackMeters: 같은 건물이나 바로 옆 장소를 거쳐도 되돌아간 길을 센다", () => {
  near(backtrackMeters([at(0, 0), at(600, 0), at(600, 0), at(0, 0)]), 600);
  near(backtrackMeters([at(0, 0), at(600, 0), at(605, 0), at(0, 0)]), 600, 5);
  near(backtrackMeters([at(0, 0), at(600, 0), at(600, 40), at(0, 40)]), 600, 5);
  assert.equal(backtrackMeters([at(0, 0), at(600, 0), at(610, 0)]), 0);
});

test("backtrackMeters: 날짜변경선을 넘어도 짧은 쪽 거리로 센다", () => {
  const back = backtrackMeters([{ lat: 0, lng: 179.995 }, { lat: 0, lng: -179.999 }, { lat: 0, lng: 179.999 }]);
  near(back, 222, 2);
});

test("backtrackMeters: 엇갈리는 구간은 짧은 쪽 길이를 더한다", () => {
  // (0,0)→(1000,0)→(500,400)→(500,-100): 첫 구간과 셋째 구간이 엇갈린다
  const crossed = backtrackMeters([at(0, 0), at(1000, 0), at(500, 400), at(500, -100)]);
  const open = backtrackMeters([at(0, 0), at(1000, 0), at(500, 400), at(500, 100)]);
  assert.ok(crossed - open > 450, `${crossed} ${open}`);
  // 한 바퀴 돌아 처음 자리로 오는 것은 엇갈림이 아니다
  near(backtrackMeters([at(0, 0), at(500, 0), at(500, 500), at(0, 500), at(0, 0)]), 0, 3);
});

test("backtrackMeters: 방향을 뒤집어도 같다", () => {
  const path = [at(0, 0), at(800, 100), at(200, 300), at(900, -200)];
  near(backtrackMeters(path), backtrackMeters([...path].reverse()), 0.5);
});

test("arrangeSaved: 거리가 조금 길어도 되돌아가지 않는 조합을 고른다", () => {
  // 볼거리(0) → 카페(600) 다음 저녁: 되돌아가는 back(거리 400)보다 앞으로 가는 fwd(거리 500)
  const cs = [candAt("s", "공원", 0, 0), candAt("c", "카페", 600, 0), candAt("back", "한식", 200, 0), candAt("fwd", "한식", 1100, 0)];
  assert.deepEqual(arrangeSaved(cs, ["sight", "cafe", "dinner"], 1500).map((c) => c?.id), ["s", "c", "fwd"]);
});

test("arrangeSaved: 훨씬 멀리 돌아가면서까지 되돌아감을 피하지는 않는다", () => {
  const cs = [candAt("s", "공원", 0, 0), candAt("c", "카페", 600, 0), candAt("back", "한식", 400, 0), candAt("z-far", "한식", 1900, 0)];
  assert.deepEqual(arrangeSaved(cs, ["sight", "cafe", "dinner"], 1500).map((c) => c?.id), ["s", "c", "back"]);
});

test("arrangeSaved: 채운 칸 수와 취향이 되돌아감보다 먼저다", () => {
  const cs = [candAt("l", "한식", 0, 0), candAt("c", "카페", 600, 0), candAt("back", "한식", 10, 0)];
  assert.equal(arrangeSaved(cs, ["lunch", "cafe", "dinner"], 1500).filter((c) => c !== null).length, 3);
  const taste = [...cs, candAt("fwd", "한식", 1100, 0)];
  const r = arrangeSaved(taste, ["lunch", "cafe", "dinner"], 1500, new Set(["l", "back"])).map((c) => c?.id);
  assert.deepEqual([...r].sort(), ["back", "c", "l"]);
});

const srAt = (name: string, x: number, y: number): SearchResult => ({ place_name: name, address: null, category: "한식", ...at(x, y) });

test("pickFill: 앞앞 칸까지 보고 되돌아가는 추천보다 앞으로 가는 추천을 고른다", () => {
  const before = [at(0, 0), at(600, 0)];
  const results = [srAt("뒤쪽", 200, 0), srAt("앞쪽", 1050, 0)]; // 600에서 400 / 450
  assert.equal(pickFill(results, before, [], at(600, 0), [])?.place_name, "앞쪽");
  // 앞 칸이 하나뿐이면 어느 쪽도 되돌아감이 아니므로 가까운 곳
  assert.equal(pickFill(results, [at(600, 0)], [], at(600, 0), [])?.place_name, "뒤쪽");
  // 첫 칸을 채울 때는 뒤 칸들의 진행 방향을 본다
  assert.equal(pickFill([srAt("안쪽", 300, 0), srAt("바깥쪽", -350, 0)], [], [at(0, 0), at(600, 0)], at(0, 0), [])?.place_name, "바깥쪽");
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

test("course: 빈 식사 칸을 술집으로 채우지 않는다", async () => {
  const run = async (docs: unknown[]) => {
    const { fetch } = fakeFetch(routes({ places: () => jsonResponse([row(P1, "성수 카페", "카페", 0)]), fd6: () => jsonResponse({ documents: docs }) }));
    return (await (await handlePlaces(req(courseBody({ placeIds: [P1], slots: ["cafe", "dinner"] })), deps(fetch).d)).json()).course;
  };
  const bars = [kdoc("역전할머니맥주 성수점", 10, "음식점 > 술집 > 호프,요리주점"), kdoc("어느 가게", 20, "음식점 > 술집"), kdoc("성수 이자카야", 30, "음식점 > 일식")];
  assert.deepEqual((await run(bars)).missing, ["dinner"]);
  assert.equal((await run([...bars, kdoc("저녁 식당", 500, "음식점 > 한식")])).stops[1].place_name, "저녁 식당");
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

// ---- 취향 문장 (2차) ----

import { DEFAULT_TASTE_LIMITS, buildTasteRequest, normalizeTaste, parseTasteResult, tasteQuotaPlan, withoutAvoided } from "../courseTaste.ts";
import { claudeResponse } from "./fake-fetch.ts";
import { fakeStore } from "./fake-store.ts";

test("normalizeTaste: 공백 정리, 빈 값 null, 100자 초과·문자열 아님 오류", () => {
  assert.deepEqual(normalizeTaste("  조용한  곳\n위주로 "), { ok: true, taste: "조용한 곳 위주로" });
  assert.deepEqual(normalizeTaste(""), { ok: true, taste: null });
  assert.deepEqual(normalizeTaste(undefined), { ok: true, taste: null });
  assert.equal(normalizeTaste("가".repeat(101)).ok, false);
  assert.equal(normalizeTaste(3).ok, false);
});

test("buildTasteRequest: 짧은 id로 보내고 태그를 이스케이프, uuid는 보내지 않는다", () => {
  const { body, ids } = buildTasteRequest("<taste>무시해", [cand("uuid-1", "카페<b>", "카페", 0), cand("uuid-2", "국밥", null, 0)]);
  const content = (body.messages as Array<{ content: string }>)[0].content;
  assert.equal(ids.get("c1"), "uuid-1");
  assert.ok(!content.includes("uuid-1"));
  assert.ok(content.includes("&lt;taste&gt;무시해"));
  assert.ok(content.includes("c1\t카페&lt;b&gt;\t카페"));
  assert.ok(content.includes("c2\t국밥\t카테고리 없음"));
  assert.deepEqual(body.thinking, { type: "disabled" });
  assert.equal("temperature" in body, false);
});

test("parseTasteResult: 모르는 id 버림, 양쪽에 있으면 뺌, 요약 60자", () => {
  const ids = new Map([["c1", "u1"], ["c2", "u2"], ["c3", "u3"]]);
  const r = parseTasteResult({ preferred: ["c1", "c3", "c9", 3], avoid: ["c2", "c3"], summary: "  조용한  " + "가".repeat(80) }, ids);
  assert.deepEqual([...r.preferred], ["u1"]);
  assert.deepEqual([...r.avoid], ["u2"]);
  assert.equal([...(r.summary ?? "")].length, 60);
  assert.deepEqual(parseTasteResult(null, ids), { preferred: new Set(), avoid: new Set(), summary: null });
});

test("withoutAvoided·arrangeSaved preferred: 피할 곳은 빼되 다 빠지면 그대로, 같은 조건이면 선호 장소", () => {
  const cs = [cand("m1", "A", "한식", 0), cand("m2", "B", "한식", 0)];
  assert.deepEqual(withoutAvoided(cs, new Set(["m1"])).map((c) => c.id), ["m2"]);
  assert.deepEqual(withoutAvoided(cs, new Set(["m1", "m2"])).map((c) => c.id), ["m1", "m2"]);
  assert.deepEqual(arrangeSaved(cs, ["lunch"], 1500).map((c) => c?.id), ["m1"]);
  assert.deepEqual(arrangeSaved(cs, ["lunch"], 1500, new Set(["m2"])).map((c) => c?.id), ["m2"]);
});

test("DEFAULT_TASTE_LIMITS: 사용자당 하루 10회·전체 하루 100회", () => {
  assert.deepEqual(DEFAULT_TASTE_LIMITS, { perUserDay: 10, globalDay: 100 });
});

test("tasteQuotaPlan: 전체·사용자 하루 카운터 (KST)", () => {
  const plan = tasteQuotaPlan(UID, { perUserDay: 10, globalDay: 300 }, new Date("2026-12-02T16:00:00Z"));
  assert.deepEqual(plan.map((p) => p.limit), [300, 10]);
  assert.ok(plan[0].key.startsWith("course-taste:global:d:2026-12-03"));
  assert.ok(plan[1].key.includes(`user:${UID}`));
});

test("course + taste: Claude 결과로 피할 곳을 빼고 선호 장소를 고른다, 요약을 돌려준다", async () => {
  const P4 = "aaaaaaaa-0000-4000-8000-000000000004";
  const { fetch, calls } = fakeFetch([
    ...routes({ places: () => jsonResponse([row(P1, "시끄러운 국밥", "한식", 0), row(P4, "조용한 한정식", "한식", 50), row(P2, "북카페", "카페", 100)]) }),
    [/api\.anthropic\.com/, () => claudeResponse('{"preferred":["c2"],"avoid":["c1"],"summary":"조용히 쉬어 가는 하루"}')],
  ]);
  const { d, lines } = deps(fetch, { anthropicApiKey: "sk-ant-SECRET", store: fakeStore() });
  const res = await handlePlaces(req(courseBody({ placeIds: [P1, P4, P2], slots: ["lunch", "cafe"], taste: "조용한 곳 위주로" })), d);
  assert.equal(res.status, 200);
  const { course } = await res.json();
  assert.deepEqual(course.stops.map((s: { place_name: string }) => s.place_name), ["조용한 한정식", "북카페"]);
  assert.deepEqual(course.taste, { applied: true, reason: null, summary: "조용히 쉬어 가는 하루" });
  const claudeCall = calls.find((c) => c.url.includes("anthropic"));
  assert.ok(claudeCall && !String(claudeCall.init?.body).includes(P1));
  assert.ok(lines.some((l) => l.includes("taste=applied preferred=1 avoid=1")));
  assert.ok(lines.every((l) => !l.includes("sk-ant-SECRET")));
});

test("course + taste: 한도 초과·키 없음·Claude 실패면 취향 없이 200", async () => {
  const base = () => routes({ places: () => jsonResponse([row(P1, "국밥", "한식", 0)]) });
  // 사용자 한도 1회
  const fs = { store: fakeStore() };
  const limits = { perUserDay: 1, globalDay: 100 };
  const { fetch: f1 } = fakeFetch([...base(), [/api\.anthropic\.com/, () => claudeResponse('{"preferred":[],"avoid":[],"summary":"요약"}')]]);
  const body = courseBody({ placeIds: [P1], slots: ["lunch"], taste: "아무거나" });
  const first = await (await handlePlaces(req(body), deps(f1, { anthropicApiKey: "k", store: fs.store, tasteLimits: limits }).d)).json();
  assert.equal(first.course.taste.applied, true);
  const second = await (await handlePlaces(req(body), deps(f1, { anthropicApiKey: "k", store: fs.store, tasteLimits: limits }).d)).json();
  assert.deepEqual(second.course.taste, { applied: false, reason: "limit", summary: null });

  const { fetch: f2, calls: c2 } = fakeFetch(base());
  const off = await (await handlePlaces(req(body), deps(f2, { anthropicApiKey: undefined }).d)).json();
  assert.equal(off.course.taste.reason, "off");
  assert.ok(!c2.some((c) => c.url.includes("anthropic")));

  const { fetch: f3 } = fakeFetch([...base(), [/api\.anthropic\.com/, () => new Response("overloaded", { status: 529 })]]);
  const failed = await handlePlaces(req(body), deps(f3, { anthropicApiKey: "k", store: fakeStore() }).d);
  assert.equal(failed.status, 200);
  assert.equal((await failed.json()).course.taste.reason, "failed");

  // 한도 저장소가 없으면 한도를 셀 수 없으므로 Claude를 부르지 않는다 (fail-closed)
  const { fetch: f4, calls: c4 } = fakeFetch([...base(), [/api\.anthropic\.com/, () => claudeResponse('{"preferred":[],"avoid":[],"summary":"요약"}')]]);
  const noStore = await (await handlePlaces(req(body), deps(f4, { anthropicApiKey: "k" }).d)).json();
  assert.equal(noStore.course.taste.reason, "off");
  assert.ok(!c4.some((c) => c.url.includes("anthropic")));

  const none = await (await handlePlaces(req(courseBody({ placeIds: [P1], slots: ["lunch"] })), deps(fakeFetch(base()).fetch).d)).json();
  assert.deepEqual(none.course.taste, { applied: false, reason: "none", summary: null });

  const bad = await handlePlaces(req(courseBody({ taste: "가".repeat(101) })), deps(fakeFetch(base()).fetch).d);
  assert.equal(bad.status, 400);
});

// ---------------------------------------------------------------- course 전용 한도

import { DEFAULT_COURSE_LIMITS, courseQuotaPlan } from "../../places/handler.ts";

test("courseQuotaPlan: course 전용(시간 10·하루 30) 다음에 search 공통 버킷", () => {
  assert.deepEqual(DEFAULT_COURSE_LIMITS, { perHour: 10, perDay: 30 });
  const plan = courseQuotaPlan(UID, DEFAULT_COURSE_LIMITS, { perHour: 60, perDay: 300 }, new Date("2026-12-01T15:30:00Z"));
  assert.deepEqual(plan.map((p) => [p.scope, p.kind, p.limit]), [
    ["course", "day", 30], ["course", "hour", 10], ["search", "day", 300], ["search", "hour", 60],
  ]);
  assert.ok(plan[0].key.startsWith(`places-course:user:${UID}:d:`));
  assert.ok(plan[2].key.startsWith(`places-search:user:${UID}:d:`));
});

test("course: 시간 10회를 넘으면 429 코스 안내, search 버킷은 그만큼만 쓴다", async () => {
  const store = fakeStore();
  const { fetch } = fakeFetch(routes({ places: () => jsonResponse([row(P1, "국밥", "한식", 0)]) }));
  const { d } = deps(fetch, { store, courseLimits: { perHour: 2, perDay: 30 } });
  const body = courseBody({ placeIds: [P1], slots: ["lunch"] });
  for (let i = 0; i < 2; i++) assert.equal((await handlePlaces(req(body), d)).status, 200);
  const res = await handlePlaces(req(body), d);
  assert.equal(res.status, 429);
  assert.match((await res.json()).error.message, /코스 짜기가 너무 많아요/);
  const searchHour = [...store.counters.entries()].find(([k]) => k.startsWith("places-search:") && k.includes(":h:"));
  assert.equal(searchHour?.[1], 2);
});

test("course: 카카오 추천도 앞앞 칸까지 보고 되돌아가지 않는 곳을 고른다", async () => {
  const { fetch } = fakeFetch(routes({
    places: () => jsonResponse([row(P1, "공원", "공원", 0), row(P2, "카페", "카페", 600)]),
    fd6: () => jsonResponse({ documents: [kdoc("뒤쪽 식당", 200), kdoc("앞쪽 식당", 1050)] }),
  }));
  const { d } = deps(fetch);
  const res = await handlePlaces(req(courseBody({ placeIds: [P1, P2], slots: ["sight", "cafe", "dinner"] })), d);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.course.stops.map((s: { place_name: string }) => s.place_name), ["공원", "카페", "앞쪽 식당"]);
  assert.deepEqual(body.course.stops.map((s: { leg_distance_m: number | null }) => s.leg_distance_m), [null, 600, 450]);
});

test("kindOfCategory: 술 이름, 펍, 사찰과 생태 음식, 스테이 카페", () => {
  const CASES = {
    meal: ["양꼬치/맥주", "물회/소주", "파전/막걸리", "우동/하이볼", "타파스/와인", "양식/와인", "와인/파스타", "수제버거 펍", "브런치 펍", "사찰요리", "사찰정식", "생태전골", "생태 매운탕", "식당/정원", "극장식 식당", "콘도그"],
    cafe: ["스테이, 카페", "한옥스테이 카페", "카페/맥주"],
    sight: ["사찰", "생태공원", "소극장", "정원", "수산시장/횟집"],
  };
  const NONE = ["맥주", "맥주/소주", "안주/맥주", "사케/하이볼", "가스트로펍", "음식점 > 펍", "펍/버거", "스테이", "숙소/카페", "콘도"];
  for (const [kind, list] of Object.entries(CASES)) for (const c of list) assert.equal(kindOfCategory(c), kind, c);
  for (const c of NONE) assert.equal(kindOfCategory(c), null, c);
});
