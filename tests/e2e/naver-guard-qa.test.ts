// QA: 네이버 리스트 가져오기 보호 (설계 docs/product/naver-list-import.md 9절, 계약 docs/api-contract.md "naver-list-status")
// 통과하는 테스트는 경계·보안 확인이고, todo 테스트는 고쳐지면 todo를 떼는 올바른 기대값이다. 픽스처는 만든 값이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handlePlaces } from "../../supabase/functions/places/handler.ts";
import type { PlacesDeps } from "../../supabase/functions/places/handler.ts";
import { handleNaverListProbe } from "../../supabase/functions/naver-list-probe/handler.ts";
import { NAVER_BLOCK_KEY, blockNaverList } from "../../supabase/functions/_shared/naverGuard.ts";
import { fakeFetch, jsonResponse } from "../../supabase/functions/_shared/__tests__/fake-fetch.ts";
import type { Route } from "../../supabase/functions/_shared/__tests__/fake-fetch.ts";
import { fakeStore } from "../../supabase/functions/_shared/__tests__/fake-store.ts";
import { SHARE_ID, bookmark, listBody } from "../../supabase/functions/_shared/__tests__/naver-fixtures.ts";
import type { FetchLike } from "../../supabase/functions/_shared/types.ts";
import { createPlacesClient } from "../../app/src/lib/placesClient.ts";
import { naverEntryVisible } from "../../app/src/lib/naverList.ts";

const UID = "11111111-2222-4333-8444-555555555555";
const UID2 = "22222222-2222-4333-8444-555555555555";
const SUPABASE_URL = "https://proj.supabase.co";
const ANON = "sb_publishable_ANON";
const MAP_URL = `https://map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}`;
const NOW = new Date("2026-12-07T01:10:00Z");

