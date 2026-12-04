// QA: 차로 다니는 코스와 주차장 (계약 docs/api-contract.md "차로 다니는 코스", "주차장 — parking action")
// 통과하는 테스트는 경계·보안 확인이고, todo 테스트는 고쳐지면 todo를 떼는 올바른 기대값이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handlePlaces } from "../../supabase/functions/places/handler.ts";
import type { PlacesDeps } from "../../supabase/functions/places/handler.ts";
import { handleParkingSync } from "../../supabase/functions/parking-sync/handler.ts";
import { feeOfRow, parkingCandidates, pickParking, twoHourWon } from "../../supabase/functions/_shared/parking.ts";
import type { ParkingLot, ParkingLotRow } from "../../supabase/functions/_shared/parking.ts";
import { fakeFetch, jsonResponse } from "../../supabase/functions/_shared/__tests__/fake-fetch.ts";
import type { Route } from "../../supabase/functions/_shared/__tests__/fake-fetch.ts";
import type { FetchLike } from "../../supabase/functions/_shared/types.ts";
import { parkingTargets } from "../../app/src/lib/parking.ts";

const C_LAT = 37.5445;
const C_LNG = 127.0557;
const R = 6_371_008.8;
const north = (m: number) => C_LAT + (m / R) * (180 / Math.PI);

const UID = "11111111-2222-4333-8444-555555555555";
const P1 = "aaaaaaaa-0000-4000-8000-000000000001";
const POST = "bbbbbbbb-0000-4000-8000-000000000001";
const SUPABASE_URL = "https://proj.supabase.co";
const ANON = "sb_publishable_ANON";
const KAKAO_KEY = "kakao-SECRET-key";

function b64url(s: string): string {
  return Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const TOKEN = `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ sub: UID, role: "authenticated" }))}.c2ln`;
const authOk: Route = [/\/auth\/v1\/user$/, () => jsonResponse({ id: UID })];

function placesDeps(fetch: FetchLike, overrides: Partial<PlacesDeps> = {}) {
  const lines: string[] = [];
  const d: PlacesDeps = {
    fetch, supabaseUrl: SUPABASE_URL, supabaseAnonKey: ANON, kakaoRestApiKey: KAKAO_KEY,
    log: (l) => lines.push(l), now: () => new Date("2026-12-04T01:10:00Z"), ...overrides,
  };
  return { d, lines };
}

const placesReq = (body: unknown) => new Request("http://localhost/functions/v1/places", {
  method: "POST",
  headers: { "content-type": "application/json", apikey: ANON, authorization: `Bearer ${TOKEN}` },
  body: JSON.stringify(body),
});

const lot = (name: string, m: number, fee: ParkingLot["fee"], kind: ParkingLot["kind"] = "public"): ParkingLot => ({
  name, address: null, lat: north(m), lng: C_LNG, distance_m: m, kind, fee, kakao_map_url: "https://map.kakao.com/link/map/x",
});
const paid = (bm: number, bw: number, em: number | null, ew: number | null, dw: number | null = null) =>
  ({ free: false, basic_minutes: bm, basic_won: bw, extra_minutes: em, extra_won: ew, day_won: dw });

// ---------------------------------------------------------------- parking: 입력·보안

test("QA parking: 문자열·null·범위 밖·5개·빈 배열 좌표는 400이고 카카오를 부르지 않는다", async () => {
  for (const points of [
    [{ lat: "37.5", lng: "127" }],
    [{ lat: null, lng: 127 }],
    [{ lat: 35.68, lng: 139.76 }], // 도쿄
    [{ lat: 37.5, lng: 127 }, { lat: 37.5, lng: 127 }, { lat: 37.5, lng: 127 }, { lat: 37.5, lng: 127 }, { lat: 37.5, lng: 127 }],
    [],
    "37.5,127",
  ]) {
    const { fetch, calls } = fakeFetch([authOk]);
    const res = await handlePlaces(placesReq({ action: "parking", points }), placesDeps(fetch).d);
    assert.equal(res.status, 400, JSON.stringify(points));
    assert.equal((await res.json()).error.code, "BAD_REQUEST");
    assert.ok(!calls.some((c) => c.url.includes("dapi.kakao.com")));
  }
});

test("QA parking: 카카오·표 오류 문구에 좌표나 URL이 있어도 로그에 좌표·키가 남지 않는다", async () => {
  const { fetch } = fakeFetch([
    authOk,
    [/category\.json/, (url) => { throw new TypeError(`error sending request for url (${url})`); }],
  ]);
  const source = { near: async () => { throw new Error("parking_lots HTTP 500 lat=37.5445 lng=127.0557"); } };
  const { d, lines } = placesDeps(fetch, { parkingSource: source });
  const res = await handlePlaces(placesReq({ action: "parking", points: [{ lat: C_LAT, lng: C_LNG }] }), d);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.spots, [{ best: null, cheaper: null }]);
  const all = lines.join("\n");
  assert.ok(!all.includes("37.54") && !all.includes("127.05"), all);
  assert.ok(!all.includes(KAKAO_KEY));
});

