// QA: 네이버 지도 리스트 가져오기 (계약 docs/api-contract.md "네이버 지도 리스트 가져오기", 설계 docs/product/naver-list-import.md)
// 통과하는 테스트는 경계·보안 확인이고, todo 테스트는 고쳐지면 todo를 떼는 올바른 기대값이다. 픽스처는 만든 값이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handlePlaces } from "../../supabase/functions/places/handler.ts";
import type { PlacesDeps } from "../../supabase/functions/places/handler.ts";
import { parseNaverListLink, toNaverListItem } from "../../supabase/functions/_shared/naverList.ts";
import { fakeFetch, jsonResponse } from "../../supabase/functions/_shared/__tests__/fake-fetch.ts";
import type { Route } from "../../supabase/functions/_shared/__tests__/fake-fetch.ts";
import { fakeStore } from "../../supabase/functions/_shared/__tests__/fake-store.ts";
import { SHARE_ID, bookmark, listBody } from "../../supabase/functions/_shared/__tests__/naver-fixtures.ts";
import type { FetchLike } from "../../supabase/functions/_shared/types.ts";
import { classifyNaverInput, isKakaoMapLink, isNaverMapLink } from "../../app/src/lib/naverList.ts";
import { toSavedPlace, toSavedPosts } from "../../app/src/lib/myPosts.ts";
import { classify } from "../../app/src/lib/placeKind.ts";

const UID = "11111111-2222-4333-8444-555555555555";
const POST_ID = "aaaaaaaa-2222-4333-8444-555555555555";
const SUPABASE_URL = "https://proj.supabase.co";
const ANON = "sb_publishable_ANON";
const MAP_URL = `https://map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}`;

