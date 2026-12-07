// 네이버 지도 리스트 가져오기 보호 (설계 docs/product/naver-list-import.md 9절):
// 형식 변경 판정(fail-closed)·비율 경계·좌표 보충·자동 차단 카운트·사용자 오류는 세지 않기·스위치·상태 액션·매일 점검(probe).
// 네이버·카카오·Supabase는 가짜 fetch, 저장소는 메모리 가짜다. 픽스처는 만든 값이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NAVER_COORD_FILL_MAX, NAVER_RATIO_MIN_PLACES, NaverListError, fetchNaverList, fillCoordGaps, formatProblem, parseNaverList, readNaverList,
} from "../naverList.ts";
import {
  NAVER_BLOCK_KEY, NAVER_BLOCK_SECONDS, NAVER_FAIL_THRESHOLD, NAVER_UNAVAILABLE_MESSAGE, blockNaverList, isNaverListBlocked, naverAvailability,
  naverFailKey, naverFailUserKey, noteNaverOutage, unblockNaverList,
} from "../naverGuard.ts";
import { handlePlaces } from "../../places/handler.ts";
import type { PlacesDeps } from "../../places/handler.ts";
import { MIN_SECRET_LENGTH, handleNaverListProbe } from "../../naver-list-probe/handler.ts";
import type { NaverProbeDeps } from "../../naver-list-probe/handler.ts";
import type { SettingValues } from "../settings.ts";
import type { FetchLike } from "../types.ts";
import { fakeFetch, jsonResponse } from "./fake-fetch.ts";
import type { Route } from "./fake-fetch.ts";
import { fakeStore } from "./fake-store.ts";
import { SHARE_ID, bookmark, listBody } from "./naver-fixtures.ts";

const NOW = new Date("2026-12-07T01:10:00Z");
const signal = () => AbortSignal.timeout(5_000);
const silent = () => {};

/** place 항목 n개 중 앞 valid개는 좌표가 맞고 나머지는 좌표가 없다 */
function mixed(n: number, valid: number): Array<Record<string, unknown>> {
  return Array.from({ length: n }, (_, i) =>
    bookmark({ sid: String(100 + i), name: `가게${i}`, ...(i < valid ? { py: 37.5 + i * 0.001, px: 127.0 } : { py: null, px: null }) })
  );
}

