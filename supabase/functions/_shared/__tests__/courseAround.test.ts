// 약속 장소 주변 코스: 순수 로직(_shared/courseAround.ts) + places 함수 course action 의 anchor. 카카오 응답은 모두 고정 데이터
import { test } from "node:test";
import assert from "node:assert/strict";
import { handlePlaces } from "../../places/handler.ts";
import type { PlacesDeps } from "../../places/handler.ts";
import { anchorKind, anchorSlots, brandKey, parseAnchor, toAroundPlace } from "../courseAround.ts";
import { fakeFetch, jsonResponse } from "./fake-fetch.ts";
import type { Route } from "./fake-fetch.ts";

const UID = "11111111-2222-4333-8444-555555555555";
const P1 = "aaaaaaaa-0000-4000-8000-000000000001";
const P2 = "aaaaaaaa-0000-4000-8000-000000000002";
const P3 = "aaaaaaaa-0000-4000-8000-000000000003";
const OTHER = "aaaaaaaa-0000-4000-8000-0000000000ff";
const KAKAO_KEY = "kakao-SECRET-key";
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const TOKEN = `${b64('{"alg":"HS256"}')}.${b64(JSON.stringify({ sub: UID, role: "authenticated" }))}.c2ln`;

const LAT = 37.5445;
const LNG = 127.0557;
const DEG = 180 / Math.PI / 6_371_008.8;
/** 약속 장소에서 동쪽 x m, 북쪽 y m */
const at = (x: number, y: number) => ({ lat: LAT + y * DEG, lng: LNG + (x * DEG) / Math.cos((LAT * Math.PI) / 180) });
const doc = (place_name: string, category_name: string, x: number, y = 0) => {
  const p = at(x, y);
  return { place_name, category_name, road_address_name: "서울 성동구 성수이로 1", x: String(p.lng), y: String(p.lat) };
};
const saved = (id: string, place_name: string, category: string | null, x: number, y = 0) => ({
  id, post_id: "bbbbbbbb-0000-4000-8000-000000000001", place_name, address: "서울 성동구 성수동 1", category, ...at(x, y),
});
const MEAL = { place_name: "성수 국밥", address: "서울 성동구 성수이로 10", category: "국밥", lat: LAT, lng: LNG };

type Docs = unknown[] | (() => Response);
interface World {
  own?: unknown[];
  /** 코드별 결과. 함수면 응답 그대로 */
  near?: Partial<Record<"FD6" | "CE7" | "AT4" | "CT1", Docs>>;
  /** 넓힌 반경의 결과 */
  wide?: Partial<Record<"FD6" | "CE7" | "AT4" | "CT1", Docs>>;
}
const CODES = ["FD6", "CE7", "AT4", "CT1"] as const;
const BASE_RADIUS = ["800", "2000", "5000"];

async function run(world: World, body: Record<string, unknown>, over: Partial<PlacesDeps> = {}) {
  const kakao: URL[] = [];
  const routes: Route[] = [
    [/\/auth\/v1\/user$/, () => jsonResponse({ id: UID })],
    [/\/rest\/v1\/places\?/, (url: string) => {
      const ids = new URL(url).searchParams.get("id") ?? "";
      return jsonResponse((world.own ?? []).filter((r) => ids.includes((r as { id: string }).id)));
    }],
    ...CODES.map((code): Route => [new RegExp(`category_group_code=${code}`), (url: string) => {
      const u = new URL(url);
      kakao.push(u);
      const set = BASE_RADIUS.includes(u.searchParams.get("radius") as string) ? world.near : world.wide ?? world.near;
      const d = set?.[code] ?? [];
      return typeof d === "function" ? d() : jsonResponse({ documents: d });
    }]),
  ];
  const { fetch, calls } = fakeFetch(routes);
  const lines: string[] = [];
  const res = await handlePlaces(new Request("http://localhost/functions/v1/places", {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ action: "course", placeIds: [], transport: "walk", ...body }),
  }), {
    fetch, supabaseUrl: "https://proj.supabase.co", supabaseAnonKey: "sb_publishable_ANON", kakaoRestApiKey: KAKAO_KEY,
    log: (l) => lines.push(l), now: () => new Date("2026-12-03T01:10:00Z"), ...over,
  });
  const json = await res.json();
  return { status: res.status, json, course: json.course, kakao, calls, lines };
}
const names = (c: { stops: Array<{ place_name: string }> }) => c.stops.map((s) => s.place_name);
const slotsOf = (c: { stops: Array<{ slot: string }> }) => c.stops.map((s) => s.slot);

