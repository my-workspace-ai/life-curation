// parking-sync 함수: 공공데이터포털 전국주차장정보표준데이터 → parking_lots (계약 "주차장 — parking action", 절차 docs/setup.md 6-7)
import { test } from "node:test";
import assert from "node:assert/strict";
import { PARKING_API_URL, PARKING_PAGE_ROWS, dataGoKrRow, handleParkingSync } from "../../parking-sync/handler.ts";
import type { ParkingSyncDeps } from "../../parking-sync/handler.ts";
import type { FetchLike } from "../types.ts";
import { fakeFetch, jsonResponse } from "./fake-fetch.ts";
import type { Route } from "./fake-fetch.ts";

const SECRET = "s".repeat(40);
const DATA_KEY = "DATA+KEY/SECRET==";
const SERVICE = "sb_secret_SERVICE";
const SUPABASE_URL = "https://proj.supabase.co";

const item = (o: Record<string, unknown> = {}) => ({
  prkplceNo: "123-1-000001", prkplceNm: "성수1가 공영주차장", prkplceSe: "공영", prkplceType: "노외",
  rdnmadr: "서울특별시 성동구 성수일로 1", lnmadr: "서울특별시 성동구 성수동1가 1",
  parkingchrgeInfo: "유료", basicTime: "30", basicCharge: "1,000", addUnitTime: "10", addUnitCharge: "500", dayCmmtkt: "15000",
  latitude: "37.5445", longitude: "127.0557", ...o,
});

const page = (items: unknown[], total: number) => jsonResponse({
  response: { header: { resultCode: "00", resultMsg: "NORMAL SERVICE." }, body: { items, totalCount: String(total), numOfRows: String(PARKING_PAGE_ROWS), pageNo: "1" } },
});

test("dataGoKrRow: 표준데이터 항목 → parking_lots 행", () => {
  assert.deepEqual(dataGoKrRow(item()), {
    lot_no: "123-1-000001", name: "성수1가 공영주차장", kind: "public", address: "서울특별시 성동구 성수일로 1",
    lat: 37.5445, lng: 127.0557, fee_info: "유료", basic_minutes: 30, basic_won: 1000, extra_minutes: 10, extra_won: 500, day_won: 15000,
  });
  assert.equal(dataGoKrRow(item({ prkplceSe: "민영" }))?.kind, "private");
  assert.equal(dataGoKrRow(item({ prkplceSe: "" }))?.kind, null);
  assert.equal(dataGoKrRow(item({ rdnmadr: "" }))?.address, "서울특별시 성동구 성수동1가 1");
  assert.equal(dataGoKrRow(item({ basicCharge: "" }))?.basic_won, null);
  assert.equal(dataGoKrRow(item({ basicCharge: "-5" }))?.basic_won, null);
  // 좌표가 없거나 한국 밖, 번호·이름이 없으면 들이지 않는다
  for (const bad of [item({ latitude: "" }), item({ longitude: "0" }), item({ prkplceNo: "" }), item({ prkplceNm: " " }), "x", null]) {
    assert.equal(dataGoKrRow(bad), null);
  }
});

function deps(fetch: FetchLike, o: Partial<ParkingSyncDeps> = {}) {
  const lines: string[] = [];
  const d: ParkingSyncDeps = {
    fetch, supabaseUrl: SUPABASE_URL, serviceRoleKey: SERVICE, secret: SECRET, dataKey: DATA_KEY,
    log: (l) => lines.push(l), nowMs: () => Date.parse("2026-12-04T00:00:00Z"), ...o,
  };
  return { d, lines };
}

const call = (body: unknown = {}, secret = SECRET) => new Request("http://localhost/functions/v1/parking-sync", {
  method: "POST", headers: { "content-type": "application/json", "x-parking-sync-secret": secret }, body: JSON.stringify(body),
});

test("parking-sync: 시크릿이 없거나 다르면 404이고 아무것도 부르지 않는다", async () => {
  const { fetch, calls } = fakeFetch([]);
  assert.equal((await handleParkingSync(call({}, "wrong".repeat(10)), deps(fetch).d)).status, 404);
  assert.equal((await handleParkingSync(call(), deps(fetch, { secret: undefined }).d)).status, 404);
  assert.equal((await handleParkingSync(call(), deps(fetch, { secret: "short" }).d)).status, 404);
  assert.equal(calls.length, 0);
});

