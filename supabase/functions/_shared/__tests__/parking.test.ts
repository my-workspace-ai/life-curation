// 주차장 조회: 순수 로직(_shared/parking.ts) + places 함수 parking action (계약 "주차장 — parking action")
import { test } from "node:test";
import assert from "node:assert/strict";
import { handlePlaces } from "../../places/handler.ts";
import type { PlacesDeps } from "../../places/handler.ts";
import {
  DEFAULT_PARKING_LIMITS, PARKING_MATCH_M, PARKING_NEAR_M, PARKING_RADIUS_M, feeOfRow, isUsableParkingName,
  parkingCandidates, parkingNamesSimilar, parseParkingPoints, pickParking, toParkingLotRow, twoHourWon,
} from "../parking.ts";
import type { ParkingFee, ParkingLot, ParkingLotRow, ParkingSource } from "../parking.ts";
import type { FetchLike } from "../types.ts";
import { fakeFetch, jsonResponse } from "./fake-fetch.ts";
import type { Route } from "./fake-fetch.ts";
import { fakeStore } from "./fake-store.ts";

const C_LAT = 37.5445;
const C_LNG = 127.0557;
const R = 6_371_008.8;
const north = (m: number) => C_LAT + (m / R) * (180 / Math.PI);
const P = { lat: C_LAT, lng: C_LNG };

const fee = (o: Partial<ParkingFee> = {}): ParkingFee => ({
  free: false, basic_minutes: 30, basic_won: 1000, extra_minutes: 10, extra_won: 500, day_won: null, ...o,
});

const lotRow = (o: Partial<ParkingLotRow> & { m: number }): ParkingLotRow => {
  const { m, ...rest } = o;
  return {
    lot_no: "123-1-000001", name: "성수1가 공영주차장", kind: "public", address: "서울 성동구 성수일로 1",
    lat: north(m), lng: C_LNG, fee_info: "유료", basic_minutes: 30, basic_won: 1000, extra_minutes: 10, extra_won: 500, day_won: null,
    ...rest,
  };
};

const kdoc = (name: string, m: number, category = "교통,수송 > 교통시설 > 주차장") => ({
  place_name: name, category_name: category, road_address_name: "서울 성동구 성수이로 1", address_name: "서울 성동구 성수동 1",
  x: String(C_LNG), y: String(north(m)), distance: String(m),
});

// ---- 입력 ----

test("parseParkingPoints: 1~4개, 한국 범위 숫자 좌표", () => {
  assert.deepEqual(parseParkingPoints([{ lat: 37.5, lng: 127 }]), { ok: true, points: [{ lat: 37.5, lng: 127 }] });
  for (const bad of [
    undefined, null, [], {}, "x",
    [{ lat: 37.5 }], [{ lat: "37.5", lng: 127 }], [{ lat: 40, lng: 127 }], [{ lat: 37.5, lng: 133 }],
    [{ lat: Number.NaN, lng: 127 }], [P, P, P, P, P], [null],
  ]) {
    assert.equal(parseParkingPoints(bad).ok, false, JSON.stringify(bad));
  }
  assert.equal(parseParkingPoints([P, P, P, P]).ok, true);
});

test("isUsableParkingName: 일반 방문자가 쓸 수 없는 곳은 뺀다", () => {
  for (const n of ["성수 공영주차장", "서울숲 노상주차장", "이마트 성수점 주차장", "카카오T 주차장"]) assert.equal(isUsableParkingName(n), true, n);
  for (const n of ["장애인전용주차구역", "거주자우선주차", "입주민 주차장", "직원 전용 주차장", "관계자외 주차금지", "정기권 전용", "고객전용주차장", "입주자 주차장"]) {
    assert.equal(isUsableParkingName(n), false, n);
  }
});

test("parkingNamesSimilar: 주차장·공영 같은 말을 빼고 비교한다", () => {
  assert.equal(parkingNamesSimilar("성수1가 공영주차장", "성수1가공영주차장"), true);
  assert.equal(parkingNamesSimilar("성수1가 공영주차장", "성수1가 주차장"), true);
  assert.equal(parkingNamesSimilar("뚝섬유원지역 공영주차장", "뚝섬유원지 주차장"), true);
  assert.equal(parkingNamesSimilar("성수1가 공영주차장", "성수2가 공영주차장"), false);
  assert.equal(parkingNamesSimilar("이마트 성수점 주차장", "성수1가 공영주차장"), false);
  assert.equal(parkingNamesSimilar("주차장", "공영주차장"), false);
});

// ---- 요금 ----

