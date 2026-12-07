// places 함수의 네이버 지도 리스트 가져오기 (계약 "네이버 지도 리스트 가져오기"): 미리보기·가져오기 응답, 오류 코드, 한도, 증거, 로그 노출.
// 네이버·Supabase는 가짜 fetch다. 픽스처는 만든 값이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NAVER_LIST_LIMIT_SQLSTATE, NAVER_SAVED_PAGE_ROWS, handlePlaces, parseImportResult } from "../../places/handler.ts";
import type { PlacesDeps } from "../../places/handler.ts";
import type { NaverEvidenceSink } from "../naverList.ts";
import type { FetchLike } from "../types.ts";
import { fakeFetch, jsonResponse } from "./fake-fetch.ts";
import type { Route } from "./fake-fetch.ts";
import { fakeStore } from "./fake-store.ts";
import { SHARE_ID, bookmark, listBody } from "./naver-fixtures.ts";

const UID = "11111111-2222-4333-8444-555555555555";
const POST_ID = "aaaaaaaa-2222-4333-8444-555555555555";
const SUPABASE_URL = "https://proj.supabase.co";
const ANON = "sb_publishable_ANON";
const SHORT = "https://naver.me/Zz9TestCode";
const MAP_URL = `https://map.naver.com/v5/favorite/myPlace/folder/${SHARE_ID}`;

function b64url(s: string): string {
  return Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const TOKEN = `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ sub: UID, role: "authenticated" }))}.c2ln`;

const authOk: Route = [/\/auth\/v1\/user$/, () => jsonResponse({ id: UID })];
const shortOk: Route = [/^https:\/\/naver\.me\//, () => new Response(null, { status: 307, headers: { location: MAP_URL } })];

const LIST = listBody([
  bookmark({ sid: "101", name: "테스트 국밥", py: 37.5445, px: 127.0557 }),
  bookmark({ sid: "102", name: "테스트 카페", py: 37.5470, px: 127.0470, mcidName: "카페" }),
  bookmark({ sid: "103", name: "닫은 가게", available: false }),
  bookmark({ type: "address", sid: undefined, name: "집 주소" }),
  bookmark({ sid: "101", name: "테스트 국밥" }),
  bookmark({ sid: "104", name: "이미 저장한 곳", py: 37.5300, px: 127.0300 }),
]);
const listOk = (body: unknown = LIST): Route => [/^https:\/\/pages\.map\.naver\.com\//, () => jsonResponse(body)];

/** 내 장소 (이미 저장한 104, 이 리스트 게시물에 1곳) */
const SAVED_ROWS = [
  { post_id: POST_ID, naver_place_id: "104", place_name: "이미 저장한 곳", lat: 37.53, lng: 127.03 },
  { post_id: "bbbbbbbb-2222-4333-8444-555555555555", naver_place_id: null, place_name: "다른 가게", lat: null, lng: null },
];
const savedOk = (rows: unknown[] = SAVED_ROWS): Route => [/\/rest\/v1\/places\?/, () => jsonResponse(rows)];
const postOk = (rows: unknown[] = [{ id: POST_ID }]): Route => [/\/rest\/v1\/posts\?/, () => jsonResponse(rows)];
const rpcOk = (o: Record<string, unknown> = {}): Route => [
  /\/rest\/v1\/rpc\/import_naver_list$/,
  (_u, init) => {
    const body = JSON.parse(String(init?.body));
    return jsonResponse({ post_id: POST_ID, added: body.p_places.length, already_saved: 0, truncated: 0, ...o });
  },
];

function deps(fetch: FetchLike, overrides: Partial<PlacesDeps> = {}) {
  const lines: string[] = [];
  const d: PlacesDeps = {
    fetch,
    supabaseUrl: SUPABASE_URL,
    supabaseAnonKey: ANON,
    log: (l) => lines.push(l),
    now: () => new Date("2026-12-06T01:10:00Z"),
    ...overrides,
  };
  return { d, lines };
}

function req(body: unknown, token: string | null = TOKEN): Request {
  const headers: Record<string, string> = { "content-type": "application/json", apikey: ANON };
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request("http://localhost/functions/v1/places", { method: "POST", headers, body: JSON.stringify(body) });
}

async function expectError(res: Response, status: number, code: string) {
  assert.equal(res.status, status);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.error.code, code);
  return body;
}

/** 로그에 링크·공유 ID·짧은 링크 코드·리스트 이름·주인 정보·장소 이름이 없다 */
function assertCleanLogs(lines: string[]) {
  const all = lines.join("\n");
  for (const secret of [SHARE_ID, "Zz9TestCode", SHORT, "공개 - 테스트 맛집", "test****", "ENCRYPTED", "테스트 국밥", "테스트 카페", "이미 저장한 곳", TOKEN, ANON]) {
    assert.ok(!all.includes(secret), `로그에 ${secret}`);
  }
}

// ---------------------------------------------------------------- 미리보기

test("naver-list-preview: naver.me → 리스트 이름과 수", async () => {
  const { fetch, calls } = fakeFetch([authOk, shortOk, listOk(), savedOk(), postOk()]);
  const { d, lines } = deps(fetch);
  const res = await handlePlaces(req({ action: "naver-list-preview", url: ` ${SHORT} ` }), d);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    ok: true,
    list: { name: "공개 - 테스트 맛집", total: 6, importable: 2, already_saved: 1, skipped: 3 },
  });
  const short = calls.find((c) => c.url.startsWith("https://naver.me/"));
  assert.equal(short?.init?.redirect, "manual");
  assert.equal(calls.filter((c) => c.url.includes("/rpc/")).length, 0, "미리보기는 저장하지 않는다");
  const saved = calls.find((c) => c.url.includes("/rest/v1/places?"));
  const params = new URL(saved!.url).searchParams;
  assert.equal(params.get("user_id"), `eq.${UID}`);
  assert.equal(params.get("limit"), String(NAVER_SAVED_PAGE_ROWS));
  const post = calls.find((c) => c.url.includes("/rest/v1/posts?"));
  assert.equal(new URL(post!.url).searchParams.get("post_key"), `eq.naver_list:${SHARE_ID}`);
  assert.ok(lines.some((l) => l.includes("naver preview link=short total=6 skipped=3")));
  assertCleanLogs(lines);
});