function b64url(s: string): string {
  return Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const token = (sub: string) => `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ sub, role: "authenticated" }))}.c2ln`;
const EXPIRED = `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ sub: UID, role: "authenticated", exp: 1 }))}.c2ln`;

const authAs = (id: string): Route => [/\/auth\/v1\/user$/, () => jsonResponse({ id })];
const listRoute = (fn: () => Response): Route => [/^https:\/\/pages\.map\.naver\.com\//, fn];
const savedRoute: Route = [/\/rest\/v1\/places\?/, () => jsonResponse([])];
const postRoute: Route = [/\/rest\/v1\/posts\?/, () => jsonResponse([])];

function deps(fetch: FetchLike, overrides: Partial<PlacesDeps> = {}) {
  const lines: string[] = [];
  const d: PlacesDeps = { fetch, supabaseUrl: SUPABASE_URL, supabaseAnonKey: ANON, log: (l) => lines.push(l), now: () => NOW, ...overrides };
  return { d, lines };
}

function req(body: unknown, auth: string | null = token(UID), raw?: string): Request {
  const headers: Record<string, string> = { "content-type": "application/json", apikey: ANON };
  if (auth !== null) headers.authorization = `Bearer ${auth}`;
  return new Request("http://localhost/functions/v1/places", { method: "POST", headers, body: raw ?? JSON.stringify(body) });
}

// ---------------------------------------------------------------- 앱 ↔ 서버 (naver-list-status)

test("QA 차단: 서버의 naver-list-status 응답을 앱 클라이언트가 그대로 읽어 온보딩 입구를 보인다", async () => {
  const { fetch: serverFetch } = fakeFetch([]);
  const { d } = deps(serverFetch, { store: fakeStore() });
  const client = createPlacesClient({
    supabaseUrl: SUPABASE_URL,
    anonKey: ANON,
    // 앱 요청을 그대로 서버 핸들러에 넘긴다
    fetch: async (url, init) => handlePlaces(new Request(url, init as RequestInit), d),
    sleep: async () => {},
  });
  const r = await client.naverListStatus(null);
  assert.deepEqual(r, { ok: true, enabled: true });
  assert.equal(naverEntryVisible(r), true);

  // 꺼져 있으면 입구를 숨긴다 (같은 경로)
  const off = createPlacesClient({
    supabaseUrl: SUPABASE_URL,
    anonKey: ANON,
    fetch: async (url, init) => handlePlaces(new Request(url, init as RequestInit), deps(serverFetch, { store: fakeStore(), settings: { get: async () => ({ "naver_list.enabled": 0 }) } }).d),
    sleep: async () => {},
  });
  const r2 = await off.naverListStatus(null);
  assert.deepEqual(r2, { ok: true, enabled: false });
  assert.equal(naverEntryVisible(r2), false);
});

test("QA status: 만료·위조·형식이 틀린 토큰을 붙여도 auth 를 부르지 않고 200 { ok: true, enabled }", async () => {
  for (const auth of [EXPIRED, "garbage", "a.b.c", ANON, null]) {
    const { fetch, calls } = fakeFetch([]);
    const res = await handlePlaces(req({ action: "naver-list-status" }, auth), deps(fetch, { store: fakeStore() }).d);
    assert.equal(res.status, 200, String(auth));
    assert.deepEqual(await res.json(), { ok: true, enabled: true });
    assert.equal(calls.length, 0, "auth·네이버 호출 없음");
  }
});

test("QA status: 꺼짐·차단 이유(off·blocked)를 응답에 싣지 않는다 (비로그인에게 내부 상태 노출 없음)", async () => {
  const store = fakeStore();
  await blockNaverList(store, "failures", NOW, () => {});
  const { fetch } = fakeFetch([]);
  const res = await handlePlaces(req({ action: "naver-list-status" }, null), deps(fetch, { store }).d);
  assert.deepEqual(await res.json(), { ok: true, enabled: false });
});

test("QA status: 다른 액션은 만료 토큰이면 여전히 401 (status 예외가 다른 액션으로 새지 않는다)", async () => {
  const { fetch } = fakeFetch([[/\/auth\/v1\/user$/, () => jsonResponse({ code: 401, error_code: "bad_jwt", msg: "expired" }, 401)]]);
  for (const action of ["naver-list-preview", "naver-list-import", "search"]) {
    const res = await handlePlaces(req({ action, url: MAP_URL, query: "x" }, EXPIRED), deps(fetch).d);
    assert.equal(res.status, 401, action);
    assert.equal((await res.json()).error.code, "AUTH_REQUIRED");
  }
  // action 값 앞뒤 공백·대소문자는 status 로 보지 않는다
  for (const action of [" naver-list-status", "NAVER-LIST-STATUS"]) {
    const res = await handlePlaces(req({ action }, null), deps(fakeFetch([]).fetch).d);
    assert.equal(res.status, 401, JSON.stringify(action));
  }
});

// ---------------------------------------------------------------- 스위치·차단 중 비용

test("QA 스위치 꺼짐·자동 차단: 네이버·카카오를 부르지 않고 한도도 쓰지 않는다 (503)", async () => {
  const blockedStore = fakeStore();
  await blockNaverList(blockedStore, "failures", NOW, () => {});
  const cases: Array<Partial<PlacesDeps>> = [
    { store: fakeStore(), settings: { get: async () => ({ "naver_list.enabled": 0 }) } },
    { store: blockedStore },
  ];
  for (const o of cases) {
    const { fetch, calls } = fakeFetch([authAs(UID)]);
    const { d } = deps(fetch, { kakaoRestApiKey: "K", ...o });
    for (const action of ["naver-list-preview", "naver-list-import"]) {
      const res = await handlePlaces(req({ action, url: MAP_URL }), d);
      assert.equal(res.status, 503);
      assert.equal((await res.json()).error.code, "NAVER_LIST_UNAVAILABLE");
    }
    assert.equal(calls.filter((c) => !c.url.includes("/auth/v1/")).length, 0, "외부 호출 없음");
    const s = o.store as ReturnType<typeof fakeStore>;
    assert.equal([...s.counters.keys()].filter((k) => k.startsWith("places-naver:")).length, 0, "한도 차감 없음");
  }
});

// ---------------------------------------------------------------- 형식 검사와 좌표 보충

const kakaoRoute: Route = [/^https:\/\/dapi\.kakao\.com\//, (url) => {
  const name = (new URL(url).searchParams.get("query") ?? "").split(" ")[0];
  return jsonResponse({ documents: [{ place_name: name, x: "127.04", y: "37.55", road_address_name: "서울 성동구 테스트로 1", address_name: "서울 성동구 테스트로 1", category_name: "음식점" }] });
}];

test("QA 보충이 형식 변경을 가리지 않는다: 10곳 중 4곳만 좌표, 카카오가 전부 채워도 503", async () => {
  const items = Array.from({ length: 10 }, (_, i) => bookmark({ sid: String(100 + i), name: `가게${i}`, ...(i < 4 ? {} : { py: null, px: null }) }));
  const { fetch, calls } = fakeFetch([authAs(UID), listRoute(() => jsonResponse(listBody(items))), savedRoute, postRoute, kakaoRoute]);
  const res = await handlePlaces(req({ action: "naver-list-preview", url: MAP_URL }), deps(fetch, { kakaoRestApiKey: "K", store: fakeStore() }).d);
  assert.equal(res.status, 503);
  assert.equal(calls.filter((c) => c.url.includes("dapi.kakao.com")).length, 0, "형식 변경이면 카카오도 부르지 않는다");
});

test("QA 경계: place 5곳 중 3곳 유효는 통과, 빈 좌표 2곳은 카카오로 채워 5곳 모두 가져온다", async () => {
  const items = Array.from({ length: 5 }, (_, i) => bookmark({ sid: String(100 + i), name: `가게${i}`, ...(i < 3 ? { py: 37.5 + i * 0.01 } : { py: null, px: null }) }));
  const { fetch } = fakeFetch([authAs(UID), listRoute(() => jsonResponse(listBody(items))), savedRoute, postRoute, kakaoRoute]);
  const res = await handlePlaces(req({ action: "naver-list-preview", url: MAP_URL }), deps(fetch, { kakaoRestApiKey: "K", store: fakeStore() }).d);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.list.importable, 5);
  assert.equal(body.list.skipped, 0);
});