test("parking-sync: 키가 없으면 503, 키를 응답·로그에 남기지 않는다", async () => {
  const { fetch } = fakeFetch([]);
  const res = await handleParkingSync(call(), deps(fetch, { dataKey: undefined }).d);
  assert.equal(res.status, 503);
});

test("parking-sync: 페이지를 받아 upsert하고 다음 페이지를 알려 준다", async () => {
  const upserts: unknown[][] = [];
  let n = 0;
  const { fetch, calls } = fakeFetch([
    [/api\.data\.go\.kr/, () => {
      n++;
      return n === 1
        ? page([item(), item({ prkplceNo: "bad", latitude: "" }), item({ prkplceNm: "같은 번호 두 번째" })], PARKING_PAGE_ROWS * 2)
        : page([item({ prkplceNo: "123-1-000002" })], PARKING_PAGE_ROWS * 2);
    }],
    [/\/rest\/v1\/parking_lots\?on_conflict=lot_no$/, (_u, init) => {
      upserts.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: 201 });
    }],
  ]);
  const { d, lines } = deps(fetch, { maxPages: 1 });
  const res = await handleParkingSync(call({ page: 1 }), d);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.from_page, 1);
  assert.equal(body.next_page, 2);
  assert.equal(body.total_count, PARKING_PAGE_ROWS * 2);
  assert.equal(body.upserted, 1);
  assert.equal(body.skipped, 1);
  assert.equal(body.started_at, "2026-12-04T00:00:00.000Z");
  // 같은 번호는 한 번만 (뒤의 것), synced_at을 함께 보낸다
  assert.equal(upserts[0].length, 1);
  assert.equal((upserts[0][0] as { name: string }).name, "같은 번호 두 번째");
  assert.equal((upserts[0][0] as { synced_at: string }).synced_at, "2026-12-04T00:00:00.000Z");

  const api = new URL(calls[0].url);
  assert.equal(`${api.origin}${api.pathname}`, PARKING_API_URL);
  assert.equal(api.searchParams.get("serviceKey"), DATA_KEY);
  assert.equal(api.searchParams.get("pageNo"), "1");
  assert.equal(api.searchParams.get("numOfRows"), String(PARKING_PAGE_ROWS));
  assert.equal(api.searchParams.get("type"), "json");
  const h = calls[1].init?.headers as Record<string, string>;
  assert.equal(h.apikey, SERVICE);
  assert.equal(h.Prefer, "resolution=merge-duplicates,return=minimal");
  const out = JSON.stringify(body) + lines.join("\n");
  assert.ok(!out.includes(DATA_KEY) && !out.includes(encodeURIComponent(DATA_KEY)) && !out.includes(SERVICE));
});

test("parking-sync: 실제 응답처럼 response 래퍼 없이 { header, body }가 오고 items.item이 배열이어도 읽는다", async () => {
  const upserts: unknown[][] = [];
  const { fetch } = fakeFetch([
    [/api\.data\.go\.kr/, () => jsonResponse({
      header: { resultCode: "00", resultMsg: "NORMAL SERVICE." },
      body: { items: { item: [item(), item({ prkplceNo: "123-1-000002" })] }, totalCount: String(PARKING_PAGE_ROWS * 2), numOfRows: String(PARKING_PAGE_ROWS), pageNo: "1" },
    })],
    [/\/rest\/v1\/parking_lots\?on_conflict=lot_no$/, (_u, init) => {
      upserts.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: 201 });
    }],
  ]);
  const { d } = deps(fetch, { maxPages: 1 });
  const res = await handleParkingSync(call({ page: 1 }), d);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.upserted, 2);
  assert.equal(body.total_count, PARKING_PAGE_ROWS * 2);
  assert.equal(body.next_page, 2);
  assert.equal(upserts[0].length, 2);
});