/** 서울 동네: 가게가 많다 */
const SEOUL: World = {
  near: {
    FD6: [
      doc("성수 국밥", "음식점 > 한식 > 국밥", 0),
      doc("맥도날드 성수점", "음식점 > 패스트푸드 > 맥도날드", 60),
      doc("성수 호프", "음식점 > 술집 > 호프,요리주점", 70),
      doc("밀도 베이커리", "음식점 > 간식 > 제과,베이커리", 80),
      doc("파스타 공방", "음식점 > 양식 > 이탈리안", 300, 100),
      doc("성수 초밥", "음식점 > 일식 > 초밥,롤", 320, 60),
      doc("텐동집", "음식점 > 일식 > 돈까스,우동", 260, 200),
      doc("할머니 국수", "음식점 > 한식 > 국수", 500, 0),
      doc("두부마을", "음식점 > 한식 > 두부전문점", 400, 300),
    ],
    CE7: [
      doc("스타벅스 성수점", "음식점 > 카페 > 커피전문점 > 스타벅스", 90),
      doc("열공 스터디카페", "음식점 > 카페 > 테마카페 > 스터디카페", 50),
      doc("카페 온도", "음식점 > 카페 > 커피전문점", 280, 60),
      doc("오월 커피", "음식점 > 카페 > 커피전문점", 330, 120),
      doc("달빛 다방", "음식점 > 카페 > 디저트카페", 400, 40),
    ],
    AT4: [
      doc("서울숲 공영주차장", "여행 > 관광,명소 > 주차장", 30),
      doc("서울숲 매표소", "여행 > 관광,명소", 40),
      doc("성수 어린이공원", "여행 > 공원", 45),
      doc("서울숲", "여행 > 관광,명소 > 테마파크", 250),
    ],
    CT1: [doc("성수 도서관", "교육,학문 > 학습시설 > 도서관", 50), doc("성수 미술관", "문화,예술 > 문화시설 > 미술관", 300, 50)],
  },
};

// ---------------------------------------------------------------- 순수 로직

test("parseAnchor: 없음, 정상, 글자·길이·좌표·place_id 검증", () => {
  assert.deepEqual(parseAnchor(undefined), { ok: true, value: null });
  assert.deepEqual(parseAnchor(null), { ok: true, value: null });
  assert.deepEqual(parseAnchor({ ...MEAL, place_id: P1.toUpperCase(), address: " ", category: null }), {
    ok: true, value: { place_id: P1, place_name: "성수 국밥", address: null, category: null, lat: LAT, lng: LNG },
  });
  for (const bad of [
    "x", [], {}, { ...MEAL, place_name: " " }, { ...MEAL, place_name: 1 }, { ...MEAL, place_name: "가".repeat(201) },
    { ...MEAL, place_name: "가\u0000나" }, { ...MEAL, place_name: "가\n나" }, { ...MEAL, place_name: "가‮나" },
    { ...MEAL, address: "가".repeat(301) }, { ...MEAL, address: "가\u0007" }, { ...MEAL, category: "가".repeat(51) },
    { ...MEAL, lat: 35.68, lng: 139.76 }, { ...MEAL, lat: 0, lng: 0 }, { ...MEAL, lat: "37.5" }, { ...MEAL, lng: null }, { ...MEAL, lat: Number.NaN },
    { ...MEAL, place_id: "no-uuid" }, { ...MEAL, place_id: 3 },
  ]) assert.equal(parseAnchor(bad).ok, false, JSON.stringify(bad));
  for (const [lat, lng] of [[33.12, 126.27], [37.24, 131.87], [37.95, 124.65]]) assert.equal(parseAnchor({ ...MEAL, lat, lng }).ok, true);
});