test("naver-list-preview: map.naver.com 링크는 naver.me를 부르지 않는다", async () => {
  const { fetch, calls } = fakeFetch([authOk, listOk(), savedOk([]), postOk([])]);
  const { d } = deps(fetch);
  const res = await handlePlaces(req({ action: "naver-list-preview", url: MAP_URL }), d);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).list.importable, 3);
  assert.equal(calls.filter((c) => c.url.includes("naver.me")).length, 0);
});

test("naver-list-preview: 상한 적용 뒤 수 (게시물에 이미 499곳이면 1곳)", async () => {
  const rows = Array.from({ length: 499 }, (_, i) => ({ post_id: POST_ID, naver_place_id: String(9000 + i), place_name: `p${i}`, lat: null, lng: null }));
  const { fetch } = fakeFetch([authOk, listOk(), savedOk(rows), postOk()]);
  const { d } = deps(fetch);
  const body = await (await handlePlaces(req({ action: "naver-list-preview", url: MAP_URL }), d)).json();
  assert.deepEqual(body.list, { name: "공개 - 테스트 맛집", total: 6, importable: 1, already_saved: 0, skipped: 3 });
});

test("naver-list-preview: 내 장소가 1,000곳을 넘으면 다음 쪽도 읽는다", async () => {
  const page = (n: number, from: number) => Array.from({ length: n }, (_, i) => ({ post_id: "x", naver_place_id: String(from + i), place_name: `p${i}`, lat: null, lng: null }));
  const { fetch, calls } = fakeFetch([
    authOk, listOk(), postOk([]),
    [/\/rest\/v1\/places\?/, (u) => jsonResponse(new URL(u).searchParams.get("offset") === "0" ? page(1000, 5000) : page(3, 101))],
  ]);
  const { d, lines } = deps(fetch);
  const body = await (await handlePlaces(req({ action: "naver-list-preview", url: MAP_URL }), d)).json();
  assert.deepEqual(calls.filter((c) => c.url.includes("/rest/v1/places?")).map((c) => new URL(c.url).searchParams.get("offset")), ["0", "1000"]);
  assert.equal(body.list.already_saved, 2, "두 번째 쪽의 101·102");
  assert.ok(lines.some((l) => l.includes("saved_rows=1003 ")));
});