test("twoHourWon: 기본 + 추가 단위 올림, 하루 최대 이하, 무료 0원", () => {
  assert.equal(twoHourWon(fee()), 1000 + 9 * 500);
  assert.equal(twoHourWon(fee({ basic_minutes: 60, basic_won: 2000, extra_minutes: 25, extra_won: 300 })), 2000 + 3 * 300);
  assert.equal(twoHourWon(fee({ day_won: 3000 })), 3000);
  assert.equal(twoHourWon(fee({ basic_minutes: 120, basic_won: 4000, extra_minutes: null, extra_won: null })), 4000);
  assert.equal(twoHourWon(fee({ basic_minutes: 180, basic_won: 4000, extra_minutes: null, extra_won: null })), 4000);
  assert.equal(twoHourWon(fee({ extra_minutes: null })), null);
  assert.equal(twoHourWon(fee({ extra_minutes: 0 })), null);
  assert.equal(twoHourWon(fee({ basic_won: null })), null);
  assert.equal(twoHourWon({ free: true, basic_minutes: null, basic_won: null, extra_minutes: null, extra_won: null, day_won: null }), 0);
});

test("feeOfRow: 무료, 유료, 계산할 수 없으면 null", () => {
  assert.deepEqual(feeOfRow(lotRow({ m: 0, fee_info: "무료", basic_won: 0 })), { free: true, basic_minutes: null, basic_won: null, extra_minutes: null, extra_won: null, day_won: null });
  assert.deepEqual(feeOfRow(lotRow({ m: 0, day_won: 15000 })), fee({ day_won: 15000 }));
  assert.deepEqual(feeOfRow(lotRow({ m: 0, fee_info: "혼합" })), fee());
  assert.equal(feeOfRow(lotRow({ m: 0, basic_minutes: null })), null);
  assert.equal(feeOfRow(lotRow({ m: 0, extra_minutes: null })), null);
  // 하루 최대 0원은 값이 없는 것으로 본다
  assert.deepEqual(feeOfRow(lotRow({ m: 0, day_won: 0 })), fee());
});

test("toParkingLotRow: PostgREST 행 → 숫자 정리, 이름·좌표 없으면 null", () => {
  const r = toParkingLotRow({ ...lotRow({ m: 10 }), basic_won: "1000", kind: "weird" });
  assert.ok(r);
  assert.equal(r.basic_won, 1000);
  assert.equal(r.kind, null);
  assert.equal(toParkingLotRow({ ...lotRow({ m: 0 }), name: "" }), null);
  assert.equal(toParkingLotRow({ ...lotRow({ m: 0 }), lat: null }), null);
  assert.equal(toParkingLotRow("x"), null);
});

// ---- 후보와 고르기 ----