test("anchorKind·anchorSlots: 종류에 맞는 칸, 모르면 점심, 술집은 저녁, 요청 칸에 없으면 추가", () => {
  assert.equal(anchorKind("국밥"), "meal");
  assert.equal(anchorKind("커피전문점"), "cafe");
  assert.equal(anchorKind("스타벅스"), "cafe");
  assert.equal(anchorKind("궁"), "sight");
  for (const c of ["도서관", "국립도서관", "문화,예술 > 도서관"]) assert.equal(anchorKind(c), "sight");
  assert.equal(anchorKind("호프,요리주점"), "bar");
  for (const c of ["이자카야", "펍", "와인", "포장마차"]) assert.equal(anchorKind(c), "bar", c);
  assert.equal(anchorKind("캠핑장"), "sight");
  assert.equal(anchorKind("호텔"), null);
  assert.equal(anchorKind("호텔 바"), null);
  assert.equal(anchorKind("미용실"), null);
  assert.equal(anchorKind(null), null);
  const all = ["lunch", "sight", "cafe", "dinner"] as const;
  assert.deepEqual(anchorSlots("meal", all), ["lunch", "dinner"]);
  assert.deepEqual(anchorSlots("meal", ["sight", "dinner"]), ["dinner"]);
  assert.deepEqual(anchorSlots("meal", ["cafe"]), ["lunch"]);
  assert.deepEqual(anchorSlots("cafe", ["lunch"]), ["cafe"]);
  assert.deepEqual(anchorSlots(null, all), ["lunch"]);
  assert.deepEqual(anchorSlots("bar", all), ["dinner"]);
});

test("toAroundPlace: 부속 시설·술집·숙소·업종이 다른 곳은 빼고 프랜차이즈·동네 시설을 구분한다", () => {
  const drop: Array<[string, string, "meal" | "cafe" | "sight"]> = [
    ["서울숲 주차장", "여행 > 관광,명소", "sight"], ["경복궁 매표소", "여행 > 관광,명소", "sight"], ["공원 화장실", "여행 > 공원", "sight"],
    ["서울숲 관광안내소", "여행 > 관광안내소", "sight"], ["서울숲 2번출구", "여행 > 공원", "sight"], ["바다 펜션", "여행 > 관광,명소", "sight"],
    ["바다 리조트", "여행 > 숙박 > 리조트", "sight"], ["한잔", "음식점 > 술집 > 실내포장마차", "meal"], ["동네 이자카야", "음식점 > 일식", "meal"],
    ["빵집", "음식점 > 간식 > 제과,베이커리", "meal"], ["회사 구내식당", "음식점 > 한식", "meal"], ["키즈랜드", "음식점 > 카페 > 테마카페 > 키즈카페", "cafe"],
    ["무인카페 24", "음식점 > 카페", "cafe"],
  ];
  for (const [n, c, k] of drop) assert.equal(toAroundPlace(doc(n, c, 0), k, 0), null, n);
  for (const n of ["광화문", "동대문", "남대문시장", "와인터널"]) assert.ok(toAroundPlace(doc(n, "여행 > 관광,명소", 0), "sight", 0), n);
  assert.equal(toAroundPlace(doc("스타벅스 성수점", "음식점 > 카페 > 커피전문점 > 스타벅스", 0), "cafe", 0)?.chain, true);
  assert.equal(toAroundPlace(doc("카페 온도 본점", "음식점 > 카페 > 커피전문점", 0), "cafe", 0)?.chain, false);
  assert.equal(toAroundPlace(doc("떡볶이집", "음식점 > 분식 > 떡볶이", 0), "meal", 0)?.minor, false);
  assert.equal(toAroundPlace(doc("달님 어린이공원", "여행 > 공원", 0), "sight", 0)?.minor, true);
  assert.equal(brandKey("스타벅스 성수점"), brandKey("스타벅스 서울숲점"));
});

// ---------------------------------------------------------------- 시나리오