// ---------------------------------------------------------------- 가져오기

test("naver-list-import: 증거 → RPC, 응답 수 합치기", async () => {
  const order: string[] = [];
  const evidence: NaverEvidenceSink & { got: unknown[] } = {
    got: [],
    async add(shareId, places) {
      order.push("evidence");
      this.got.push({ shareId, places });
    },
  };
  const { fetch, calls } = fakeFetch([authOk, shortOk, listOk(), savedOk(), postOk(),
    [/\/rpc\/import_naver_list$/, (_u, init) => {
      order.push("rpc");
      return rpcOk({ already_saved: 1, truncated: 0, added: 1 })[1](_u, init);
    }]]);
  const { d, lines } = deps(fetch, { naverEvidence: evidence });
  const res = await handlePlaces(req({ action: "naver-list-import", url: SHORT }), d);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, postId: POST_ID, added: 1, already_saved: 2, skipped: 3, truncated: 0 });
  assert.deepEqual(order, ["evidence", "rpc"]);

  const rpc = calls.find((c) => c.url.endsWith("/rpc/import_naver_list"));
  const h = rpc!.init?.headers as Record<string, string>;
  assert.equal(h.Authorization, `Bearer ${TOKEN}`, "사용자 토큰으로 부른다");
  const sent = JSON.parse(String(rpc!.init?.body));
  assert.equal(sent.p_share_id, SHARE_ID);
  assert.equal(sent.p_name, "공개 - 테스트 맛집");
  assert.equal(sent.p_source_url, `https://map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}`);
  assert.deepEqual(sent.p_places.map((p: { sid: string }) => p.sid), ["101", "102"]);
  assert.deepEqual(Object.keys(sent.p_places[0]).sort(), ["address", "category", "kakao_map_url", "lat", "lng", "place_name", "sid"]);
  assert.equal(sent.p_places[1].category, "카페");
  assert.ok(sent.p_places[0].kakao_map_url.startsWith("https://map.kakao.com/link/map/"));
  assert.ok(!JSON.stringify(sent).includes("개인 메모"), "메모를 보내지 않는다");
  assert.ok(!JSON.stringify(sent).includes("ENCRYPTED") && !JSON.stringify(sent).includes("test****"), "주인 정보를 보내지 않는다");

  assert.deepEqual((evidence.got[0] as { shareId: string }).shareId, SHARE_ID);
  assert.ok(lines.some((l) => l.includes("naver import link=short") && l.includes("added=1") && l.includes("evidence=ok")));
  assertCleanLogs(lines);
});

test("naver-list-import: 증거 기록이 실패해도 저장한다, 없으면 off", async () => {
  const failing: NaverEvidenceSink = { add: async () => { throw new Error(`HTTP 500 ${SHARE_ID}`); } };
  for (const [sink, want] of [[failing, "evidence=error(Error)"], [null, "evidence=off"]] as const) {
    const { fetch } = fakeFetch([authOk, listOk(), savedOk([]), postOk([]), rpcOk()]);
    const { d, lines } = deps(fetch, { naverEvidence: sink });
    const res = await handlePlaces(req({ action: "naver-list-import", url: MAP_URL }), d);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).added, 3);
    assert.ok(lines.some((l) => l.includes(want)), want);
    assertCleanLogs(lines);
  }
});