test("parkingCandidates: 카카오 후보에 60m 안 이름이 비슷한 표 행의 요금·구분을 붙인다", () => {
  const cands = parkingCandidates(P, [kdoc("성수1가 주차장", 100), kdoc("이마트 주차장", 120)], [
    lotRow({ m: 100 + PARKING_MATCH_M - 5 }),
    lotRow({ m: 120, lot_no: "x2", name: "성수2가 공영주차장" }),
  ]);
  const a = cands.find((c) => c.name === "성수1가 주차장");
  assert.ok(a);
  assert.equal(a.kind, "public");
  assert.deepEqual(a.fee, fee());
  assert.equal(a.distance_m, 100);
  assert.match(a.kakao_map_url, /^https:\/\/map\.kakao\.com\/link\/map\//);
  const b = cands.find((c) => c.name === "이마트 주차장");
  assert.ok(b);
  assert.equal(b.fee, null);
  assert.equal(b.kind, null);
  // 맞추지 못한 공영 표 행은 따로 후보가 된다
  assert.ok(cands.some((c) => c.name === "성수2가 공영주차장" && c.kind === "public"));
  // 거리순
  assert.deepEqual(cands.map((c) => c.distance_m), [...cands.map((c) => c.distance_m)].sort((x, y) => x - y));
});

test("parkingCandidates: 60m 넘게 떨어진 표 행은 맞추지 않는다, 이름에 공영이 있으면 public", () => {
  const cands = parkingCandidates(P, [kdoc("성수1가 공영주차장", 100)], [lotRow({ m: 100 + PARKING_MATCH_M + 20, kind: "private", fee_info: "무료" })]);
  const k = cands.find((c) => c.distance_m === 100);
  assert.ok(k);
  assert.equal(k.fee, null);
  assert.equal(k.kind, "public");
  // 표의 민영 행은 따로 후보가 되지 않는다
  assert.equal(cands.length, 1);
});

test("parkingCandidates: 반경 밖·쓸 수 없는 이름은 뺀다", () => {
  const cands = parkingCandidates(P, [kdoc("장애인전용 주차장", 10), kdoc("먼 주차장", PARKING_RADIUS_M + 50)], [
    lotRow({ m: PARKING_RADIUS_M + 30, lot_no: "far" }),
    lotRow({ m: 30, lot_no: "resident", name: "거주자우선 주차장" }),
  ]);
  assert.deepEqual(cands, []);
});

const lot = (name: string, m: number, kind: ParkingLot["kind"], f: ParkingFee | null): ParkingLot => ({
  name, address: null, lat: north(m), lng: C_LNG, distance_m: m, kind, fee: f, kakao_map_url: "https://map.kakao.com/link/map/x,1,2",
});

test("pickParking best: 300m 안의 공영·요금 앎 → 요금 앎 → 거리순", () => {
  const near = lot("가까운 민영", 50, "private", null);
  const known = lot("요금 아는 민영", 200, "private", fee());
  const pub = lot("공영", 280, "public", fee({ basic_won: 2000 }));
  assert.equal(pickParking([near, known, pub]).best?.name, "공영");
  assert.equal(pickParking([near, known]).best?.name, "요금 아는 민영");
  assert.equal(pickParking([near, lot("공영 요금 모름", 100, "public", null)]).best?.name, "가까운 민영");
  // 300m 밖의 공영은 300m 안의 곳보다 뒤다
  assert.equal(pickParking([near, lot("먼 공영", PARKING_NEAR_M + 10, "public", fee())]).best?.name, "가까운 민영");
});

test("pickParking best: 300m 안에 없으면 500m 안 가장 가까운 곳, 없으면 null", () => {
  assert.equal(pickParking([lot("먼", 450, "public", fee()), lot("덜 먼", 350, null, null)]).best?.name, "덜 먼");
  assert.deepEqual(pickParking([]), { best: null, cheaper: null });
});

test("pickParking cheaper: best보다 2시간 요금이 싼 곳 중 가장 싼 곳, best 요금을 모르면 null", () => {
  const best = lot("공영", 100, "public", fee({ basic_won: 3000 })); // 2시간 7,500원
  const cheap = lot("싼 곳", 400, "private", fee({ basic_won: 500 })); // 5,000원
  const cheapest = lot("더 싼 곳", 450, "private", fee({ day_won: 2000 })); // 2,000원
  const pricey = lot("비싼 곳", 200, "private", fee({ basic_won: 9000 }));
  const r = pickParking([best, cheap, cheapest, pricey]);
  assert.equal(r.best?.name, "공영");
  assert.equal(r.cheaper?.name, "더 싼 곳");
  assert.equal(pickParking([best, pricey]).cheaper, null);
  assert.equal(pickParking([lot("모름", 50, null, null), cheap]).cheaper, null);
  // 무료가 가장 싸다
  assert.equal(pickParking([best, lot("무료", 300, "public", { free: true, basic_minutes: null, basic_won: null, extra_minutes: null, extra_won: null, day_won: null })]).cheaper?.name, "무료");
});

// ---- 핸들러 ----

const UID = "11111111-2222-4333-8444-555555555555";
const SUPABASE_URL = "https://proj.supabase.co";
const ANON = "sb_publishable_ANON";
const KAKAO_KEY = "kakao-SECRET-key";

function b64url(s: string): string {
  return Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const TOKEN = `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ sub: UID, role: "authenticated" }))}.c2ln`;
const authOk: Route = [/\/auth\/v1\/user$/, () => jsonResponse({ id: UID })];

function source(rows: unknown[] | Error): ParkingSource & { boxes: unknown[] } {
  const boxes: unknown[] = [];
  return {
    boxes,
    async near(box) {
      boxes.push(box);
      if (rows instanceof Error) throw rows;
      return rows;
    },
  };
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

const pk6 = (docs: unknown[] | (() => Response)): Route => [/category_group_code=PK6/, typeof docs === "function" ? docs : () => jsonResponse({ documents: docs })];

test("parking 성공: 좌표마다 best·cheaper, 카카오 PK6 반경 500m 거리순 15개", async () => {
  const { fetch, calls } = fakeFetch([authOk, pk6([kdoc("성수1가 주차장", 100), kdoc("이마트 주차장", 60)])]);
  const src = source([
    lotRow({ m: 110, basic_won: 3000 }),
    lotRow({ m: 400, lot_no: "x2", name: "뚝섬 공영주차장", basic_won: 500 }),
  ]);
  const { d, lines } = deps(fetch, { parkingSource: src });
  const far = { lat: 35.1, lng: 129.0 };
  const res = await handlePlaces(req({ action: "parking", points: [P, far] }), d);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.spots.length, 2);
  assert.equal(body.spots[0].best.name, "성수1가 주차장");
  assert.equal(body.spots[0].best.kind, "public");
  assert.equal(body.spots[0].cheaper.name, "뚝섬 공영주차장");
  assert.deepEqual(Object.keys(body.spots[0].best).sort(), ["address", "distance_m", "fee", "kakao_map_url", "kind", "lat", "lng", "name"]);
  const kakao = calls.filter((c) => c.url.includes("category.json"));
  assert.equal(kakao.length, 2);
  const p = new URL(kakao[0].url).searchParams;
  assert.equal(p.get("radius"), "500");
  assert.equal(p.get("sort"), "distance");
  assert.equal(p.get("size"), "15");
  assert.equal((kakao[0].init?.headers as Record<string, string>).Authorization, `KakaoAK ${KAKAO_KEY}`);
  assert.equal(src.boxes.length, 2);
  // 로그에 좌표·키를 남기지 않는다
  const log = lines.join("\n");
  assert.ok(!log.includes(KAKAO_KEY));
  assert.ok(!log.includes("37.54") && !log.includes("127.05") && !log.includes("35.1") && !log.includes("129"));
  assert.ok(lines.some((l) => l.includes("[places] parking points=2")));
});

test("parking: 표를 읽지 못하면 요금 없이 카카오 위치만 준다", async () => {
  const { fetch } = fakeFetch([authOk, pk6([kdoc("성수1가 공영주차장", 100)])]);
  for (const parkingSource of [null, source(new Error("db down"))]) {
    const { d } = deps(fetch, { parkingSource });
    const res = await handlePlaces(req({ action: "parking", points: [P] }), d);
    assert.equal(res.status, 200);
    const { spots } = await res.json();
    assert.equal(spots[0].best.name, "성수1가 공영주차장");
    assert.equal(spots[0].best.fee, null);
    assert.equal(spots[0].cheaper, null);
  }
});

test("parking: 카카오 실패·키 없음이면 표의 공영주차장만, 둘 다 없으면 null", async () => {
  const src = source([lotRow({ m: 150 })]);
  for (const [route, key] of [[pk6(() => new Response("boom", { status: 500 })), KAKAO_KEY], [pk6([]), undefined]] as const) {
    const { fetch, calls } = fakeFetch([authOk, route]);
    const { d } = deps(fetch, { parkingSource: src, kakaoRestApiKey: key });
    const res = await handlePlaces(req({ action: "parking", points: [P] }), d);
    assert.equal(res.status, 200);
    const { spots } = await res.json();
    assert.equal(spots[0].best.name, "성수1가 공영주차장");
    assert.equal(spots[0].best.kind, "public");
    if (!key) assert.equal(calls.filter((c) => c.url.includes("kakao")).length, 0);
  }
  const { fetch } = fakeFetch([authOk, pk6([])]);
  const res = await handlePlaces(req({ action: "parking", points: [P] }), deps(fetch, { parkingSource: null }).d);
  assert.deepEqual((await res.json()).spots, [{ best: null, cheaper: null }]);
});

test("parking: 입력 오류는 400이고 한도를 쓰지 않는다", async () => {
  const store = fakeStore();
  const { fetch, calls } = fakeFetch([authOk, pk6([])]);
  const { d } = deps(fetch, { store });
  for (const points of [undefined, [], [{ lat: 1, lng: 2 }], [P, P, P, P, P]]) {
    const res = await handlePlaces(req({ action: "parking", points }), d);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, "BAD_REQUEST");
  }
  assert.equal(store.counters.size, 0);
  assert.equal(calls.filter((c) => c.url.includes("kakao")).length, 0);
});

test("parking: 로그인이 필요하다", async () => {
  const { fetch } = fakeFetch([authOk]);
  const res = await handlePlaces(new Request("http://localhost/functions/v1/places", {
    method: "POST", headers: { "content-type": "application/json", apikey: ANON }, body: JSON.stringify({ action: "parking", points: [P] }),
  }), deps(fetch).d);
  assert.equal(res.status, 401);
});

test("parking 한도: 전용 버킷(시간 30·하루 120), search 버킷은 쓰지 않는다", async () => {
  assert.deepEqual(DEFAULT_PARKING_LIMITS, { perHour: 30, perDay: 120 });
  const store = fakeStore();
  const { fetch } = fakeFetch([authOk, pk6([])]);
  const { d } = deps(fetch, { store, parkingLimits: { perHour: 2, perDay: 120 } });
  for (let i = 0; i < 2; i++) assert.equal((await handlePlaces(req({ action: "parking", points: [P] }), d)).status, 200);
  const res = await handlePlaces(req({ action: "parking", points: [P] }), d);
  assert.equal(res.status, 429);
  assert.ok(res.headers.get("retry-after"));
  assert.match((await res.json()).error.message, /주차장 찾기가 너무 많아요/);
  const keys = [...store.counters.keys()];
  assert.ok(keys.every((k) => k.startsWith(`places-parking:user:${UID}:`)), keys.join(","));
});