const naverRoute = (body: unknown): Route => [/^https:\/\/pages\.map\.naver\.com\//, () => jsonResponse(body)];

// ---------------------------------------------------------------- 형식 변경 판정

test("형식 변경: bookmarkList가 배열이 아니거나 folder가 없으면 FORMAT_CHANGED (outage)", async () => {
  for (const body of [
    { folder: { name: "x" }, bookmarkList: { items: [] } },
    { bookmarkList: [bookmark()] },
    { folder: null, bookmarkList: [] },
    { folder: { name: "x" }, items: [bookmark()] },
  ]) {
    const { fetch } = fakeFetch([naverRoute(body)]);
    await assert.rejects(fetchNaverList(SHARE_ID, fetch, signal()), (e: unknown) => {
      assert.ok(e instanceof NaverListError);
      assert.equal(e.code, "FORMAT_CHANGED", JSON.stringify(body));
      assert.equal(e.outage, true);
      assert.match(e.detail, /shape keys=/);
      return true;
    });
  }
});

test("형식 변경 아님: 빈 리스트, 주소만 저장한 리스트", async () => {
  for (const items of [[], [bookmark({ type: "address", sid: undefined })]]) {
    const { fetch } = fakeFetch([naverRoute(listBody(items))]);
    const list = await fetchNaverList(SHARE_ID, fetch, signal());
    assert.equal(list.items.length, 0);
  }
});

test("형식 변경: 모르는 type이 절반을 넘으면 types, sid·이름·available이 모두 틀리면 작은 리스트도 fields", () => {
  const stats = (items: Array<Record<string, unknown>>) => parseNaverList(listBody(items))!.stats;
  assert.equal(formatProblem(stats([bookmark({ type: "PLACE" })])), "types");
  assert.equal(formatProblem(stats([bookmark({ type: "PLACE" }), bookmark({ type: "address", sid: undefined })])), null, "절반이면 통과");
  // 필드 이름이 바뀜 (sid → placeId, available 없음)
  assert.equal(formatProblem(stats([bookmark({ sid: undefined, placeId: "1" })])), "fields");
  assert.equal(formatProblem(stats([bookmark({ available: undefined }), bookmark({ available: "Y" })])), "fields");
  // 하나라도 맞으면 fields는 아니다 (영업 종료도 모양은 맞다)
  assert.equal(formatProblem(stats([bookmark({ sid: undefined }), bookmark({ available: false })])), null);
});

test("비율 경계: place 항목 5개 이상에서 처음 상태 유효 비율이 50% 미만이면 ratio, 50%면 통과", () => {
  const stats = (n: number, valid: number) => parseNaverList(listBody(mixed(n, valid)))!.stats;
  assert.equal(NAVER_RATIO_MIN_PLACES, 5);
  assert.equal(formatProblem(stats(10, 5)), null, "5/10 = 50%");
  assert.equal(formatProblem(stats(10, 4)), "ratio", "4/10");
  assert.equal(formatProblem(stats(5, 3)), null);
  assert.equal(formatProblem(stats(5, 2)), "ratio", "2/5");
  // 4곳 이하는 비율을 보지 않는다 (좌표가 빠진 작은 리스트를 막지 않게)
  assert.equal(formatProblem(stats(4, 0)), null);
  assert.equal(formatProblem(stats(1, 0)), null);
  // 좌표가 유한한 숫자면 한국 범위 밖(해외)이어도 유효로 센다 (해외 리스트는 형식 변경이 아니다)
  const abroad = (n: number) => Array.from({ length: n }, (_, i) => bookmark({ sid: String(300 + i), name: `abroad${i}`, py: 35.68, px: 139.76 }));
  assert.equal(formatProblem(parseNaverList(listBody(abroad(10)))!.stats), null, "도쿄 10곳");
  assert.equal(formatProblem(parseNaverList(listBody([...abroad(3), ...mixed(5, 0)]))!.stats), "ratio", "좌표 3/8");
  assert.equal(formatProblem(parseNaverList(listBody(Array.from({ length: 5 }, (_, i) => bookmark({ sid: String(i + 1), py: "abc", px: Infinity }))))!.stats), "ratio", "숫자가 아닌 좌표는 무효");
  // 영업 종료·주소 항목은 비율의 분모·분자에 그대로 들어간다 (모양만 본다)
  assert.equal(formatProblem(parseNaverList(listBody([...mixed(4, 4), ...Array.from({ length: 4 }, () => bookmark({ available: false, py: null }))]))!.stats), null);
});

test("fetchNaverList: 비율 미달은 FORMAT_CHANGED (detail에 수만, 값 없음)", async () => {
  const { fetch } = fakeFetch([naverRoute(listBody(mixed(10, 4)))]);
  await assert.rejects(fetchNaverList(SHARE_ID, fetch, signal()), (e: unknown) => {
    assert.ok(e instanceof NaverListError);
    assert.equal(e.code, "FORMAT_CHANGED");
    assert.equal(e.detail, "list HTTP 200 format=ratio entries=10 known=10 places=10 core=10 valid=4");
    return true;
  });
});

test("장애 분류: 429·502·시간 초과·리다이렉트·JSON 아님은 outage, 본문 없는 403·404·apiErrorCode·500은 사용자 쪽", async () => {
  const cases: Array<[() => Response, boolean]> = [
    // 본문 없는 403은 실제 비공개 리스트 응답을 확인하기 전까지 비공개·삭제로 본다 (한 회원의 비공개 리스트가 전원을 막지 않게)
    [() => new Response("<html>blocked</html>", { status: 403 }), false],
    [() => new Response("slow down", { status: 429 }), true],
    [() => new Response("bad gateway", { status: 502 }), true],
    [() => { throw new DOMException("timeout", "TimeoutError"); }, true],
    [() => new Response(null, { status: 302, headers: { location: "https://nid.naver.com/login" } }), true],
    [() => new Response("<html>로그인</html>", { status: 200 }), true],
    [() => new Response("not found", { status: 404 }), false],
    [() => jsonResponse({ statusCode: "403", apiErrorCode: 1603 }, 403), false],
    [() => jsonResponse({ statusCode: "200", apiErrorCode: 1603 }), false],
    [() => new Response("oops", { status: 500 }), false],
  ];
  for (const [respond, outage] of cases) {
    const { fetch } = fakeFetch([[/pages\.map\.naver\.com/, respond]]);
    await assert.rejects(fetchNaverList(SHARE_ID, fetch, signal()), (e: unknown) => {
      assert.ok(e instanceof NaverListError);
      assert.equal(e.outage, outage, e.detail);
      return true;
    });
  }
});

// ---------------------------------------------------------------- 좌표 보충

const KAKAO_KEY = "KAKAO_TEST_KEY";
function kakaoDoc(name: string, lat: number, lng: number, address = "서울 성동구 테스트로 1") {
  return { place_name: name, x: String(lng), y: String(lat), road_address_name: address, address_name: address, category_name: "음식점 > 한식" };
}
/** query의 첫 낱말(가게 이름)이 같은 결과를 돌려주는 카카오 */
function kakaoRoute(opts: { lat?: number; lng?: number; fail?: boolean } = {}): Route {
  return [/^https:\/\/dapi\.kakao\.com\/v2\/local\/search\/keyword\.json/, (url) => {
    if (opts.fail) return jsonResponse({ message: "quota" }, 429);
    const q = new URL(url).searchParams.get("query") ?? "";
    const name = q.split(" ")[0];
    return jsonResponse({ documents: [kakaoDoc(name, opts.lat ?? 37.55, opts.lng ?? 127.04)] });
  }];
}

test("fillCoordGaps: 좌표만 빠진 곳을 카카오로 채우고 리스트 순서를 지킨다, 해외 좌표는 보충하지 않는다, 형식 수는 그대로", async () => {
  const parsed = parseNaverList(listBody([
    bookmark({ sid: "1", name: "앞집" }),
    bookmark({ sid: "2", name: "빈좌표", py: null, px: null }),
    bookmark({ sid: "3", name: "뒷집" }),
    bookmark({ sid: "4", name: "범위밖", py: 35.68, px: 139.76 }),
    bookmark({ sid: "5", name: "닫은곳", available: false, py: null }),
  ]))!;
  assert.deepEqual(parsed.gaps.map((g) => g.sid), ["2"]);
  const { fetch, calls } = fakeFetch([kakaoRoute()]);
  const r = await fillCoordGaps(parsed, { apiKey: KAKAO_KEY, fetch });
  assert.equal(r.filled, 1);
  assert.deepEqual(r.list.items.map((i) => i.sid), ["1", "2", "3"]);
  assert.equal(r.list.items[1].lat, 37.55);
  assert.equal(r.list.skipped, 2, "범위 밖과 닫은 곳");
  assert.deepEqual(r.list.gaps, []);
  assert.deepEqual(r.list.stats, parsed.stats, "보충으로 형식 수를 바꾸지 않는다");
  assert.equal(calls.length, 1);
  assert.equal((calls[0].init?.headers as Record<string, string>).Authorization, `KakaoAK ${KAKAO_KEY}`);
  assert.ok(!calls[0].url.includes(KAKAO_KEY), "키는 URL에 없다");
});

test("fillCoordGaps: 못 찾거나 한국 밖이거나 실패하면 빼고, 키가 없으면 부르지 않는다", async () => {
  const parsed = parseNaverList(listBody([bookmark({ sid: "1", name: "빈좌표", py: null, px: null })]))!;
  for (const route of [kakaoRoute({ lat: 35.68, lng: 139.76 }), kakaoRoute({ fail: true }), [/kakao/, () => jsonResponse({ documents: [] })] as Route]) {
    const { fetch } = fakeFetch([route]);
    const r = await fillCoordGaps(parsed, { apiKey: KAKAO_KEY, fetch });
    assert.equal(r.list.items.length, 0);
    assert.equal(r.list.skipped, 1);
  }
  const { fetch, calls } = fakeFetch([]);
  const r = await fillCoordGaps(parsed, { apiKey: undefined, fetch });
  assert.equal(calls.length, 0);
  assert.equal(r.list.skipped, 1);
});

test("fillCoordGaps: 한 번에 20곳까지만 찾는다, 시간이 다 되면 끝난 것만 쓴다", async () => {
  // 비율 검사를 넘도록 좌표 있는 곳 30 + 빈 곳 25
  const parsed = parseNaverList(listBody([...mixed(30, 30), ...Array.from({ length: 25 }, (_, i) => bookmark({ sid: String(900 + i), name: `빈곳${i}`, py: null, px: null }))]))!;
  const { fetch, calls } = fakeFetch([kakaoRoute()]);
  const r = await fillCoordGaps(parsed, { apiKey: KAKAO_KEY, fetch });
  assert.equal(NAVER_COORD_FILL_MAX, 20);
  assert.equal(calls.length, 20);
  assert.equal(r.filled, 20);
  assert.equal(r.list.skipped, 5);

  const slow: Route = [/kakao/, (_u, init) => new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))];
  const s = await fillCoordGaps(parseNaverList(listBody([bookmark({ py: null })]))!, { apiKey: KAKAO_KEY, fetch: fakeFetch([slow]).fetch, timeoutMs: 30 });
  assert.equal(s.timedOut, true);
  assert.equal(s.list.items.length, 0);
});