test("naver-list-import: 덧붙일 것이 없으면 RPC를 부르지 않고 전에 가져온 게시물 id (added 0)", async () => {
  const onlySaved = listBody([bookmark({ sid: "104", name: "이미 저장한 곳", py: 37.53, px: 127.03 })]);
  let evidenceCalls = 0;
  const { fetch, calls } = fakeFetch([authOk, listOk(onlySaved), savedOk(), postOk(), rpcOk()]);
  const { d } = deps(fetch, { naverEvidence: { add: async () => { evidenceCalls++; } } });
  const body = await (await handlePlaces(req({ action: "naver-list-import", url: MAP_URL }), d)).json();
  assert.deepEqual(body, { ok: true, postId: POST_ID, added: 0, already_saved: 1, skipped: 0, truncated: 0 });
  assert.equal(calls.filter((c) => c.url.endsWith("/rpc/import_naver_list")).length, 0);
  assert.equal(evidenceCalls, 0);
});

test("naver-list-import: 처음 가져오는 리스트에 저장할 곳이 없으면 postId null", async () => {
  const onlySaved = listBody([bookmark({ sid: "104", name: "이미 저장한 곳", py: 37.53, px: 127.03 })]);
  const { fetch, calls } = fakeFetch([authOk, listOk(onlySaved), savedOk(), postOk([]), rpcOk()]);
  const body = await (await handlePlaces(req({ action: "naver-list-import", url: MAP_URL }), deps(fetch).d)).json();
  assert.deepEqual(body, { ok: true, postId: null, added: 0, already_saved: 1, skipped: 0, truncated: 0 });
  assert.equal(calls.filter((c) => c.url.endsWith("/rpc/import_naver_list")).length, 0);
});

test("naver-list-import: RPC가 post_id null(동시에 저장돼 넣은 곳 없음)을 주면 postId null", async () => {
  const { fetch } = fakeFetch([authOk, listOk(), savedOk([]), postOk([]), rpcOk({ post_id: null, added: 0, already_saved: 3, truncated: 0 })]);
  const body = await (await handlePlaces(req({ action: "naver-list-import", url: MAP_URL }), deps(fetch).d)).json();
  assert.equal(body.ok, true);
  assert.equal(body.postId, null);
  assert.equal(body.added, 0);
});

test("naver-list-import: 회원당 리스트 50개를 넘으면 409 LIMIT_EXCEEDED (계약 문구)", async () => {
  const { fetch } = fakeFetch([authOk, listOk(), savedOk([]), postOk([]),
    [/\/rpc\/import_naver_list$/, () => jsonResponse({ code: NAVER_LIST_LIMIT_SQLSTATE, message: "LIMIT_EXCEEDED", details: null, hint: null }, 400)]]);
  const res = await handlePlaces(req({ action: "naver-list-import", url: MAP_URL }), deps(fetch).d);
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.error.code, "LIMIT_EXCEEDED");
  assert.equal(body.error.message, "가져온 리스트가 너무 많아요. 안 쓰는 리스트를 지운 뒤 다시 해 주세요");
});

test("naver-list-import: RPC 오류 분류", async () => {
  const cases: Array<[number, unknown, number, string]> = [
    [400, { code: "22023", message: "import_naver_list: 장소 필드 값·길이" }, 400, "BAD_REQUEST"],
    [401, { code: "PGRST303", message: "JWT expired" }, 401, "AUTH_REQUIRED"],
    [401, { message: "Invalid API key" }, 503, "SERVICE_UNAVAILABLE"],
    [500, { code: "57014", message: "canceling statement due to statement timeout" }, 503, "SERVICE_UNAVAILABLE"],
  ];
  for (const [status, body, want, code] of cases) {
    const { fetch } = fakeFetch([authOk, listOk(), savedOk([]), postOk([]), [/\/rpc\/import_naver_list$/, () => jsonResponse(body, status)]]);
    const { d } = deps(fetch);
    await expectError(await handlePlaces(req({ action: "naver-list-import", url: MAP_URL }), d), want, code);
  }
  const { fetch } = fakeFetch([authOk, listOk(), savedOk([]), postOk([]), [/\/rpc\/import_naver_list$/, () => jsonResponse({ post_id: "x" })]]);
  await expectError(await handlePlaces(req({ action: "naver-list-import", url: MAP_URL }), deps(fetch).d), 503, "SERVICE_UNAVAILABLE");
});