function b64url(s: string): string {
  return Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const TOKEN = `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ sub: UID, role: "authenticated" }))}.c2ln`;

const authOk: Route = [/\/auth\/v1\/user$/, () => jsonResponse({ id: UID })];
const LIST = listBody([bookmark({ sid: "101", name: "테스트 국밥" }), bookmark({ sid: "102", name: "테스트 카페", py: 37.547, px: 127.047 })]);
const listRoute = (fn: () => Response): Route => [/^https:\/\/pages\.map\.naver\.com\//, fn];
const savedRoute = (rows: unknown[] = []): Route => [/\/rest\/v1\/places\?/, () => jsonResponse(rows)];
const postRoute = (rows: unknown[] = []): Route => [/\/rest\/v1\/posts\?/, () => jsonResponse(rows)];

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

function req(body: unknown): Request {
  return new Request("http://localhost/functions/v1/places", {
    method: "POST",
    headers: { "content-type": "application/json", apikey: ANON, authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  });
}

// ---------------------------------------------------------------- 호스트 판별 우회 (SSRF)

test("QA 링크: 호스트 우회·계정 정보·포트는 BAD_REQUEST, 외부 호출과 한도 차감 없음", async () => {
  const bad = [
    `https://map.naver.com.evil.com/p/favorite/myPlace/folder/${SHARE_ID}`,
    `https://evil.com/map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}`,
    `https://naver.me@evil.com/abc`,
    `https://naver.me.evil.com/abc`,
    `https://user@map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}`,
    `https://map.naver.com:8443/p/favorite/myPlace/folder/${SHARE_ID}`,
    // http는 계약(2026-12-06 수정)에 따라 https로 보고 받는다
    `https://naver.me/`,
    `https://naver.me/abc/def`,
    `https://map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}0`,
    `https://map.naver.com/p/entry/place/1234`,
    `https://naver.me/${"a".repeat(600)}`,
  ];
  for (const url of bad) {
    const { fetch, calls } = fakeFetch([authOk]);
    const store = fakeStore();
    const { d } = deps(fetch, { store });
    const res = await handlePlaces(req({ action: "naver-list-preview", url }), d);
    assert.equal(res.status, 400, url);
    assert.equal((await res.json()).error.code, "BAD_REQUEST", url);
    assert.equal(calls.filter((c) => !c.url.includes("/auth/v1/")).length, 0, `외부 호출 없음: ${url}`);
    assert.equal(store.counters.size, 0, `한도 차감 없음: ${url}`);
  }
});

test("QA 링크: 대문자 호스트·기본 포트 443·쿼리는 받는다", () => {
  assert.deepEqual(parseNaverListLink(`https://MAP.NAVER.COM/v5/favorite/myPlace/folder/${SHARE_ID}?c=15`), { kind: "share", shareId: SHARE_ID });
  assert.deepEqual(parseNaverListLink(`https://map.naver.com:443/p/favorite/myPlace/folder/${SHARE_ID}/`), { kind: "share", shareId: SHARE_ID });
  assert.equal(parseNaverListLink("https://NAVER.ME/Ab12")?.kind, "short");
});

test("QA naver.me: Location 이 다른 호스트·http·상대 경로면 따라가지 않고 NOT_A_LIST", async () => {
  const locations = [
    `https://evil.com/p/favorite/myPlace/folder/${SHARE_ID}`,
    `https://map.naver.com.evil.com/p/favorite/myPlace/folder/${SHARE_ID}`,
    `//evil.com/p/favorite/myPlace/folder/${SHARE_ID}`,
    `http://map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}`,
    `https://user:pw@map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}`,
    `http://169.254.169.254/latest/meta-data/`,
  ];
  for (const location of locations) {
    const { fetch, calls } = fakeFetch([
      authOk,
      [/^https:\/\/naver\.me\//, () => new Response(null, { status: 302, headers: { location } })],
      savedRoute(),
    ]);
    const { d } = deps(fetch);
    const res = await handlePlaces(req({ action: "naver-list-preview", url: "https://naver.me/Ab12" }), d);
    assert.equal(res.status, 400, location);
    assert.equal((await res.json()).error.code, "NOT_A_LIST", location);
    assert.equal(calls.filter((c) => /evil|169\.254|pages\.map/.test(c.url)).length, 0, `따라가지 않음: ${location}`);
    const short = calls.find((c) => c.url.startsWith("https://naver.me/"));
    assert.equal(short?.init?.redirect, "manual");
  }
});

// ---------------------------------------------------------------- 오류 코드·한도

test("QA 상태: 리스트 500 → LIST_UNAVAILABLE 404, 503 → NAVER_FAILED 502, 모양 다름 → NAVER_LIST_UNAVAILABLE 503, 응답 크기 상한", async () => {
  const cases: Array<[() => Response, number, string]> = [
    [() => new Response("oops", { status: 500 }), 404, "LIST_UNAVAILABLE"],
    [() => jsonResponse({ statusCode: "400", apiErrorCode: 1603 }, 400), 404, "LIST_UNAVAILABLE"],
    [() => jsonResponse({ statusCode: "200", apiErrorCode: 1603 }, 200), 404, "LIST_UNAVAILABLE"],
    [() => new Response("<html>", { status: 503 }), 502, "NAVER_FAILED"],
    [() => jsonResponse({ unexpected: true }), 503, "NAVER_LIST_UNAVAILABLE"],
    [() => new Response("x".repeat(64), { status: 200, headers: { "content-length": String(13 * 1024 * 1024) } }), 502, "NAVER_FAILED"],
  ];
  for (const [fn, status, code] of cases) {
    const { fetch } = fakeFetch([authOk, listRoute(fn), savedRoute(), postRoute()]);
    const { d } = deps(fetch);
    const res = await handlePlaces(req({ action: "naver-list-preview", url: MAP_URL }), d);
    assert.equal(res.status, status, code);
    assert.equal((await res.json()).error.code, code);
  }
});

test("QA 한도: 미리보기·가져오기 합산 시간 10회, 11번째는 429 + Retry-After, 키 places-naver:user:", async () => {
  const store = fakeStore();
  const rpc: Route = [/\/rpc\/import_naver_list$/, () => jsonResponse({ post_id: POST_ID, added: 2, already_saved: 0, truncated: 0 })];
  for (let i = 0; i < 11; i++) {
    const { fetch } = fakeFetch([authOk, listRoute(() => jsonResponse(LIST)), savedRoute(), postRoute(), rpc]);
    const { d } = deps(fetch, { store });
    const res = await handlePlaces(req({ action: i % 2 ? "naver-list-import" : "naver-list-preview", url: MAP_URL }), d);
    if (i < 10) assert.equal(res.status, 200, `호출 ${i + 1}`);
    else {
      assert.equal(res.status, 429);
      assert.equal((await res.json()).error.code, "RATE_LIMITED");
      assert.ok(Number(res.headers.get("retry-after")) > 0);
    }
  }
  assert.ok([...store.counters.keys()].every((k) => k.startsWith("places-naver:user:")));
});

// ---------------------------------------------------------------- 로그

test("QA 로그: naver.me 오류 본문에 짧은 링크 코드가 있어도 로그에서 가린다", async () => {
  const { fetch } = fakeFetch([
    authOk,
    [/^https:\/\/naver\.me\//, () => new Response("not found /Ab12XyZ", { status: 404 })],
  ]);
  const { d, lines } = deps(fetch);
  const res = await handlePlaces(req({ action: "naver-list-preview", url: "https://naver.me/Ab12XyZ" }), d);
  assert.equal(res.status, 404);
  const all = lines.join("\n");
  assert.ok(!all.includes("Ab12XyZ"));
});

test("QA 로그: 200 이지만 잘린 JSON 이면 본문 앞 200자(리스트 이름·주인 아이디)를 로그에 남기지 않는다", async () => {
  // naverList.ts fetchNaverList: body === undefined 이면 bodyDetail(res.status, text) 로 본문 앞 200자를 남긴다.
  // 정상 응답이 중간에 잘리면 folder.name·folder.userId 가 그대로 로그에 들어간다 (계약: 리스트 주인 정보는 로그에 남기지 않는다)
  const full = JSON.stringify(LIST);
  const { fetch } = fakeFetch([authOk, listRoute(() => new Response(full.slice(0, full.length - 10), { status: 200 })), savedRoute(), postRoute()]);
  const { d, lines } = deps(fetch);
  const res = await handlePlaces(req({ action: "naver-list-preview", url: MAP_URL }), d);
  assert.equal(res.status, 502);
  const all = lines.join("\n");
  assert.ok(!all.includes("test****"), "주인 아이디");
  assert.ok(!all.includes("공개 - 테스트 맛집"), "리스트 이름");
});

// ---------------------------------------------------------------- 빈 게시물

test("QA 빈 게시물: 새로 넣을 곳이 없고 전에 가져온 게시물도 없으면 import_naver_list 를 부르지 않는다 (장소 없는 게시물 방지)", async () => {
  // 지금은 plan.toImport 가 비어도 RPC 를 불러 posts 행만 생긴다 (DB 검증: imp(L, '[]') → added 0, 장소 없는 게시물 1).
  // 미리보기와 가져오기 사이에 다른 기기에서 저장했거나, 미리보기 없이 가져오기를 부르면 생긴다
  const already = [{ post_id: "bbbbbbbb-2222-4333-8444-555555555555", naver_place_id: "101", place_name: "테스트 국밥", lat: 37.5445, lng: 127.0557 },
    { post_id: "bbbbbbbb-2222-4333-8444-555555555555", naver_place_id: "102", place_name: "테스트 카페", lat: 37.547, lng: 127.047 }];
  let rpcCalls = 0;
  const { fetch } = fakeFetch([
    authOk, listRoute(() => jsonResponse(LIST)), savedRoute(already), postRoute([]),
    [/\/rpc\/import_naver_list$/, () => { rpcCalls++; return jsonResponse({ post_id: POST_ID, added: 0, already_saved: 0, truncated: 0 }); }],
  ]);
  const { d } = deps(fetch);
  const res = await handlePlaces(req({ action: "naver-list-import", url: MAP_URL }), d);
  assert.equal(res.status, 200);
  assert.equal(rpcCalls, 0);
});

// ---------------------------------------------------------------- 서로게이트

test("QA 이름: 짝 없는 서로게이트가 든 장소 이름은 정리한다 (Postgres jsonb 22P02 로 리스트 전체가 실패하지 않게)", () => {
  // JSON.stringify 는 짝 없는 서로게이트를 \ud83d 로 내보내고, Postgres jsonb 는 이를 22P02 로 거절한다 (로컬 Postgres 16 확인).
  // PostgREST 가 어떻게 넘기는지는 실 서버로만 확인할 수 있다
  const item = toNaverListItem(bookmark({ name: "맛집\ud83d", address: "서울 \udc00 성동구" }));
  assert.ok(item);
  assert.ok(!/\p{Cs}/u.test(item.place_name));
  assert.ok(!/\p{Cs}/u.test(item.address ?? ""));
});

// ---------------------------------------------------------------- 앱: 링크 분류

test("QA 앱 링크: 비슷한 호스트·계정 정보는 네이버·카카오로 보지 않는다", () => {
  for (const u of ["https://map.naver.com.evil.com/x", "https://naver.me@evil.com/x", "https://evilnaver.me/x", "https://user@naver.me/x"]) {
    assert.equal(isNaverMapLink(u), false, u);
  }
  assert.equal(isNaverMapLink("HTTPS://NAVER.ME/abc"), true);
  assert.equal(isKakaoMapLink("https://map.kakao.com.evil.com/"), false);
  assert.equal(classifyNaverInput("[네이버 지도]\n공개 - 맛집\nhttps://naver.me/5aj4wlfG").kind, "list");
  assert.equal(classifyNaverInput("https://kko.to/abc").kind, "kakao");
  assert.equal(classifyNaverInput("https://m.map.naver.com/x").kind, "notList");
});

test("QA 앱 링크: 계약의 링크 형식(공유 ID 대소문자 무관, 뒤 경로, _·- 코드, m.map.naver.com)을 리스트로 본다", () => {
  const samples = [
    `https://map.naver.com/p/favorite/myPlace/folder/${SHARE_ID.toUpperCase()}`,
    `https://map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}/place/1234567`,
    `https://m.map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}`,
    "https://naver.me/ab_cd-ef",
  ];
  for (const s of samples) assert.equal(classifyNaverInput(s).kind, "list", s);
  // naver.me 코드는 4~20자
  assert.equal(classifyNaverInput("https://naver.me/abc").kind, "notList");
  assert.equal(classifyNaverInput(`https://naver.me/${"a".repeat(21)}`).kind, "notList");
});

test("QA 서버 링크: 대문자 공유 ID·공유 ID 뒤 경로·_- 코드·http·m.map 을 받는다", () => {
  const samples: Array<[string, string]> = [
    [`https://map.naver.com/p/favorite/myPlace/folder/${SHARE_ID.toUpperCase()}`, "share"],
    [`https://map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}/place/1234567`, "share"],
    [`http://map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}`, "share"],
    [`https://m.map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}`, "share"],
    ["https://naver.me/ab_cd-ef", "short"],
  ];
  for (const [s, kind] of samples) {
    const link = parseNaverListLink(s);
    assert.equal(link?.kind, kind, s);
    if (link?.kind === "share") assert.equal(link.shareId, SHARE_ID, s);
  }
});

test("QA 앱↔서버 링크: 앱이 리스트로 분류한 링크는 서버도 받는다 (아니면 개발자용 BAD_REQUEST 문구가 화면에 나온다)", () => {
  // 앱은 계약대로 고쳤다 (위 테스트). 서버 parseNaverListLink 가 계약대로 바뀌면 todo 를 뗀다
  const samples = [
    `https://map.naver.com/p/favorite/myPlace/folder/${SHARE_ID.toUpperCase()}`,
    `https://map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}/place/1234567`,
    "https://naver.me/ab_cd-ef",
  ];
  for (const s of samples) {
    const app = classifyNaverInput(s);
    assert.equal(app.kind, "list", s);
    assert.ok(parseNaverListLink(app.kind === "list" ? app.url : s), `서버가 거절: ${s}`);
  }
});

// ---------------------------------------------------------------- 앱: 내 장소에 보이는지

test("QA 앱 내 장소: source_platform 'naver_list' 게시물이 목록에서 빠지지 않는다", () => {
  const rows = [{
    id: POST_ID, source_url: MAP_URL, source_platform: "naver_list", caption: "공개 - 맛집", thumbnail_path: null, thumbnail_source_url: null,
    created_at: "2026-12-06T01:00:00Z",
    places: [{ id: "cccccccc-2222-4333-8444-555555555555", position: 0, place_name: "테스트 국밥", address: null, category: "음식점", lat: 37.5, lng: 127.0,
      recommended_menu: [], mood: null, naver_map_url: "https://map.naver.com/p/entry/place/101", kakao_map_url: "https://map.kakao.com/link/map/x", origin: "naver" }],
  }];
  const posts = toSavedPosts(rows, SUPABASE_URL);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].platform, "naver_list");
  assert.equal(posts[0].caption, "공개 - 맛집");
  assert.equal(posts[0].sourceUrl, MAP_URL);
  assert.equal(posts[0].thumbnailUrl, null);
  assert.equal(posts[0].places.length, 1);
  assert.equal(posts[0].places[0].origin, "naver");
});

test("QA 앱 장소: origin 'naver' 를 null 로 버리지 않는다 (직접 추가한 곳과 구분)", () => {
  const p = toSavedPlace({ id: "x", place_name: "테스트 국밥", naver_map_url: "https://map.naver.com/p/entry/place/101", kakao_map_url: "https://map.kakao.com/link/map/x", origin: "naver" });
  assert.equal(p?.origin, "naver");
});

// ---------------------------------------------------------------- 앱: 업종

test("QA 업종: 네이버 mcidName 'BAR' 는 술집, '여행' 은 볼거리로 분류한다", () => {
  assert.equal(classify("BAR"), "bar");
  assert.equal(classify("여행"), "sight");
});