// ---------------------------------------------------------------- 2시간 요금·고르기 경계

test("QA twoHourWon: 기본 120분 이상은 기본 요금만, 추가 단위가 없으면 계산 불가, 하루 최대가 상한", () => {
  assert.equal(twoHourWon(paid(120, 3000, null, null)), 3000);
  assert.equal(twoHourWon(paid(180, 3000, 10, 500)), 3000);
  assert.equal(twoHourWon(paid(30, 1000, null, null)), null);
  assert.equal(twoHourWon(paid(30, 1000, 0, 500)), null);
  // 30분 1,000원 + 90분/7분 → 13단위 올림 × 500 = 7,500
  assert.equal(twoHourWon(paid(30, 1000, 7, 500)), 7500);
  assert.equal(twoHourWon(paid(30, 1000, 10, 500, 3000)), 3000);
  // 하루 최대 0은 없는 것으로 본다
  assert.equal(twoHourWon(paid(30, 1000, 10, 500, 0)), 5500);
  assert.equal(twoHourWon({ free: true, basic_minutes: null, basic_won: null, extra_minutes: null, extra_won: null, day_won: null }), 0);
});

test("QA pickParking: 300m 경계는 포함, 같은 2시간 요금은 cheaper가 아니다, 무료 best면 cheaper 없음", () => {
  const near = lot("가까운 민영", 300, paid(30, 1000, 10, 500), "private");
  const far = lot("먼 공영", 301, paid(30, 1000, 10, 500), "public");
  assert.equal(pickParking([far, near]).best?.name, "가까운 민영");

  const same = pickParking([lot("A", 100, paid(60, 2000, 30, 1000)), lot("B", 200, paid(60, 2000, 30, 1000))]);
  assert.equal(same.cheaper, null);

  const free = pickParking([lot("무료", 100, { free: true, basic_minutes: null, basic_won: null, extra_minutes: null, extra_won: null, day_won: null }), lot("유료", 150, paid(120, 500, null, null))]);
  assert.equal(free.best?.name, "무료");
  assert.equal(free.cheaper, null);

  // 500m 넘는 후보는 cheaper 도 아니다
  const r = pickParking([lot("비싼", 100, paid(30, 3000, 10, 1000)), lot("멀고 싼", 501, paid(120, 500, null, null))]);
  assert.equal(r.cheaper, null);
});

test("QA pickParking: 요금 모르는 best 이면 더 싼 곳이 있어도 cheaper 는 null (계약)", () => {
  const r = pickParking([lot("요금 모름", 50, null, null), lot("요금 앎", 400, paid(30, 500, 10, 100))]);
  assert.equal(r.best?.name, "요금 모름");
  assert.equal(r.cheaper, null);
});

// ---------------------------------------------------------------- 찾은 문제 (todo = 올바른 기대값)

const row = (o: Partial<ParkingLotRow>): ParkingLotRow => ({
  lot_no: "1", name: "공영주차장", kind: "public", address: null, lat: C_LAT, lng: C_LNG, fee_info: "유료",
  basic_minutes: 30, basic_won: 1000, extra_minutes: 10, extra_won: 500, day_won: null, ...o,
});

test("QA 보통: 앱이 한국 범위 밖 좌표를 보내면 요청 전체가 400이 되고 10분간 모든 주차장 조회가 꺼진다 → 범위 밖 장소는 대상에서 뺀다", () => {
  const stops = [
    { lat: 35.68, lng: 139.76, leg_distance_m: null }, // 도쿄
    { lat: C_LAT, lng: C_LNG, leg_distance_m: 1_100_000 },
  ];
  assert.deepEqual(parkingTargets(stops, "car"), [1]);
});