test("parseImportResult", () => {
  assert.deepEqual(parseImportResult({ post_id: POST_ID, added: 1, already_saved: 2, truncated: 3 }), { post_id: POST_ID, added: 1, already_saved: 2, truncated: 3 });
  assert.deepEqual(parseImportResult([{ post_id: POST_ID, added: 0, already_saved: 0, truncated: 0 }])?.added, 0);
  assert.equal(parseImportResult({ post_id: POST_ID, added: -1, already_saved: 0, truncated: 0 }), null);
  assert.equal(parseImportResult({ post_id: "nope", added: 0, already_saved: 0, truncated: 0 }), null);
  assert.equal(parseImportResult(null), null);
  assert.deepEqual(parseImportResult({ post_id: null, added: 0, already_saved: 2, truncated: 0 }), { post_id: null, added: 0, already_saved: 2, truncated: 0 });
  assert.equal(parseImportResult({ post_id: null, added: 1, already_saved: 0, truncated: 0 }), null);
});

// ---------------------------------------------------------------- 오류·한도

test("링크 형식 오류는 BAD_REQUEST이고 한도·네이버 호출을 쓰지 않는다", async () => {
  for (const url of [undefined, "", "https://example.com/x", "http://naver.me/abc", `https://map.naver.com/p/entry/place/1`, `https://naver.me/${"a".repeat(600)}`]) {
    const store = fakeStore();
    const { fetch, calls } = fakeFetch([authOk]);
    const { d } = deps(fetch, { store });
    await expectError(await handlePlaces(req({ action: "naver-list-preview", url }), d), 400, "BAD_REQUEST");
    assert.equal(store.calls.length, 0, String(url));
    assert.deepEqual(calls.map((c) => new URL(c.url).pathname), ["/auth/v1/user"]);
  }
});