test("readNaverList: 보충할 수 있어도 처음 상태 비율이 낮으면 형식 변경 (카카오를 부르지 않는다)", async () => {
  const { fetch, calls } = fakeFetch([naverRoute(listBody(mixed(10, 3))), kakaoRoute()]);
  await assert.rejects(readNaverList(SHARE_ID, { fetch, signal: signal(), kakaoApiKey: KAKAO_KEY }), (e: unknown) => e instanceof NaverListError && e.code === "FORMAT_CHANGED");
  assert.equal(calls.filter((c) => c.url.includes("kakao")).length, 0);
});

// ---------------------------------------------------------------- 자동 차단

const U1 = "aaaaaaaa-0000-4000-8000-000000000001";
const U2 = "aaaaaaaa-0000-4000-8000-000000000002";
const U3 = "aaaaaaaa-0000-4000-8000-000000000003";

test("noteNaverOutage: 같은 10분 창에서 서로 다른 회원 3명째에 6시간 차단, 다른 창은 따로 센다", async () => {
  const store = fakeStore();
  assert.equal(NAVER_FAIL_THRESHOLD, 3);
  assert.equal(await noteNaverOutage(store, NOW, silent, U1), false);
  assert.equal(await noteNaverOutage(store, NOW, silent, U2), false);
  assert.equal(await isNaverListBlocked(store, NOW, silent), false);
  // 다음 창의 1번째는 차단하지 않는다
  const next = new Date(NOW.getTime() + 10 * 60 * 1000);
  assert.notEqual(naverFailKey(next), naverFailKey(NOW));
  assert.equal(await noteNaverOutage(store, next, silent, U3), false);
  assert.equal(await noteNaverOutage(store, NOW, silent, U3), true);
  assert.equal(await isNaverListBlocked(store, NOW, silent), true);
  const entry = store.cache.get(NAVER_BLOCK_KEY)!;
  assert.equal(entry.platform, "naver_list");
  assert.equal(entry.expiresAt.getTime(), NOW.getTime() + NAVER_BLOCK_SECONDS * 1000);
  assert.equal(NAVER_BLOCK_SECONDS, 6 * 3600);
  assert.equal(await isNaverListBlocked(store, new Date(entry.expiresAt.getTime() + 1), silent), false, "6시간 뒤 풀린다");
});