test("parking-sync: 마지막 페이지에서 끝나고, 이번에 받은 행이 충분하면 오래된 행을 지운다", async () => {
  const deleted: string[] = [];
  const { fetch } = fakeFetch([
    [/api\.data\.go\.kr/, () => page([item({ prkplceNo: "9" })], 1)],
    [/\/rest\/v1\/parking_lots\?on_conflict=lot_no$/, () => new Response(null, { status: 201 })],
    [/\/rest\/v1\/parking_lots\?select=lot_no&synced_at=gte\./, () => new Response("", { status: 200, headers: { "content-range": "*/1" } })],
    [/\/rest\/v1\/parking_lots\?synced_at=lt\./, (url, init) => {
      deleted.push(`${init?.method} ${decodeURIComponent(url)}`);
      return new Response(null, { status: 204 });
    }],
  ]);
  const res = await handleParkingSync(call({ page: 1, started_at: "2026-12-03T23:00:00.000Z" }), deps(fetch).d);
  const body = await res.json();
  assert.equal(body.next_page, null);
  assert.equal(body.pruned, true);
  assert.deepEqual(deleted, ["DELETE https://proj.supabase.co/rest/v1/parking_lots?synced_at=lt.2026-12-03T23:00:00.000Z"]);
});

test("parking-sync: 이번에 받은 행이 90% 미만이면 지우지 않는다", async () => {
  const { fetch, calls } = fakeFetch([
    [/api\.data\.go\.kr/, () => page([item()], 100)],
    [/on_conflict=lot_no$/, () => new Response(null, { status: 201 })],
    [/synced_at=gte\./, () => new Response("", { status: 200, headers: { "content-range": "*/50" } })],
  ]);
  const res = await handleParkingSync(call({ page: 1, started_at: "2026-12-03T23:00:00.000Z" }), deps(fetch).d);
  const body = await res.json();
  assert.equal(body.pruned, false);
  assert.ok(!calls.some((c) => c.init?.method === "DELETE"));
});

test("parking-sync: 공공데이터 오류 코드·JSON 아님은 502, 키는 남기지 않는다", async () => {
  for (const r of [
    () => jsonResponse({ response: { header: { resultCode: "30", resultMsg: "SERVICE KEY IS NOT REGISTERED ERROR." } } }),
    () => new Response(`<OpenAPI_ServiceResponse><returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR ${DATA_KEY}</returnAuthMsg></OpenAPI_ServiceResponse>`, { status: 200 }),
    () => new Response("down", { status: 500 }),
  ]) {
    const { fetch } = fakeFetch([[/api\.data\.go\.kr/, r]]);
    const { d, lines } = deps(fetch);
    const res = await handleParkingSync(call(), d);
    assert.equal(res.status, 502);
    const out = (await res.text()) + lines.join("\n");
    assert.ok(!out.includes(DATA_KEY), out);
  }
});

test("parking-sync: 페이지 번호 검증", async () => {
  const { fetch } = fakeFetch([]);
  for (const b of [{ page: 0 }, { page: "1" }, { page: 1.5 }, { page: 1, started_at: "어제" }]) {
    assert.equal((await handleParkingSync(call(b), deps(fetch).d)).status, 400, JSON.stringify(b));
  }
});

test("parking-sync: 전체 수를 모르면 빈 쪽에서 멈추지만 예전 행은 지우지 않는다", async () => {
  const { fetch, calls } = fakeFetch([
    [/api\.data\.go\.kr/, () => jsonResponse({ response: { header: { resultCode: "00" }, body: { items: [] } } })],
  ]);
  const res = await handleParkingSync(call({ page: 3, started_at: "2026-12-03T23:00:00.000Z" }), deps(fetch).d);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.next_page, null);
  assert.equal(body.pruned, false);
  assert.ok(!calls.some((c) => c.url.includes("/rest/v1/")));
});

test("parking-sync: 마지막 쪽 전에 빈 쪽이 오면 502이고 예전 행을 지우지 않는다", async () => {
  let n = 0;
  const { fetch, calls } = fakeFetch([
    [/api\.data\.go\.kr/, () => (++n === 1 ? page([item()], PARKING_PAGE_ROWS * 3) : page([], PARKING_PAGE_ROWS * 3))],
    [/on_conflict=lot_no$/, () => new Response(null, { status: 201 })],
  ]);
  const { d, lines } = deps(fetch);
  const res = await handleParkingSync(call({ page: 1, started_at: "2026-12-03T23:00:00.000Z" }), d);
  assert.equal(res.status, 502);
  assert.ok(!calls.some((c) => c.init?.method === "DELETE" || c.init?.method === "HEAD"));
  assert.ok(lines.some((l) => l.includes("page=2 last=3")));
});
