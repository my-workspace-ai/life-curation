// 차로 다니는 코스 (계약 "차로 다니는 코스 — transport: car", 설계 docs/product/course-and-review.md 4-5)
// walk·transit 결과는 course.test.ts가 그대로 지킨다. 여기서는 car일 때만 바뀌는 규칙을 본다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handlePlaces } from "../../places/handler.ts";
import type { PlacesDeps } from "../../places/handler.ts";
import { CAR_FIRST_RADIUS_M, COURSE_FILL_CALLS_MAX, TRANSPORT_RULES, WALK_GROUP_M, arrangeSaved, driveLegCount } from "../course.ts";
import type { CourseCandidate } from "../course.ts";
import { planAround } from "../courseAround.ts";
import type { AroundInput } from "../courseAround.ts";
import type { FetchLike } from "../types.ts";
import { fakeFetch, jsonResponse } from "./fake-fetch.ts";
import type { Route } from "./fake-fetch.ts";

const C_LAT = 37.5445;
const C_LNG = 127.0557;
const R = 6_371_008.8;
const north = (m: number) => C_LAT + (m / R) * (180 / Math.PI);
const east = (m: number) => C_LNG + (m / (R * Math.cos((C_LAT * Math.PI) / 180))) * (180 / Math.PI);

const cand = (id: string, name: string, category: string | null, m: number, e = 0): CourseCandidate => ({
  id, place_name: name, address: "서울 성동구 성수동 1", category, lat: north(m), lng: east(e),
});

test("WALK_GROUP_M: 앱 WALKABLE_M과 같은 1km", () => {
  assert.equal(WALK_GROUP_M, 1_000);
  assert.equal(CAR_FIRST_RADIUS_M, 1_000);
  assert.equal(COURSE_FILL_CALLS_MAX, 5);
});

test("driveLegCount: 1km 넘는 구간만 센다", () => {
  const path = [cand("a", "a", "한식", 0), cand("b", "b", "카페", 999), cand("c", "c", "공원", 2500)];
  assert.equal(driveLegCount(path, WALK_GROUP_M), 1);
  assert.equal(driveLegCount([], WALK_GROUP_M), 0);
});

test("arrangeSaved car: 거리가 조금 길어도 차로 이동하는 구간이 적은 조합", () => {
  // 점심 m1(0) → 카페 → 저녁 m2(1750m). cB는 300m(구간 300·1450, 차 1번), cA는 875m 지점에서 동쪽 200m(구간 약 898·898, 차 0번)
  const cs = [
    cand("m1", "점심", "한식", 0),
    cand("m2", "저녁", "일식", 1750),
    cand("c1", "카페B", "카페", 300),
    cand("c2", "카페A", "카페", 875, 200),
  ];
  const slots = ["lunch", "cafe", "dinner"] as const;
  const walk = arrangeSaved(cs, [...slots], TRANSPORT_RULES.walk.legMaxM);
  assert.deepEqual(walk.map((c) => c?.id ?? null), ["m1", "c1", "m2"]);
  const car = arrangeSaved(cs, [...slots], TRANSPORT_RULES.car.legMaxM, new Set(), null, { walkGroupM: WALK_GROUP_M });
  assert.deepEqual(car.map((c) => c?.id ?? null), ["m1", "c2", "m2"]);
});

test("planAround car (약속 장소·투표 초안): walkGroupM을 주면 저장 장소 배치에 차 구간 최소화가 들어가고, 없으면 지금 그대로다", () => {
  // 위 arrangeSaved 예와 같은 배치를 약속 장소(점심 m1)를 고정해 본다
  const saved = [cand("m2", "저녁", "일식", 1750), cand("c1", "카페B", "카페", 300), cand("c2", "카페A", "카페", 875, 200)];
  const input: AroundInput = {
    anchor: { place_id: null, place_name: "점심", address: "서울 성동구 성수동 1", category: "한식", lat: north(0), lng: east(0) },
    anchorPlaceId: null, slots: ["lunch", "cafe", "dinner"], saved, preferred: new Set(), pools: { meal: [], cafe: [], sight: [] },
    legMaxM: TRANSPORT_RULES.car.legMaxM, radiusM: TRANSPORT_RULES.car.fillRadiusM,
  };
  const ids = (p: ReturnType<typeof planAround>) => p.stops.map((s) => s?.place_id ?? s?.place_name ?? null);
  assert.deepEqual(ids(planAround(input)), ["점심", "c1", "m2"]);
  assert.deepEqual(ids(planAround({ ...input, walkGroupM: WALK_GROUP_M })), ["점심", "c2", "m2"]);
});