test("noteNaverOutage: 같은 회원은 한 창에서 한 번만 센다 (다음 창에서는 다시 센다)", async () => {
  const store = fakeStore();
  const lines: string[] = [];
  for (let i = 0; i < 5; i++) assert.equal(await noteNaverOutage(store, NOW, (l) => lines.push(l), U1), false);
  assert.equal(store.counters.get(naverFailKey(NOW)), 1);
  assert.equal(store.counters.get(naverFailUserKey(U1, NOW)), 1);
  assert.ok(lines.some((l) => l === "[naver-guard] fail_count=dup"));
  assert.ok(!lines.join("\n").includes(U1), "회원 id는 로그에 남기지 않는다");
  assert.equal(await isNaverListBlocked(store, NOW, silent), false);
  const next = new Date(NOW.getTime() + 10 * 60 * 1000);
  assert.equal(await noteNaverOutage(store, next, silent, U1), false);
  assert.equal(store.counters.get(naverFailKey(next)), 1);
  // 같은 창에서 회원 2명이 더 실패해야 차단
  assert.equal(await noteNaverOutage(store, NOW, silent, U2), false);
  assert.equal(await noteNaverOutage(store, NOW, silent, U2), false);
  assert.equal(await noteNaverOutage(store, NOW, silent, U3), true);
  // 회원 키는 전역 카운터 접두사(naver-list:fail:)와 겹치지 않는다
  assert.ok(!naverFailUserKey(U1, NOW).startsWith("naver-list:fail:"));
});

test("자동 차단: 저장소가 없거나 오류면 막지 않는다 (fail-open)", async () => {
  const store = fakeStore();
  store.failWith = new Error("db down");
  const lines: string[] = [];
  assert.equal(await noteNaverOutage(store, NOW, (l) => lines.push(l), U1), false);
  assert.equal(await isNaverListBlocked(store, NOW, (l) => lines.push(l)), false);
  assert.equal(await isNaverListBlocked(null, NOW, silent), false);
  assert.equal(await noteNaverOutage(null, NOW, silent, U1), false);
  assert.ok(lines.some((l) => l.startsWith("[naver-guard] fail_count=error")));
});

test("unblockNaverList: 만료 시각을 지금으로 바꿔 푼다", async () => {
  const store = fakeStore();
  await blockNaverList(store, "probe", NOW, silent);
  assert.equal(await isNaverListBlocked(store, NOW, silent), true);
  await unblockNaverList(store, NOW, silent);
  assert.equal(await isNaverListBlocked(store, NOW, silent), false);
});