test("QA 높음: 해외 장소를 모은 리스트(도쿄 5곳)는 형식 변경이 아니다 (503 대신 skipped, 좌표 보충·자동 차단 카운트 없음)", async () => {
  const tokyo = Array.from({ length: 5 }, (_, i) => bookmark({ sid: String(200 + i), name: `東京店${i}`, py: 35.68 + i * 0.001, px: 139.76, address: "도쿄도 지요다구" }));
  const store = fakeStore();
  for (let i = 0; i < 3; i++) {
    const { fetch, calls } = fakeFetch([authAs(UID), listRoute(() => jsonResponse(listBody(tokyo))), savedRoute, postRoute, kakaoRoute]);
    const res = await handlePlaces(req({ action: "naver-list-preview", url: MAP_URL }), deps(fetch, { store, kakaoRestApiKey: "K" }).d);
    assert.equal(res.status, 200);
    const list = (await res.json()).list;
    assert.equal(list.skipped, 5);
    assert.equal(list.importable, 0, "한국 범위 밖은 가져오지 않는다");
    assert.equal(calls.filter((c) => c.url.includes("dapi.kakao.com")).length, 0, "해외 좌표는 보충하지 않는다");
  }
  assert.equal([...store.counters.keys()].filter((k) => k.startsWith("naver-list:fail")).length, 0);
  assert.equal(store.cache.has(NAVER_BLOCK_KEY), false);
});

// ---------------------------------------------------------------- 자동 차단: 사용자 한 명

async function preview(store: ReturnType<typeof fakeStore>, uid: string, respond: () => Response) {
  const { fetch } = fakeFetch([authAs(uid), listRoute(respond), savedRoute, postRoute]);
  return handlePlaces(req({ action: "naver-list-preview", url: MAP_URL }, token(uid)), deps(fetch, { store }).d);
}

const UID3 = "33333333-2222-4333-8444-555555555555";
const forbidden = () => new Response("<html>Forbidden</html>", { status: 403 });
const tooMany = () => new Response("slow down", { status: 429 });
const timeout = () => { throw new DOMException("The signal has been aborted", "TimeoutError"); };