test("arrangeSaved car: 상한 초과와 채운 칸 수가 차 구간 수보다 먼저다", () => {
  // 카페가 3km 떨어져 있어도 빈 칸보다 채운 쪽을 고른다
  const cs = [cand("m1", "점심", "한식", 0), cand("c1", "먼 카페", "카페", 3000)];
  const car = arrangeSaved(cs, ["lunch", "cafe"], TRANSPORT_RULES.car.legMaxM, new Set(), null, { walkGroupM: WALK_GROUP_M });
  assert.deepEqual(car.map((c) => c?.id ?? null), ["m1", "c1"]);
  // 16km면 상한(15km)을 넘으므로 하나만 남긴다
  const far = arrangeSaved([cand("m1", "점심", "한식", 0), cand("c1", "아주 먼 카페", "카페", 16_000)], ["lunch", "cafe"], TRANSPORT_RULES.car.legMaxM, new Set(), null, { walkGroupM: WALK_GROUP_M });
  assert.equal(far.filter((c) => c !== null).length, 1);
});

test("arrangeSaved car: 칸 순서는 그대로다", () => {
  const cs = [cand("m1", "점심", "한식", 0), cand("s1", "공원", "공원", 5000), cand("c1", "카페", "카페", 100)];
  const car = arrangeSaved(cs, ["lunch", "sight", "cafe"], TRANSPORT_RULES.car.legMaxM, new Set(), null, { walkGroupM: WALK_GROUP_M });
  assert.deepEqual(car.map((c) => c?.id ?? null), ["m1", "s1", "c1"]);
});

// ---- 핸들러 ----

const UID = "11111111-2222-4333-8444-555555555555";
const P1 = "aaaaaaaa-0000-4000-8000-000000000001";
const P2 = "aaaaaaaa-0000-4000-8000-000000000002";
const POST = "bbbbbbbb-0000-4000-8000-000000000001";
const SUPABASE_URL = "https://proj.supabase.co";
const ANON = "sb_publishable_ANON";
const KAKAO_KEY = "kakao-SECRET-key";