test("QA 보통: 공공데이터가 중간 쪽에서 빈 items를 주면(일시 오류) 끝난 것으로 보지 않고 502, 예전 행을 지우지 않는다", async () => {
  const PAGE = 500;
  const total = PAGE * 20; // 20쪽
  let n = 0;
  const { fetch, calls } = fakeFetch([
    [/api\.data\.go\.kr/, () => {
      n++;
      const items = n < 19 ? [{ prkplceNo: String(n), prkplceNm: "주차장", latitude: "37.5", longitude: "127" }] : [];
      return jsonResponse({ response: { header: { resultCode: "00" }, body: { items, totalCount: String(total) } } });
    }],
    [/on_conflict=lot_no$/, () => new Response(null, { status: 201 })],
    // 18쪽까지 받은 9,000행 = 90%, 19쪽이 일시적으로 비어 멈췄다 (20쪽은 받지 않음)
    [/synced_at=gte\./, () => new Response("", { status: 200, headers: { "content-range": `*/${PAGE * 18}` } })],
    [/synced_at=lt\./, () => new Response(null, { status: 204 })],
  ]);
  const req = new Request("http://localhost/functions/v1/parking-sync", {
    method: "POST", headers: { "x-parking-sync-secret": "s".repeat(40), "content-type": "application/json" },
    body: JSON.stringify({ page: 1, started_at: "2026-12-04T00:00:00.000Z" }),
  });
  const res = await handleParkingSync(req, {
    fetch, supabaseUrl: SUPABASE_URL, serviceRoleKey: "sb_secret_X", secret: "s".repeat(40), dataKey: "K", log: () => {}, nowMs: () => Date.parse("2026-12-04T00:00:01Z"),
  });
  // 마지막 쪽 전의 빈 쪽은 일시 오류라 502로 멈춘다 (호출하는 쪽은 같은 started_at으로 19쪽부터 다시 부른다)
  assert.equal(res.status, 502);
  assert.equal((await res.json()).ok, false);
  assert.equal(n, 19);
  assert.ok(!calls.some((c) => c.init?.method === "DELETE"), "마지막 쪽(20쪽) 전에 멈췄는데 예전 행을 지웠다");
});

test("QA 낮음: '유료'인데 기본·추가 요금이 모두 0원인 행(데이터 오류)은 요금 모름으로 본다", () => {
  assert.equal(feeOfRow(row({ basic_won: 0, extra_won: 0 })), null);
});

test("QA 낮음: 표에 같은 이름의 공영주차장이 두 행(구역)이면 best 와 같은 이름이 cheaper 로 나오지 않는다", () => {
  const rows = [
    row({ lot_no: "a", name: "성수 공영주차장", lat: north(100), basic_won: 2000 }),
    row({ lot_no: "b", name: "성수 공영주차장", lat: north(150), basic_won: 1000 }),
  ];
  const cands = parkingCandidates({ lat: C_LAT, lng: C_LNG }, [], rows);
  const spot = pickParking(cands);
  assert.ok(spot.cheaper === null || spot.cheaper.name !== spot.best?.name);
});

// ---------------------------------------------------------------- 차 코스 빈 칸

const kdoc = (name: string, m: number, category: string) => ({
  place_name: name, category_name: category, road_address_name: "서울 성동구 성수이로 1", address_name: "서울 성동구 성수동 1",
  x: String(C_LNG), y: String(north(m)), distance: String(m),
});

test("QA 보통: 차 코스에서 1km 안에 아무것도 없고 5km 안에는 있는 빈 칸이 셋이면, 예전(5km 바로 검색)처럼 모두 채운다", async () => {
  // 저장 장소는 종류를 모르는 곳 하나 → 점심·카페·저녁 세 칸이 빈다
  const { fetch } = fakeFetch([
    authOk,
    [/\/rest\/v1\/places\?/, () => jsonResponse([{ id: P1, post_id: POST, place_name: "모르는 곳", address: "서울", category: null, lat: C_LAT, lng: C_LNG }])],
    [/category\.json/, (url) => {
      const p = new URL(url).searchParams;
      if (p.get("radius") === "1000") return jsonResponse({ documents: [] });
      const code = p.get("category_group_code");
      const docs = code === "CE7" ? [kdoc("먼 카페", 3000, "음식점 > 카페")] : [kdoc("먼 식당 1", 2500, "음식점 > 한식"), kdoc("먼 식당 2", 2600, "음식점 > 한식")];
      return jsonResponse({ documents: docs });
    }],
  ]);
  const res = await handlePlaces(placesReq({ action: "course", placeIds: [P1], slots: ["lunch", "cafe", "dinner"], transport: "car" }), placesDeps(fetch).d);
  const { course } = await res.json();
  assert.deepEqual(course.missing, []);
});