test("QA 서로 다른 회원 3명이 10분 안에 429를 받으면 6시간 자동 차단이 걸린다", async () => {
  const store = fakeStore();
  for (const uid of [UID, UID2, UID3]) {
    assert.equal((await preview(store, uid, tooMany)).status, 502);
  }
  assert.ok(store.cache.has(NAVER_BLOCK_KEY), "차단 행");
  const next = await preview(store, UID, () => jsonResponse(listBody([bookmark()])));
  assert.equal(next.status, 503);
});

test("QA 본문 없는 403은 비공개·삭제 안내(404 LIST_UNAVAILABLE)이고 서로 다른 회원 3명이어도 세지 않는다", async () => {
  const store = fakeStore();
  for (const uid of [UID, UID2, UID3]) {
    const res = await preview(store, uid, forbidden);
    assert.equal(res.status, 404);
    assert.equal((await res.json()).error.code, "LIST_UNAVAILABLE");
  }
  assert.equal(store.cache.has(NAVER_BLOCK_KEY), false);
  assert.equal([...store.counters.keys()].filter((k) => k.startsWith("naver-list:fail")).length, 0);
});

test("QA 높음: 같은 회원 한 명이 같은 리스트를 세 번 다시 시도해도 전원 차단이 걸리지 않는다 (403·429·시간 초과)", async () => {
  for (const respond of [forbidden, tooMany, timeout]) {
    const store = fakeStore();
    for (let i = 0; i < 3; i++) await preview(store, UID, respond);
    assert.equal(store.cache.has(NAVER_BLOCK_KEY), false, String(respond));
    assert.ok((store.counters.get([...store.counters.keys()].find((k) => k.startsWith("naver-list:fail:")) ?? "") ?? 0) <= 1, "전역 카운트는 많아야 1");
    // 회원 두 명이 더 실패해야 차단된다 (시간 초과·429만, 403은 세지 않는다)
    await preview(store, UID2, respond);
    await preview(store, UID3, respond);
    assert.equal(store.cache.has(NAVER_BLOCK_KEY), respond !== forbidden, String(respond));
  }
});

// ---------------------------------------------------------------- probe

const PROBE_SECRET = "s".repeat(40);

test("QA probe: 시크릿이 틀리면 네이버·저장소를 건드리지 않고 404, 로그에 시크릿·공유 ID가 없다", async () => {
  const store = fakeStore();
  const { fetch, calls } = fakeFetch([]);
  const lines: string[] = [];
  const res = await handleNaverListProbe(
    new Request("http://localhost/functions/v1/naver-list-probe", { method: "POST", headers: { "x-naver-list-probe-secret": PROBE_SECRET.slice(0, -1) + "t" }, body: "{}" }),
    { fetch, store, secret: PROBE_SECRET, probeId: SHARE_ID, log: (l) => lines.push(l), sleep: async () => {} },
  );
  assert.equal(res.status, 404);
  assert.equal(calls.length, 0);
  assert.equal(store.calls.length, 0);
  assert.equal(lines.length, 0);
});

test("QA probe: 실패 본문에 공유 ID·카카오 키가 있어도 로그에서 가린다", async () => {
  const store = fakeStore();
  const { fetch } = fakeFetch([listRoute(() => new Response(`blocked ${SHARE_ID} key=KAKAO_SECRET_KEY`, { status: 502 }))]);
  const lines: string[] = [];
  const res = await handleNaverListProbe(
    new Request("http://localhost/functions/v1/naver-list-probe", { method: "POST", headers: { "x-naver-list-probe-secret": PROBE_SECRET }, body: "{}" }),
    { fetch, store, secret: PROBE_SECRET, probeId: SHARE_ID, kakaoRestApiKey: "KAKAO_SECRET_KEY", log: (l) => lines.push(l), sleep: async () => {} },
  );
  assert.equal(res.status, 200);
  const all = lines.join("\n");
  assert.ok(!all.includes(SHARE_ID));
  assert.ok(!all.includes("KAKAO_SECRET_KEY"));
  assert.ok(!all.includes(PROBE_SECRET));
  assert.ok(store.cache.has(NAVER_BLOCK_KEY));
});