test("naverAvailability: 스위치 0이면 off, 차단이면 blocked, 설정을 못 읽으면 켜짐", async () => {
  const settings = (v: SettingValues) => ({ get: async () => v });
  const store = fakeStore();
  assert.deepEqual(await naverAvailability({ store, settings: settings({}) }, NOW, silent), { enabled: true });
  assert.deepEqual(await naverAvailability({ store, settings: settings({ "naver_list.enabled": 0 }) }, NOW, silent), { enabled: false, reason: "off" });
  assert.deepEqual(await naverAvailability({ store, settings: { get: async () => { throw new Error("x"); } } }, NOW, silent), { enabled: true });
  await blockNaverList(store, "failures", NOW, silent);
  assert.deepEqual(await naverAvailability({ store, settings: settings({}) }, NOW, silent), { enabled: false, reason: "blocked" });
});

// ---------------------------------------------------------------- places 핸들러

const UID = "11111111-2222-4333-8444-555555555555";
const SUPABASE_URL = "https://proj.supabase.co";
const ANON = "sb_publishable_ANON";
const MAP_URL = `https://map.naver.com/v5/favorite/myPlace/folder/${SHARE_ID}`;
const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const tokenFor = (sub: string) => `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ sub, role: "authenticated" }))}.c2ln`;
const TOKEN = tokenFor(UID);
const authOk: Route = [/\/auth\/v1\/user$/, () => jsonResponse({ id: UID })];
const savedOk: Route = [/\/rest\/v1\/places\?/, () => jsonResponse([])];
const postOk: Route = [/\/rest\/v1\/posts\?/, () => jsonResponse([])];

function deps(fetch: FetchLike, overrides: Partial<PlacesDeps> = {}) {
  const lines: string[] = [];
  const d: PlacesDeps = { fetch, supabaseUrl: SUPABASE_URL, supabaseAnonKey: ANON, log: (l) => lines.push(l), now: () => NOW, ...overrides };
  return { d, lines };
}
function req(body: unknown, token: string | null = TOKEN, raw?: string): Request {
  const headers: Record<string, string> = { "content-type": "application/json", apikey: ANON };
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request("http://localhost/functions/v1/places", { method: "POST", headers, body: raw ?? JSON.stringify(body) });
}
async function expectError(res: Response, status: number, code: string) {
  assert.equal(res.status, status);
  const body = await res.json();
  assert.equal(body.error.code, code);
  return body;
}
const naverCalls = (calls: Array<{ url: string }>) => calls.filter((c) => /naver\.(me|com)/.test(c.url)).length;

test("형식 변경이면 503 NAVER_LIST_UNAVAILABLE (계약 문구), 저장하지 않고 세부 원인은 로그에만", async () => {
  const store = fakeStore();
  const { fetch, calls } = fakeFetch([authOk, savedOk, postOk, naverRoute(listBody(mixed(10, 2)))]);
  const { d, lines } = deps(fetch, { store });
  const body = await expectError(await handlePlaces(req({ action: "naver-list-import", url: MAP_URL }), d), 503, "NAVER_LIST_UNAVAILABLE");
  assert.equal(body.error.message, "지금은 네이버 리스트를 가져올 수 없어요. 잠시 뒤 다시 해 주세요.");
  assert.equal(body.error.message, NAVER_UNAVAILABLE_MESSAGE);
  assert.equal(calls.filter((c) => c.url.includes("/rpc/")).length, 0, "저장 RPC를 부르지 않는다");
  assert.ok(lines.some((l) => l.startsWith("[places] error=NAVER_LIST_UNAVAILABLE") && l.includes("format=ratio")));
  assert.ok(!lines.join("\n").includes(SHARE_ID));
  assert.equal(store.counters.get(naverFailKey(NOW)), 1, "형식 변경도 센다");
});

test("네이버 장애·형식 변경을 10분에 서로 다른 회원 3명이 겪으면 자동 차단, 그 뒤는 네이버를 부르지 않고 한도도 쓰지 않는다", async () => {
  const store = fakeStore();
  const routes: Route[] = [
    [/pages\.map\.naver\.com/, () => new Response("bad gateway", { status: 502 })],
    [/pages\.map\.naver\.com/, () => new Response("slow down", { status: 429 })],
    naverRoute({ folder: {}, bookmarkList: "x" }),
  ];
  const expected: Array<[number, string]> = [[502, "NAVER_FAILED"], [502, "NAVER_FAILED"], [503, "NAVER_LIST_UNAVAILABLE"]];
  for (let i = 0; i < 3; i++) {
    const uid = [UID, U2, U3][i];
    const { fetch } = fakeFetch([[/\/auth\/v1\/user$/, () => jsonResponse({ id: uid })], savedOk, postOk, routes[i]]);
    await expectError(await handlePlaces(req({ action: "naver-list-preview", url: MAP_URL }, tokenFor(uid)), deps(fetch, { store }).d), ...expected[i]);
  }
  assert.equal(await isNaverListBlocked(store, NOW, silent), true);
  const quotaBefore = store.calls.filter((c) => c.startsWith("quota places-naver")).length;
  const { fetch, calls } = fakeFetch([authOk, savedOk, postOk, naverRoute(listBody([bookmark()]))]);
  const { d, lines } = deps(fetch, { store });
  await expectError(await handlePlaces(req({ action: "naver-list-preview", url: MAP_URL }), d), 503, "NAVER_LIST_UNAVAILABLE");
  assert.equal(naverCalls(calls), 0);
  assert.equal(store.calls.filter((c) => c.startsWith("quota places-naver")).length, quotaBefore);
  assert.ok(lines.some((l) => l.includes("naver_list blocked")));
});