function b64url(s: string): string {
  return Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const TOKEN = `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ sub: UID, role: "authenticated" }))}.c2ln`;
const authOk: Route = [/\/auth\/v1\/user$/, () => jsonResponse({ id: UID })];

const row = (id: string, name: string, category: string | null, m: number) => ({
  id, post_id: POST, place_name: name, address: "서울 성동구 성수동 1", category, lat: north(m), lng: C_LNG,
});
const kdoc = (name: string, m: number, category = "음식점 > 한식") => ({
  place_name: name, category_name: category, road_address_name: "서울 성동구 성수이로 1", address_name: "서울 성동구 성수동 1",
  x: String(C_LNG), y: String(north(m)), distance: String(m),
});

type ByRadius = (radius: string) => Response;
const empty = () => jsonResponse({ documents: [] });

function routes(places: unknown[], kakao: Partial<Record<"FD6" | "CE7" | "AT4" | "CT1", ByRadius>>): Route[] {
  return [
    authOk,
    [/\/rest\/v1\/places\?/, () => jsonResponse(places)],
    [/category\.json/, (url) => {
      const p = new URL(url).searchParams;
      const f = kakao[p.get("category_group_code") as "FD6"];
      return f ? f(p.get("radius") ?? "") : empty();
    }],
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

const kakaoCalls = (calls: Array<{ url: string }>) =>
  calls.filter((c) => c.url.includes("category.json")).map((c) => {
    const p = new URL(c.url).searchParams;
    return `${p.get("category_group_code")}@${p.get("radius")}`;
  });

test("course car: 빈 칸은 1km 안을 먼저 찾고, 찾으면 넓히지 않는다", async () => {
  const { fetch, calls } = fakeFetch(routes([row(P1, "성수 국밥", "한식", 0)], {
    CE7: (r) => jsonResponse({ documents: r === "1000" ? [kdoc("가까운 카페", 400, "음식점 > 카페")] : [kdoc("먼 카페", 3000, "음식점 > 카페")] }),
  }));
  const res = await handlePlaces(req({ action: "course", placeIds: [P1], slots: ["lunch", "cafe"], transport: "car" }), deps(fetch).d);
  assert.equal(res.status, 200);
  const { course } = await res.json();
  assert.deepEqual(course.stops.map((s: { place_name: string }) => s.place_name), ["성수 국밥", "가까운 카페"]);
  assert.deepEqual(kakaoCalls(calls), ["CE7@1000"]);
});

test("course car: 1km 안에 없으면 5km로 넓혀 찾는다", async () => {
  const { fetch, calls } = fakeFetch(routes([row(P1, "성수 국밥", "한식", 0)], {
    CE7: (r) => jsonResponse({ documents: r === "1000" ? [] : [kdoc("먼 카페", 3000, "음식점 > 카페")] }),
  }));
  const { d, lines } = deps(fetch);
  const res = await handlePlaces(req({ action: "course", placeIds: [P1], slots: ["lunch", "cafe"], transport: "car" }), d);
  const { course } = await res.json();
  assert.deepEqual(course.stops.map((s: { place_name: string }) => s.place_name), ["성수 국밥", "먼 카페"]);
  assert.deepEqual(kakaoCalls(calls), ["CE7@1000", "CE7@5000"]);
  assert.ok(lines.some((l) => l.includes("[places] course") && l.includes("kakao_calls=2")));
});

test("course car: 1km 결과가 이름이 겹치는 곳뿐이면 넓힌다", async () => {
  const { fetch, calls } = fakeFetch(routes([row(P1, "성수 국밥", "한식", 0), row(P2, "성수 카페", "카페", 200)], {
    FD6: (r) => jsonResponse({ documents: r === "1000" ? [kdoc("성수 국밥", 10)] : [kdoc("저녁 식당", 2500)] }),
  }));
  const res = await handlePlaces(req({ action: "course", placeIds: [P1, P2], slots: ["lunch", "cafe", "dinner"], transport: "car" }), deps(fetch).d);
  const { course } = await res.json();
  assert.deepEqual(course.stops.map((s: { place_name: string }) => s.place_name), ["성수 국밥", "성수 카페", "저녁 식당"]);
  assert.deepEqual(kakaoCalls(calls), ["FD6@1000", "FD6@5000"]);
});

test("course car: 카카오 호출은 코스당 5번을 넘지 않는다", async () => {
  // 종류를 모르는 저장 장소뿐이라 네 칸이 모두 비고, 어디에도 결과가 없다.
  // 기준점이 중심점인 칸은 1km 단계를 건너뛰고 바로 5km로 찾는다 (네 칸 + 볼거리 두 번째 카테고리)
  const { fetch, calls } = fakeFetch(routes([row(P1, "모르는 곳", null, 0)], {}));
  const res = await handlePlaces(req({ action: "course", placeIds: [P1], slots: ["lunch", "sight", "cafe", "dinner"], transport: "car" }), deps(fetch).d);
  assert.equal(res.status, 200);
  const { course } = await res.json();
  assert.deepEqual(course.missing, ["lunch", "sight", "cafe", "dinner"]);
  const k = kakaoCalls(calls);
  assert.ok(k.length <= COURSE_FILL_CALLS_MAX, k.join(","));
  assert.deepEqual(k.slice(0, 4).sort(), ["AT4@5000", "CE7@5000", "FD6@5000", "FD6@5000"]);
  assert.equal(k[4], "CT1@5000");
});

test("course car: 실패한 카테고리는 넓혀서 다시 부르지 않는다", async () => {
  const { fetch, calls } = fakeFetch(routes([row(P1, "성수 국밥", "한식", 0)], {
    CE7: () => new Response("boom", { status: 500 }),
  }));
  const { d, lines } = deps(fetch);
  const res = await handlePlaces(req({ action: "course", placeIds: [P1], slots: ["lunch", "cafe"], transport: "car" }), d);
  const { course } = await res.json();
  assert.deepEqual(course.missing, ["cafe"]);
  assert.deepEqual(kakaoCalls(calls), ["CE7@1000"]);
  assert.ok(lines.some((l) => l.includes("kakao=partial")));
  assert.ok(lines.every((l) => !l.includes(KAKAO_KEY)));
});

test("course walk·transit: 반경과 호출은 지금 그대로다", async () => {
  for (const [transport, radius] of [["walk", "800"], ["transit", "2000"]] as const) {
    const { fetch, calls } = fakeFetch(routes([row(P1, "성수 국밥", "한식", 0)], {}));
    await handlePlaces(req({ action: "course", placeIds: [P1], slots: ["lunch", "cafe"], transport }), deps(fetch).d);
    assert.deepEqual(kakaoCalls(calls), [`CE7@${radius}`]);
  }
});