test("naver.me가 리스트가 아니면 NOT_A_LIST 400", async () => {
  const { fetch } = fakeFetch([authOk, savedOk(), [/^https:\/\/naver\.me\//, () => new Response(null, { status: 302, headers: { location: "https://map.naver.com/p/entry/place/1234567890" } })]]);
  const { d, lines } = deps(fetch);
  const body = await expectError(await handlePlaces(req({ action: "naver-list-preview", url: SHORT }), d), 400, "NOT_A_LIST");
  assert.equal(body.error.message, "리스트 공유 링크만 가져올 수 있어요");
  assertCleanLogs(lines);
});

test("리스트가 없거나 비공개면 LIST_UNAVAILABLE 404, 네이버 장애는 NAVER_FAILED 502, 형식 변경은 NAVER_LIST_UNAVAILABLE 503", async () => {
  const cases: Array<[Route, number, string]> = [
    [[/pages\.map\.naver\.com/, () => jsonResponse({ statusCode: "400", apiErrorCode: 1603, apiErrorMessage: "공유 정보가 존재하지 않습니다." }, 400)], 404, "LIST_UNAVAILABLE"],
    [[/pages\.map\.naver\.com/, () => new Response(`error for ${SHARE_ID}`, { status: 500 })], 404, "LIST_UNAVAILABLE"],
    [[/pages\.map\.naver\.com/, () => new Response(`upstream ${SHARE_ID}`, { status: 503 })], 502, "NAVER_FAILED"],
    [[/pages\.map\.naver\.com/, () => jsonResponse({ folder: { userId: "test****" } })], 503, "NAVER_LIST_UNAVAILABLE"],
    [[/pages\.map\.naver\.com/, () => { throw new DOMException("The signal has been aborted", "TimeoutError"); }], 502, "NAVER_FAILED"],
  ];
  for (const [route, status, code] of cases) {
    const { fetch } = fakeFetch([authOk, savedOk(), postOk(), route]);
    const { d, lines } = deps(fetch);
    const body = await expectError(await handlePlaces(req({ action: "naver-list-import", url: MAP_URL }), d), status, code);
    if (code === "LIST_UNAVAILABLE") assert.equal(body.error.message, "리스트를 열 수 없어요. 네이버 지도에서 전체 공개로 바꿨는지 확인해 주세요");
    assert.ok(lines.some((l) => l.startsWith(`[places] error=${code}`)));
    assertCleanLogs(lines);
  }
});

test("NAVER_FAILED 로그: 상태 코드와 본문 앞부분 (공유 ID는 가린다)", async () => {
  const { fetch } = fakeFetch([authOk, savedOk(), postOk(), [/pages\.map\.naver\.com/, () => new Response(`Bad Gateway ${SHARE_ID}`, { status: 502 })]]);
  const { d, lines } = deps(fetch);
  await expectError(await handlePlaces(req({ action: "naver-list-preview", url: MAP_URL }), d), 502, "NAVER_FAILED");
  const line = lines.find((l) => l.startsWith("[places] error=NAVER_FAILED"));
  assert.match(line ?? "", /HTTP 502: Bad Gateway \*\*\*/);
});

test("한도: 두 액션 합산, 접두사 places-naver:user:, 429 + Retry-After", async () => {
  const store = fakeStore();
  const { fetch } = fakeFetch([authOk, listOk(), savedOk([]), postOk([]), rpcOk()]);
  const { d } = deps(fetch, { store, naverLimits: { perHour: 2, perDay: 20 } });
  assert.equal((await handlePlaces(req({ action: "naver-list-preview", url: MAP_URL }), d)).status, 200);
  assert.equal((await handlePlaces(req({ action: "naver-list-import", url: MAP_URL }), d)).status, 200);
  const res = await handlePlaces(req({ action: "naver-list-preview", url: MAP_URL }), d);
  const body = await expectError(res, 429, "RATE_LIMITED");
  assert.match(body.error.message, /^리스트 가져오기가 너무 많아요/);
  assert.equal(res.headers.get("retry-after"), "3000"); // KST 10:10 → 11:00
  assert.ok([...store.counters.keys()].every((k) => k.startsWith(`places-naver:user:${UID}:`)));
});

test("기본 한도는 시간 10회·하루 20회", async () => {
  const store = fakeStore();
  const { fetch } = fakeFetch([authOk, listOk(), savedOk([]), postOk([])]);
  const { d } = deps(fetch, { store });
  await handlePlaces(req({ action: "naver-list-preview", url: MAP_URL }), d);
  const quota = store.calls.find((c) => c.startsWith("quota "));
  assert.ok(quota?.includes(":d:") && quota.includes(":h:"));
  for (let i = 0; i < 9; i++) await handlePlaces(req({ action: "naver-list-preview", url: MAP_URL }), d);
  await expectError(await handlePlaces(req({ action: "naver-list-preview", url: MAP_URL }), d), 429, "RATE_LIMITED");
});

test("로그인하지 않으면 AUTH_REQUIRED, 모르는 action은 action으로 시작하는 BAD_REQUEST", async () => {
  const { fetch } = fakeFetch([authOk]);
  await expectError(await handlePlaces(req({ action: "naver-list-preview", url: MAP_URL }, null), deps(fetch).d), 401, "AUTH_REQUIRED");
  const body = await expectError(await handlePlaces(req({ action: "naver-list-delete", url: MAP_URL }), deps(fetch).d), 400, "BAD_REQUEST");
  assert.match(body.error.message, /^action/);
});

test("내 장소를 읽지 못하면 SERVICE_UNAVAILABLE", async () => {
  const { fetch } = fakeFetch([authOk, listOk(), postOk(), [/\/rest\/v1\/places\?/, () => jsonResponse({ message: "boom" }, 500)]]);
  await expectError(await handlePlaces(req({ action: "naver-list-preview", url: MAP_URL }), deps(fetch).d), 503, "SERVICE_UNAVAILABLE");
});