test("사용자 쪽 오류(링크·비공개·없는 리스트·리스트 아닌 naver.me)는 몇 번이 나도 세지 않는다", async () => {
  const store = fakeStore();
  const cases: Array<[Route, string, string]> = [
    [[/pages\.map\.naver\.com/, () => jsonResponse({ statusCode: "400", apiErrorCode: 1603 }, 400)], MAP_URL, "LIST_UNAVAILABLE"],
    [[/pages\.map\.naver\.com/, () => new Response("nf", { status: 404 })], MAP_URL, "LIST_UNAVAILABLE"],
    [[/pages\.map\.naver\.com/, () => new Response("oops", { status: 500 })], MAP_URL, "LIST_UNAVAILABLE"],
    [[/pages\.map\.naver\.com/, () => new Response("<html>Forbidden</html>", { status: 403 })], MAP_URL, "LIST_UNAVAILABLE"],
    [[/^https:\/\/naver\.me\//, () => new Response(null, { status: 302, headers: { location: "https://map.naver.com/p/entry/place/1" } })], "https://naver.me/Ab12Cd", "NOT_A_LIST"],
    [[/^https:\/\/naver\.me\//, () => new Response("nf", { status: 404 })], "https://naver.me/Ab12Cd", "LIST_UNAVAILABLE"],
  ];
  for (let round = 0; round < 2; round++) {
    for (const [route, url, code] of cases) {
      const { fetch } = fakeFetch([authOk, savedOk, postOk, route]);
      // 회원 한도(시간 10번)에 걸리지 않게 넉넉히 둔다
      const res = await handlePlaces(req({ action: "naver-list-preview", url }), deps(fetch, { store, naverLimits: { perHour: 100, perDay: 100 } }).d);
      assert.equal((await res.json()).error.code, code);
    }
  }
  // 잘못된 링크 형식도 세지 않는다
  await handlePlaces(req({ action: "naver-list-preview", url: "https://example.com" }), deps(fakeFetch([authOk]).fetch, { store }).d);
  assert.equal(store.counters.get(naverFailKey(NOW)) ?? 0, 0);
  assert.equal(await isNaverListBlocked(store, NOW, silent), false);
});

test("스위치가 0이면 preview·import는 503 NAVER_LIST_UNAVAILABLE, 네이버를 부르지 않는다", async () => {
  for (const action of ["naver-list-preview", "naver-list-import"]) {
    const store = fakeStore();
    const { fetch, calls } = fakeFetch([authOk, savedOk, postOk, naverRoute(listBody([bookmark()]))]);
    const { d, lines } = deps(fetch, { store, settings: { get: async () => ({ "naver_list.enabled": 0 }) } });
    await expectError(await handlePlaces(req({ action, url: MAP_URL }), d), 503, "NAVER_LIST_UNAVAILABLE");
    assert.equal(naverCalls(calls), 0);
    assert.ok(lines.some((l) => l.includes("naver_list off")));
    assert.equal(store.calls.filter((c) => c.startsWith("quota")).length, 0);
  }
});

test("가져오기: 좌표만 빠진 곳은 카카오로 채워 저장한다 (places의 카카오 키)", async () => {
  let sent: Array<Record<string, unknown>> = [];
  const rpc: Route = [/\/rpc\/import_naver_list$/, (_u, init) => {
    sent = JSON.parse(String(init?.body)).p_places;
    return jsonResponse({ post_id: "aaaaaaaa-2222-4333-8444-555555555555", added: sent.length, already_saved: 0, truncated: 0 });
  }];
  const list = listBody([...mixed(6, 6), bookmark({ sid: "77", name: "보충집", py: null, px: null })]);
  const { fetch } = fakeFetch([authOk, savedOk, postOk, naverRoute(list), kakaoRoute(), rpc]);
  const { d, lines } = deps(fetch, { kakaoRestApiKey: KAKAO_KEY });
  const res = await handlePlaces(req({ action: "naver-list-import", url: MAP_URL }), d);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.added, 7);
  assert.equal(body.skipped, 0);
  const filled = sent.find((p) => p.sid === "77");
  assert.equal(filled?.lat, 37.55);
  assert.ok(lines.some((l) => l.includes("coords=1/1")));
  assert.ok(!lines.join("\n").includes(KAKAO_KEY));
});

test("naver-list-status: 로그인 없이(apikey만) { ok: true, enabled }, 네이버를 부르지 않는다", async () => {
  const store = fakeStore();
  const { fetch, calls } = fakeFetch([]);
  const res = await handlePlaces(req({ action: "naver-list-status" }, null), deps(fetch, { store }).d);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, enabled: true });
  assert.equal(calls.length, 0, "auth·네이버 호출 없음");
  // 사용자 토큰이 있어도 같다 (토큰을 확인하지 않는다)
  const withToken = await handlePlaces(req({ action: "naver-list-status" }), deps(fetch, { store }).d);
  assert.deepEqual(await withToken.json(), { ok: true, enabled: true });
  assert.equal(calls.length, 0);
  // 저장소·설정이 없어도 켜짐
  assert.deepEqual(await (await handlePlaces(req({ action: "naver-list-status" }, null), deps(fetch).d)).json(), { ok: true, enabled: true });
});

test("naver-list-status: 스위치 0이거나 자동 차단이면 false", async () => {
  const { fetch } = fakeFetch([]);
  const off = await handlePlaces(req({ action: "naver-list-status" }, null), deps(fetch, { settings: { get: async () => ({ "naver_list.enabled": 0 }) } }).d);
  assert.deepEqual(await off.json(), { ok: true, enabled: false });
  const store = fakeStore();
  await blockNaverList(store, "failures", NOW, silent);
  const blocked = await handlePlaces(req({ action: "naver-list-status" }, null), deps(fetch, { store }).d);
  assert.deepEqual(await blocked.json(), { ok: true, enabled: false });
});

test("naver-list-status: 차단 여부는 인스턴스에 30초 기억한다 (로그인 없는 호출의 DB 읽기를 줄인다)", async () => {
  const store = fakeStore();
  const { fetch } = fakeFetch([]);
  const at = (ms: number) => deps(fetch, { store, now: () => new Date(NOW.getTime() + ms) }).d;
  await handlePlaces(req({ action: "naver-list-status" }, null), at(0));
  await handlePlaces(req({ action: "naver-list-status" }, null), at(10_000));
  assert.equal(store.calls.filter((c) => c === `get ${NAVER_BLOCK_KEY}`).length, 1);
  await handlePlaces(req({ action: "naver-list-status" }, null), at(31_000));
  assert.equal(store.calls.filter((c) => c === `get ${NAVER_BLOCK_KEY}`).length, 2);
});

test("다른 액션의 인증 규칙은 그대로: 토큰 없으면 AUTH_REQUIRED, 본문 오류도 인증 뒤에 낸다", async () => {
  const { fetch } = fakeFetch([authOk]);
  for (const action of ["naver-list-preview", "naver-list-import", "search", "nearby"]) {
    await expectError(await handlePlaces(req({ action, url: MAP_URL }, null), deps(fetch).d), 401, "AUTH_REQUIRED");
  }
  // 토큰 없이 깨진 본문을 보내면 예전처럼 AUTH_REQUIRED
  await expectError(await handlePlaces(req(null, null, "{oops"), deps(fetch).d), 401, "AUTH_REQUIRED");
  await expectError(await handlePlaces(req(null, TOKEN, "{oops"), deps(fetch).d), 400, "BAD_REQUEST");
  await expectError(await handlePlaces(req(["naver-list-status"], TOKEN), deps(fetch).d), 400, "BAD_REQUEST");
});

// ---------------------------------------------------------------- 매일 점검 (naver-list-probe)

const PROBE_SECRET = "p".repeat(MIN_SECRET_LENGTH);
function probeReq(secret: string | null = PROBE_SECRET, method = "POST"): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (secret !== null) headers["x-naver-list-probe-secret"] = secret;
  return new Request("http://localhost/functions/v1/naver-list-probe", { method, headers, ...(method === "POST" ? { body: "{}" } : {}) });
}
function probeDeps(fetch: FetchLike, overrides: Partial<NaverProbeDeps> = {}) {
  const lines: string[] = [];
  const d: NaverProbeDeps = {
    fetch, store: fakeStore(), secret: PROBE_SECRET, probeId: SHARE_ID.toUpperCase(), log: (l) => lines.push(l), now: () => NOW, sleep: async () => {}, ...overrides,
  };
  return { d, lines };
}