test("서울 식당(추천에서 고른 곳): 저장 장소가 없어도 네 칸을 채우고 부속 시설·술집·프랜차이즈를 고르지 않는다", async () => {
  const r = await run(SEOUL, { anchor: MEAL, slots: undefined });
  assert.equal(r.status, 200);
  const c = r.course;
  assert.deepEqual(slotsOf(c), ["lunch", "sight", "cafe", "dinner"]);
  assert.deepEqual(c.missing, []);
  assert.ok(["lunch", "dinner"].includes(c.anchor_slot));
  const anchor = c.stops.find((s: { slot: string }) => s.slot === c.anchor_slot);
  assert.equal(anchor.place_name, "성수 국밥");
  assert.equal(anchor.source, "suggested");
  assert.equal(anchor.place_id, null);
  assert.match(anchor.naver_map_url, /^https:\/\/map\.naver\.com\//);
  assert.match(anchor.kakao_map_url, /^https:\/\/map\.kakao\.com\//);
  assert.equal(names(c).filter((n) => n === "성수 국밥").length, 1);
  assert.ok(["서울숲", "성수 미술관"].includes(names(c)[1]));
  for (const n of ["맥도날드 성수점", "성수 호프", "밀도 베이커리", "스타벅스 성수점", "열공 스터디카페"]) assert.ok(!names(c).includes(n), n);
  // 카카오는 종류마다 한 번씩 정확도순 800m, 넓히지 않는다
  assert.equal(r.kakao.length, 4);
  assert.ok(r.kakao.every((u) => u.searchParams.get("sort") === "accuracy" && u.searchParams.get("radius") === "800"));
  // 다른 후보: 정한 곳 칸은 없고 칸마다 4곳 이하, 코스에 있는 곳과 거른 곳은 없다
  assert.deepEqual(Object.keys(c.alternatives).sort(), ["cafe", "dinner", "lunch", "sight"].filter((s) => s !== c.anchor_slot));
  for (const list of Object.values(c.alternatives) as Array<Array<Record<string, unknown>>>) {
    assert.ok(list.length <= 4);
    for (const s of list) {
      assert.ok(!names(c).includes(s.place_name as string));
      assert.match(String(s.kakao_map_url), /^https:\/\/map\.kakao\.com\//);
    }
  }
  const everyName = (Object.values(c.alternatives).flat() as Array<{ place_name: string }>).map((s) => s.place_name);
  for (const n of ["서울숲 공영주차장", "서울숲 매표소", "성수 호프", "열공 스터디카페", "성수 국밥"]) assert.ok(!everyName.includes(n), n);
  // 약속 장소의 이름·주소·좌표와 키는 로그에 없다
  assert.ok(r.lines.every((l) => !l.includes("성수 국밥") && !l.includes("성수이로") && !l.includes("37.54") && !l.includes(KAKAO_KEY)));
  assert.ok(!r.calls.some((x) => x.url.includes("/rest/v1/places")));
});

test("서울 카페: 카페 칸에 놓고 카페를 더 넣지 않는다 (CE7을 부르지 않는다)", async () => {
  const r = await run(SEOUL, { anchor: { ...MEAL, place_name: "스타벅스 성수점", category: "스타벅스" } });
  assert.equal(r.course.anchor_slot, "cafe");
  assert.deepEqual(slotsOf(r.course), ["lunch", "sight", "cafe", "dinner"]);
  assert.equal(r.course.alternatives.cafe, undefined);
  assert.ok(!r.kakao.some((u) => u.search.includes("CE7")));
  assert.notEqual(names(r.course)[0], names(r.course)[3]);
});

test("서울 관광지: 볼거리 칸에 놓고 식사와 카페를 채운다", async () => {
  const r = await run(SEOUL, { anchor: { ...MEAL, place_name: "덕수궁", category: "궁" } });
  assert.equal(r.course.anchor_slot, "sight");
  assert.equal(names(r.course)[1], "덕수궁");
  assert.equal(r.course.stops.length, 4);
  assert.deepEqual(r.kakao.map((u) => u.searchParams.get("category_group_code")).sort(), ["CE7", "FD6"]);
});

test("종류를 모르면 점심 칸", async () => {
  const r = await run(SEOUL, { anchor: { place_name: "성수 어딘가", lat: LAT, lng: LNG } });
  assert.equal(r.course.anchor_slot, "lunch");
  assert.equal(r.course.stops.length, 4);
});

test("요청한 칸만: 점심·카페만 요청하면 두 칸, 정한 곳의 칸이 없으면 추가한다", async () => {
  assert.deepEqual(slotsOf((await run(SEOUL, { anchor: MEAL, slots: ["lunch", "cafe"] })).course), ["lunch", "cafe"]);
  const r = await run(SEOUL, { anchor: { ...MEAL, category: "카페" }, slots: ["lunch"] });
  assert.deepEqual(slotsOf(r.course), ["lunch", "cafe"]);
  assert.equal(r.course.anchor_slot, "cafe");
  // 점심과 저녁만 요청하면 식사 두 곳
  assert.deepEqual(slotsOf((await run(SEOUL, { anchor: MEAL, slots: ["lunch", "dinner"] })).course), ["lunch", "dinner"]);
});

test("저장 장소가 먼저: 근처 저장 장소로 채운 종류는 카카오를 부르지 않고 먼 곳은 뺀다", async () => {
  const own = [saved(P1, "내 카페", "카페", 500), saved(P2, "내 전시", "전시", 300, 100), saved(P3, "먼 식당", "한식", 9000)];
  const r = await run({ ...SEOUL, own }, { anchor: MEAL, placeIds: [P1, P2, P3] });
  const by = Object.fromEntries(r.course.stops.map((s: { slot: string }) => [s.slot, s]));
  assert.equal(by.cafe.place_id, P1);
  assert.equal(by.cafe.source, "saved");
  assert.equal(by.sight.place_id, P2);
  assert.ok(!names(r.course).includes("먼 식당"));
  assert.deepEqual(r.kakao.map((u) => u.searchParams.get("category_group_code")), ["FD6"]);
  assert.equal(r.course.stops.length, 4);
});

test("다른 후보에 쓰지 않은 저장 장소가 먼저 나온다", async () => {
  const own = [saved(P1, "내 카페", "카페", 300), saved(P2, "내 둘째 카페", "디저트", 320)];
  const r = await run({ ...SEOUL, own }, { anchor: MEAL, placeIds: [P1, P2] });
  const chosen = r.course.stops.find((s: { slot: string }) => s.slot === "cafe").place_id;
  assert.equal(r.course.alternatives.cafe[0].source, "saved");
  assert.equal(r.course.alternatives.cafe[0].place_id, chosen === P1 ? P2 : P1);
});

test("anchor place_id: 본인 저장 장소만 saved, 남의 것·없는 것은 suggested", async () => {
  const own = [saved(P1, "성수 국밥", "한식", 0)];
  const mine = await run({ ...SEOUL, own }, { anchor: { ...MEAL, place_id: P1, category: null } });
  const a = mine.course.stops.find((s: { slot: string }) => s.slot === mine.course.anchor_slot);
  assert.deepEqual([a.source, a.place_id, a.category], ["saved", P1, "한식"]);
  const q = new URL(mine.calls.find((x) => x.url.includes("/rest/v1/places"))?.url as string).searchParams;
  assert.equal(q.get("user_id"), `eq.${UID}`);
  const other = await run({ ...SEOUL, own }, { anchor: { ...MEAL, place_id: OTHER } });
  const b = other.course.stops.find((s: { slot: string }) => s.slot === other.course.anchor_slot);
  assert.deepEqual([b.source, b.place_id], ["suggested", null]);
  // 저장 장소 목록에 정한 곳이 있어도 한 번만
  const twice = await run({ ...SEOUL, own }, { anchor: { ...MEAL, place_id: P1 }, placeIds: [P1] });
  assert.equal(names(twice.course).filter((n) => n === "성수 국밥").length, 1);
});

test("지방 소도시: 반경 안에 없으면 상한까지 한 번만 넓힌다", async () => {
  const r = await run({
    near: { FD6: [doc("읍내 식당", "음식점 > 한식", 200)] },
    wide: {
      CE7: [doc("강변 카페", "음식점 > 카페", 1200)], AT4: [doc("읍성", "여행 > 관광,명소 > 문화유적", 1100), doc("너무 먼 절", "여행 > 관광,명소 > 사찰", 1600)],
    },
  }, { anchor: MEAL });
  assert.equal(r.course.stops.length, 4);
  assert.ok(names(r.course).includes("읍성"));
  const asked = r.kakao.map((u) => `${u.searchParams.get("category_group_code")}:${u.searchParams.get("radius")}`);
  assert.deepEqual([...asked].sort(), ["AT4:1500", "AT4:800", "CE7:1500", "CE7:800", "CT1:1500", "CT1:800", "FD6:800"]);
  for (const s of r.course.stops) assert.ok(s.leg_distance_m === null || s.leg_distance_m <= 1500);
});

test("동네 놀이터만 있으면 넓혀 보고, 넓혀서 찾은 명소를 고른다. 그래도 없으면 놀이터", async () => {
  const park = doc("성수 어린이공원", "여행 > 공원", 100);
  const near = { ...SEOUL.near, AT4: [park], CT1: [] };
  const found = await run({ near, wide: { AT4: [park, doc("성터", "여행 > 관광,명소", 900)] } }, { anchor: MEAL });
  assert.ok(names(found.course).includes("성터"));
  assert.deepEqual(found.kakao.slice(4).map((u) => u.searchParams.get("category_group_code")).sort(), ["AT4", "CT1"]);
  const none = await run({ near, wide: { AT4: [park] } }, { anchor: MEAL });
  assert.ok(names(none.course).includes("성수 어린이공원"));
});

test("식당뿐인 동네: 식사를 연달아 넣지 않고 비운 칸의 다른 후보로 준다", async () => {
  const r = await run({ near: { FD6: SEOUL.near?.FD6 as unknown[] } }, { anchor: MEAL });
  assert.deepEqual(names(r.course), ["성수 국밥"]);
  assert.equal(r.course.missing.length, 3);
  const other = r.course.anchor_slot === "lunch" ? "dinner" : "lunch";
  assert.ok(r.course.alternatives[other].length > 0);
  assert.ok(r.kakao.length <= 8);
});

test("같은 브랜드는 한 번만, 술집은 저녁에 놓는다", async () => {
  const near = { ...SEOUL.near, FD6: [doc("온더보더 성수점", "음식점 > 멕시칸", 200), doc("온더보더 서울숲점", "음식점 > 멕시칸", 220), doc("두부마을", "음식점 > 한식", 600)] };
  const r = await run({ near }, { anchor: { ...MEAL, category: "커피전문점", place_name: "카페 온도" } });
  assert.equal(names(r.course).filter((n) => n.startsWith("온더보더")).length, 1);
  assert.ok(names(r.course).includes("두부마을"));
  assert.equal((await run(SEOUL, { anchor: { ...MEAL, category: "호프,요리주점" } })).course.anchor_slot, "dinner");
});

test("정확도 순번과 거리: 조금 더 걸어도 앞 순번, 훨씬 멀면 가까운 곳", async () => {
  const cafe = (first: number) => run({ near: { CE7: [
    doc("앞 순번", "음식점 > 카페", first), ...Array.from({ length: 10 }, (_, i) => doc(`중간 ${i}`, "음식점 > 카페", -700, i * 20)), doc("가까운 곳", "음식점 > 카페", 50),
  ] } }, { anchor: MEAL, slots: ["lunch", "cafe"] });
  assert.equal(names((await cafe(200)).course)[1], "앞 순번");
  assert.equal(names((await cafe(700)).course)[1], "가까운 곳");
});

test("카카오 일부 실패: 된 것으로 채우고 실패한 코드는 다시 부르지 않는다", async () => {
  const boom = () => new Response("boom", { status: 500 });
  const r = await run({ near: { ...SEOUL.near, CE7: boom, AT4: boom } }, { anchor: MEAL });
  assert.equal(r.status, 200);
  assert.deepEqual(r.course.missing, ["cafe"]);
  assert.ok(names(r.course).includes("성수 미술관"));
  assert.equal(r.kakao.filter((u) => u.search.includes("CE7")).length, 1);
  assert.ok(r.lines.some((l) => l.includes("kakao=partial")));
});

test("카카오 전부 실패·키 없음: 정한 곳만 200", async () => {
  const boom = () => new Response("boom", { status: 429 });
  for (const r of [
    await run({ near: { FD6: boom, CE7: boom, AT4: boom, CT1: boom } }, { anchor: MEAL }),
    await run(SEOUL, { anchor: MEAL }, { kakaoRestApiKey: undefined }),
  ]) {
    assert.equal(r.status, 200);
    assert.deepEqual(names(r.course), ["성수 국밥"]);
    assert.equal(r.course.missing.length, 3);
    assert.equal(r.course.total_distance_m, 0);
    assert.deepEqual(Object.values(r.course.alternatives), [[], [], []]);
  }
});

test("최대 8번: 아무것도 없으면 네 코드를 두 번씩, 이동수단마다 상한 안에서", async () => {
  for (const [transport, base, wide] of [["walk", "800", "1500"], ["transit", "2000", "5000"], ["car", "5000", "15000"]]) {
    const r = await run({ near: {}, wide: {} }, { anchor: { ...MEAL, category: null }, transport });
    assert.equal(r.kakao.length, 8);
    assert.deepEqual(r.kakao.map((u) => u.searchParams.get("radius")), [...Array(4).fill(base), ...Array(4).fill(wide)]);
  }
});

test("카카오가 늦으면 3초에 끊고 넓히지 않는다", async () => {
  const keep = setInterval(() => {}, 50);
  const slow = (base: PlacesDeps["fetch"]): PlacesDeps["fetch"] => (url, init) =>
    url.includes("=CE7") ? new Promise((_, no) => init?.signal?.addEventListener("abort", () => no(new Error("timeout")))) : base(url, init);
  const { fetch, calls } = fakeFetch([
    [/\/auth\/v1\/user$/, () => jsonResponse({ id: UID })],
    [/category_group_code=AT4/, () => jsonResponse({ documents: SEOUL.near?.AT4 })],
    [/category\.json/, () => jsonResponse({ documents: [] })],
  ]);
  const t = Date.now();
  const r = await run(SEOUL, { anchor: MEAL }, { fetch: slow(fetch) });
  clearInterval(keep);
  assert.equal(r.status, 200);
  assert.ok(Date.now() - t < 3_800);
  assert.ok(names(r.course).includes("서울숲"));
  assert.ok(!calls.some((c) => c.url.includes("radius=1500")));
});

test("응답이 이상한 카카오 항목과 공개할 수 없는 글자는 버린다", async () => {
  const r = await run({ near: { CE7: [null, 3, { place_name: "좌표 없음" }, doc("나쁜‮이름", "음식점 > 카페", 50), doc("http://x", "음식점 > 카페", 60)] } }, { anchor: MEAL, slots: ["lunch", "cafe"] });
  assert.equal(r.status, 200);
  for (const n of names(r.course)) assert.ok(!/‮|:\/\//.test(n));
});

test("취향: 저장 후보가 없으면 Claude를 부르지 않는다", async () => {
  const r = await run(SEOUL, { anchor: MEAL, taste: "조용한 곳" }, { anthropicApiKey: "sk-x" });
  assert.deepEqual(r.course.taste, { applied: false, reason: "off", summary: null });
  assert.ok(!r.calls.some((x) => x.url.includes("anthropic")));
});

test("같은 입력이면 같은 코스, 가장 나쁜 경우에도 빠르다", async () => {
  const many = (code: string, path: string) => Array.from({ length: 15 }, (_, i) => doc(`${code} ${i}`, path, (i * 137) % 700 - 350, (i * 91) % 600 - 300));
  const near = { FD6: many("식당", "음식점 > 한식"), CE7: many("카페", "음식점 > 카페"), AT4: many("명소", "여행 > 관광,명소"), CT1: many("전시", "문화,예술 > 미술관") };
  const t = Date.now();
  const a = await run({ near }, { anchor: MEAL });
  assert.ok(Date.now() - t < 1500);
  assert.deepEqual((await run({ near }, { anchor: MEAL })).course, a.course);
});

// ---------------------------------------------------------------- 구버전

test("anchor 없는 요청은 그대로: 새 필드 없음, 거리순 검색, 후보 0곳은 400", async () => {
  const own = [saved(P1, "성수 국밥", "한식", 0)];
  const body = { placeIds: [P1], slots: ["lunch", "sight", "cafe", "dinner"] };
  for (const anchor of [undefined, null]) {
    const r = await run({ ...SEOUL, own }, { ...body, anchor });
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.course), ["transport", "stops", "missing", "total_distance_m", "taste"]);
    assert.ok(r.kakao.every((u) => u.searchParams.get("sort") === "distance"));
  }
  assert.equal((await run(SEOUL, { slots: ["lunch"] })).status, 400);
  assert.equal((await run(SEOUL, { placeIds: [P1] })).status, 400);
});

test("anchor 검증 실패는 400이고 한도를 쓰지 않는다. 값은 응답과 로그에 없다", async () => {
  let used = 0;
  const store = { consumeQuota: async () => (used++, 0) } as unknown as NonNullable<PlacesDeps["store"]>;
  const r = await run(SEOUL, { anchor: { ...MEAL, place_name: "비밀\u0000장소" } }, { store });
  assert.equal(r.status, 400);
  assert.equal(r.json.error.code, "BAD_REQUEST");
  assert.equal(used, 0);
  assert.ok(![JSON.stringify(r.json), ...r.lines].some((s) => s.includes("비밀")));
  assert.equal((await run(SEOUL, { anchor: MEAL, placeIds: Array.from({ length: 31 }, () => P1) })).status, 400);
  await run(SEOUL, { anchor: MEAL }, { store });
  assert.equal(used, 1);
});