test("probe: 시크릿이 없거나 짧거나 다르거나 POST가 아니면 404, 네이버를 부르지 않는다", async () => {
  const { fetch, calls } = fakeFetch([naverRoute(listBody([bookmark()]))]);
  const cases: Array<[Request, Partial<NaverProbeDeps>]> = [
    [probeReq(null), {}],
    [probeReq("wrong-secret-wrong-secret-wrong-secret"), {}],
    [probeReq(PROBE_SECRET + "x"), {}],
    [probeReq(PROBE_SECRET, "GET"), {}],
    [probeReq(PROBE_SECRET), { secret: undefined }],
    [probeReq("short"), { secret: "short" }],
  ];
  for (const [r, o] of cases) {
    const res = await handleNaverListProbe(r, probeDeps(fetch, o).d);
    assert.equal(res.status, 404);
  }
  assert.equal(calls.length, 0);
});

test("probe: 성공하면 자동 차단을 풀고 수만 남긴다 (저장하지 않는다)", async () => {
  const store = fakeStore();
  await blockNaverList(store, "failures", NOW, silent);
  const { fetch, calls } = fakeFetch([naverRoute(listBody(mixed(6, 6)))]);
  const { d, lines } = probeDeps(fetch, { store });
  const res = await handleNaverListProbe(probeReq(), d);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, result: "ok", total: 6, importable: 6, blocked: false });
  assert.equal(await isNaverListBlocked(store, NOW, silent), false);
  assert.equal(calls[0].url.includes(SHARE_ID), true, "공유 ID는 소문자로 맞춘다");
  assert.equal(calls.filter((c) => c.url.includes("/rest/") || c.url.includes("/rpc/")).length, 0);
  assert.ok(lines.some((l) => l.startsWith("[naver-probe] result=ok tries=1 total=6 importable=6")));
  assert.ok(!lines.join("\n").includes(SHARE_ID));
});

test("probe: 실패하면 한 번 더 읽고, 그래도 실패면 자동 차단 (형식 변경·장애·빈 리스트)", async () => {
  const fails: Route[] = [
    naverRoute(listBody(mixed(10, 1))),
    [/pages\.map\.naver\.com/, () => new Response("down", { status: 503 })],
    naverRoute(listBody([])),
    [/pages\.map\.naver\.com/, () => jsonResponse({ statusCode: "400", apiErrorCode: 1603 }, 400)],
  ];
  const codes = ["FORMAT_CHANGED", "NAVER_FAILED", "EMPTY", "LIST_UNAVAILABLE"];
  for (let i = 0; i < fails.length; i++) {
    const store = fakeStore();
    const { fetch, calls } = fakeFetch([fails[i]]);
    const { d, lines } = probeDeps(fetch, { store });
    const res = await handleNaverListProbe(probeReq(), d);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: false, result: "failed", code: codes[i], blocked: true });
    assert.equal(calls.length, 2, "한 번 더 읽는다");
    assert.equal(await isNaverListBlocked(store, NOW, silent), true);
    assert.ok(lines.some((l) => l.startsWith(`[naver-probe] result=failed tries=2 code=${codes[i]} block=set`)));
    assert.ok(!lines.join("\n").includes(SHARE_ID));
  }
});

test("probe: 두 번째에 성공하면 차단하지 않는다", async () => {
  let n = 0;
  const store = fakeStore();
  const { fetch } = fakeFetch([[/pages\.map\.naver\.com/, () => (++n === 1 ? new Response("down", { status: 502 }) : jsonResponse(listBody([bookmark()])))]]);
  const res = await handleNaverListProbe(probeReq(), probeDeps(fetch, { store }).d);
  assert.equal((await res.json()).ok, true);
  assert.equal(await isNaverListBlocked(store, NOW, silent), false);
});

test("probe: 점검 ID가 없거나 형식이 다르면 503 config, 차단하지 않는다", async () => {
  for (const probeId of [undefined, "", "not-a-share-id"]) {
    const store = fakeStore();
    const { fetch, calls } = fakeFetch([]);
    const res = await handleNaverListProbe(probeReq(), probeDeps(fetch, { store, probeId }).d);
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { ok: false, result: "config" });
    assert.equal(calls.length, 0);
    assert.equal(store.cache.size, 0);
  }
});

test("probe: 스위치는 건드리지 않는다 (설정을 읽거나 쓰지 않는다)", async () => {
  const { fetch } = fakeFetch([naverRoute(listBody([bookmark()]))]);
  const store = fakeStore();
  await handleNaverListProbe(probeReq(), probeDeps(fetch, { store }).d);
  assert.ok(store.calls.every((c) => c.endsWith(NAVER_BLOCK_KEY)), store.calls.join(","));
});
