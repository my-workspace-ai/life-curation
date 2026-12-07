// 네이버 지도 리스트 가져오기 순수 로직 (계약 "네이버 지도 리스트 가져오기"): 링크 해석, 응답 해석, 항목 거르기, 중복·상한, 네이버 호출 오류 분류.
// 픽스처는 만든 값이다 (실제 리스트·회원 정보 아님). 실제 네이버를 부르지 않는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkBookmark,
  NAVER_IMPORT_MAX, NAVER_LIST_NAME_FALLBACK, NaverListError, createNaverEvidenceSink, fetchNaverList, importPlaceInput, isNaverApiError,
  listApiHeaders, listApiUrl, listName, listSourceUrl, listStatusCode, nameKey, naverPlaceUrl, parseNaverList, parseNaverListLink, planImport,
  resolveShortLink, shareIdFromLocation, toNaverListItem,
} from "../naverList.ts";
import type { NaverListItem, SavedRef } from "../naverList.ts";
import { fakeFetch, jsonResponse } from "./fake-fetch.ts";

import { SHARE_ID, bookmark, listBody } from "./naver-fixtures.ts";

const item = (sid: string, name: string, lat: number, lng: number): NaverListItem => ({ sid, place_name: name, address: null, category: null, lat, lng });

// ---------------------------------------------------------------- 링크

test("parseNaverListLink: naver.me 짧은 링크", () => {
  assert.deepEqual(parseNaverListLink("  https://naver.me/Ab12Cd  "), { kind: "short", url: "https://naver.me/Ab12Cd", code: "Ab12Cd" });
  assert.deepEqual(parseNaverListLink("https://naver.me/Ab12Cd/"), { kind: "short", url: "https://naver.me/Ab12Cd", code: "Ab12Cd" });
});

test("parseNaverListLink: naver.me 코드는 영문·숫자·_·- 4~20자, http는 https로", () => {
  assert.deepEqual(parseNaverListLink("https://naver.me/ab_cd-ef"), { kind: "short", url: "https://naver.me/ab_cd-ef", code: "ab_cd-ef" });
  assert.deepEqual(parseNaverListLink("http://naver.me/Ab12Cd"), { kind: "short", url: "https://naver.me/Ab12Cd", code: "Ab12Cd" });
  assert.equal(parseNaverListLink("https://naver.me/Ab1")?.kind, undefined);
  assert.equal(parseNaverListLink(`https://naver.me/${"a".repeat(20)}`)?.kind, "short");
  assert.equal(parseNaverListLink(`https://naver.me/${"a".repeat(21)}`), null);
});

test("parseNaverListLink: map.naver.com 리스트 주소 (경로 앞부분·공유 ID 뒤 경로·쿼리·대소문자·m.·http는 상관없다)", () => {
  for (const u of [
    `https://map.naver.com/v5/favorite/myPlace/folder/${SHARE_ID}`,
    `https://map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}?c=15.00,0,0,0,dh`,
    `https://map.naver.com/p/favorite/sharedPlace/folder/${SHARE_ID}/`,
    `https://map.naver.com/favorite/folder/${SHARE_ID}`,
    `https://map.naver.com/p/favorite/myPlace/folder/${SHARE_ID.toUpperCase()}`,
    `https://map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}/place/1234567890?c=15`,
    `https://m.map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}`,
    `http://map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}`,
  ]) {
    assert.deepEqual(parseNaverListLink(u), { kind: "share", shareId: SHARE_ID }, u);
  }
});

test("parseNaverListLink: 다른 호스트·http·형식은 null", () => {
  for (const u of [
    null, 1, "", "naver.me/Ab12Cd", "ftp://naver.me/Ab12Cd", "https://naver.me/", "https://naver.me/a/b", "https://naver.me/한글",
    "https://naver.me//Ab12Cd", "http://naver.me:8080/Ab12Cd",
    "https://naver.me:8443/Ab12Cd", "https://user@naver.me/Ab12Cd", "https://evil.naver.me/Ab12Cd", "https://naver.me.evil.com/Ab12Cd",
    `https://pages.map.naver.com/save-pages/mobile/detail-list/${SHARE_ID}`,
    `https://map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}0`,
    `https://map.naver.com/p/entry/place/1234567890`,
    `https://map.naver.com/p/folder/${SHARE_ID}`,
    `https://map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}extra`,
    `https://naver.me/${"a".repeat(501)}`,
  ]) {
    assert.equal(parseNaverListLink(u), null, String(u));
  }
});

test("shareIdFromLocation: 리스트 주소만, 상대 경로는 naver.me 기준", () => {
  assert.equal(shareIdFromLocation(`https://map.naver.com/v5/favorite/myPlace/folder/${SHARE_ID}`, "https://naver.me/x"), SHARE_ID);
  assert.equal(shareIdFromLocation("https://map.naver.com/p/entry/place/1234567890", "https://naver.me/x"), null);
  assert.equal(shareIdFromLocation(`/v5/favorite/myPlace/folder/${SHARE_ID}`, "https://naver.me/x"), null); // naver.me 경로는 리스트 아님
  assert.equal(shareIdFromLocation(`http://map.naver.com/v5/favorite/myPlace/folder/${SHARE_ID}`, "https://naver.me/x"), null);
  // m.map.naver.com·pages.map.naver.com, /detail-list/, 대문자, 뒤 경로·쿼리
  assert.equal(shareIdFromLocation(`https://m.map.naver.com/favorite/folder/${SHARE_ID}?x=1`, "https://naver.me/x"), SHARE_ID);
  assert.equal(shareIdFromLocation(`https://pages.map.naver.com/save-pages/mobile/detail-list/${SHARE_ID.toUpperCase()}`, "https://naver.me/x"), SHARE_ID);
  assert.equal(shareIdFromLocation(`https://pages.map.naver.com/save-pages/pc/folder/${SHARE_ID}/place`, "https://naver.me/x"), SHARE_ID);
  assert.equal(shareIdFromLocation(`https://pages.map.naver.com/save-pages/mobile/detail-list/${SHARE_ID}0`, "https://naver.me/x"), null);
  assert.equal(shareIdFromLocation(`https://place.map.naver.com/folder/${SHARE_ID}`, "https://naver.me/x"), null);
  assert.equal(shareIdFromLocation(`https://map.naver.com.evil.com/folder/${SHARE_ID}`, "https://naver.me/x"), null);
});

test("고정 주소 형식", () => {
  assert.equal(listSourceUrl(SHARE_ID), `https://map.naver.com/p/favorite/myPlace/folder/${SHARE_ID}`);
  assert.equal(naverPlaceUrl("123"), "https://map.naver.com/p/entry/place/123");
  assert.equal(
    listApiUrl(SHARE_ID),
    `https://pages.map.naver.com/save-pages/api/maps-bookmark/v3/shares/${SHARE_ID}/bookmarks?start=0&limit=5000&sort=lastUseTime&createIdNo=false`,
  );
  const h = listApiHeaders(SHARE_ID);
  assert.equal(h.Referer, `https://pages.map.naver.com/save-pages/mobile/detail-list/${SHARE_ID}`);
  assert.equal(h.Accept, "application/json");
  assert.match(h["User-Agent"], /^Mozilla\/5\.0/);
});

// ---------------------------------------------------------------- 응답 해석

test("toNaverListItem: 저장 값 (메모·주인 정보 없음)", () => {
  const it = toNaverListItem(bookmark({ address: "  서울 성동구 테스트로 1 ", mcidName: "카페" }));
  assert.deepEqual(it, { sid: "1234567890", place_name: "테스트 국밥", address: "서울 성동구 테스트로 1", category: "카페", lat: 37.5445, lng: 127.0557 });
});

test("toNaverListItem: 빼는 항목", () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ["주소만 저장", { type: "address", sid: undefined }],
    ["영업 종료", { available: false }],
    ["available 없음", { available: undefined }],
    ["sid 없음", { sid: undefined }],
    ["sid 숫자 아님", { sid: "12a" }],
    ["sid 숫자형", { sid: 1234 }],
    ["이름 없음", { name: "   " }],
    ["이름 200자 초과", { name: "가".repeat(201) }],
    ["좌표 없음", { px: null }],
    ["한국 밖", { py: 35.68, px: 139.76 }],
    ["좌표 뒤바뀜", { py: 127.0557, px: 37.5445 }],
  ];
  for (const [why, o] of cases) assert.equal(toNaverListItem(bookmark(o)), null, why);
  assert.equal(toNaverListItem(null), null);
  assert.equal(toNaverListItem([]), null);
});

test("toNaverListItem: 길이 자르기·빈 값·제어 문자·문자열 좌표", () => {
  const it = toNaverListItem(bookmark({ name: "가".repeat(200), address: "주".repeat(310), mcidName: "업".repeat(60), py: "37.5", px: "127.0" }));
  assert.ok(it);
  assert.equal(Array.from(it.place_name).length, 200);
  assert.equal(Array.from(it.address ?? "").length, 300);
  assert.equal(Array.from(it.category ?? "").length, 50);
  assert.equal(it.lat, 37.5);
  const blank = toNaverListItem(bookmark({ address: "", mcidName: null, name: "줄\n바꿈\u0000 이름​" }));
  assert.equal(blank?.address, null);
  assert.equal(blank?.category, null);
  assert.equal(blank?.place_name, "줄 바꿈 이름");
  // 4바이트 글자도 코드 포인트로 센다
  assert.equal(Array.from(toNaverListItem(bookmark({ address: "😀".repeat(301) }))?.address ?? "").length, 300);
});

test("parseNaverList: 이름·전체 수·가져올 항목·뺀 수", () => {
  const parsed = parseNaverList(listBody([
    bookmark({ sid: "1" }),
    bookmark({ sid: "2", available: false }),
    bookmark({ type: "address", sid: undefined }),
    bookmark({ sid: "3", py: 35.68, px: 139.76 }),
    bookmark({ sid: "4" }),
  ]));
  assert.ok(parsed);
  assert.equal(parsed.name, "공개 - 테스트 맛집");
  assert.equal(parsed.total, 5);
  assert.deepEqual(parsed.items.map((i) => i.sid), ["1", "4"]);
  // 좌표가 한국 범위 밖인 3은 보충하지 않고 건너뛴다. 좌표가 숫자라 형식 검사에서는 유효로 센다
  assert.equal(parsed.skipped, 3);
  assert.deepEqual(parsed.gaps, []);
  assert.deepEqual(parsed.order, [0, 4]);
  assert.deepEqual(parsed.stats, { entries: 5, knownType: 5, places: 4, core: 4, valid: 4 });
  assert.ok(!JSON.stringify(parsed).includes("test****") && !JSON.stringify(parsed).includes("ENCRYPTED"), "주인 정보 없음");
  assert.ok(!JSON.stringify(parsed).includes("개인 메모"), "메모 없음");
});

test("parseNaverList: 모양이 다르면 null", () => {
  for (const b of [null, [], {}, { folder: {} }, { bookmarkList: [] }, { folder: null, bookmarkList: [] }, { folder: {}, bookmarkList: {} }]) {
    assert.equal(parseNaverList(b), null, JSON.stringify(b));
  }
});

test("listName: 1~100자, 비면 기본 이름", () => {
  assert.equal(listName("  맛집  "), "맛집");
  assert.equal(listName(""), NAVER_LIST_NAME_FALLBACK);
  assert.equal(listName(null), NAVER_LIST_NAME_FALLBACK);
  assert.equal(Array.from(listName("가".repeat(150))).length, 100);
});

test("isNaverApiError", () => {
  assert.equal(isNaverApiError({ statusCode: "400", apiErrorCode: 1603, apiErrorMessage: "공유 정보가 존재하지 않습니다." }), true);
  assert.equal(isNaverApiError(listBody([])), false);
  assert.equal(isNaverApiError({ apiErrorCode: null }), false);
});

// ---------------------------------------------------------------- 고르기

test("nameKey: 대소문자·공백·기호 제거, 한글·숫자·+ 유지 (DB friend_name_key와 같은 규칙)", () => {
  assert.equal(nameKey("Cafe-Onion 성수"), "cafeonion성수");
  assert.equal(nameKey("CAFE ONION  성수!"), "cafeonion성수");
  assert.equal(nameKey("Ｃａｆｅ　１"), "cafe1"); // NFKC
  assert.equal(nameKey("A+B 바"), "a+b바");
  assert.equal(nameKey("!!!"), "");
});

test("planImport: 리스트 안 같은 sid는 한 번, 이미 저장(sid·이름+100m)은 건너뛴다", () => {
  const saved: SavedRef[] = [
    { post_id: "p1", naver_place_id: "10", place_name: "아무 이름", lat: null, lng: null },
    { post_id: "p2", naver_place_id: null, place_name: "Cafe-Onion 성수", lat: 37.5420, lng: 127.0500 },
    { post_id: "p2", naver_place_id: null, place_name: "좌표 없는 가게", lat: null, lng: null },
  ];
  const items = [
    item("10", "다른 이름", 37.1, 127.1),          // 같은 sid → 이미 저장
    item("11", "cafe onion 성수", 37.5425, 127.0502), // 약 57m → 이미 저장
    item("12", "CAFE ONION 성수", 37.5520, 127.0500), // 약 1.1km → 새로
    item("13", "좌표 없는 가게", 37.5, 127.0),       // 저장한 곳에 좌표가 없으면 이름만으로 판정하지 않는다
    item("12", "CAFE ONION 성수", 37.5520, 127.0500), // 리스트 안 중복
    item("14", "!!!", 37.6, 127.06),
    item("15", "???", 37.6, 127.06),                 // 이름 키가 비면 이름으로 비교하지 않는다
    item("16", "cafe onion 성수", 37.55205, 127.0500), // 이번에 넣을 12와 이름 같고 6m → 이미 저장
  ];
  const plan = planImport(items, saved, 0);
  assert.deepEqual(plan.toImport.map((i) => i.sid), ["12", "13", "14", "15"]);
  assert.equal(plan.alreadySaved, 3);
  assert.equal(plan.duplicates, 1);
  assert.equal(plan.truncated, 0);
});

test("planImport: 한 번에 300곳, 게시물 하나에 500곳", () => {
  const many = Array.from({ length: 450 }, (_, i) => item(String(1000 + i), `가게${i}`, 37 + i * 0.002, 127));
  const first = planImport(many, [], 0);
  assert.equal(first.toImport.length, NAVER_IMPORT_MAX);
  assert.equal(first.truncated, 150);
  assert.deepEqual(first.toImport.slice(0, 2).map((i) => i.sid), ["1000", "1001"], "리스트 순서(최근순) 앞에서부터");
  const second = planImport(many.slice(0, 250), [], 400);
  assert.equal(second.toImport.length, 100);
  assert.equal(second.truncated, 150);
  const full = planImport(many.slice(0, 5), [], 500);
  assert.equal(full.toImport.length, 0);
  assert.equal(full.truncated, 5);
});

test("importPlaceInput: 카카오 링크는 buildMapLinks와 같고 URL 상한을 넘지 않는다", () => {
  const p = importPlaceInput(item("1", "테스트 국밥", 37.5445, 127.0557));
  assert.equal(p.kakao_map_url, `https://map.kakao.com/link/map/${encodeURIComponent("테스트 국밥")},37.5445,127.0557`);
  const long = importPlaceInput(item("2", "😀".repeat(200), 37.5, 127));
  assert.ok(long.kakao_map_url.length <= 2048);
  assert.ok(long.kakao_map_url.startsWith("https://map.kakao.com/"));
});

// ---------------------------------------------------------------- 네이버 호출

const signal = () => AbortSignal.timeout(8000);

test("resolveShortLink: 리다이렉트를 따라가지 않고 Location만 읽는다", async () => {
  const { fetch, calls } = fakeFetch([[/naver\.me/, () => new Response(null, { status: 307, headers: { location: `https://map.naver.com/v5/favorite/myPlace/folder/${SHARE_ID}` } })]]);
  assert.equal(await resolveShortLink({ url: "https://naver.me/Ab12Cd", code: "Ab12Cd" }, fetch, signal()), SHARE_ID);
  assert.equal(calls[0].init?.redirect, "manual");
  assert.equal(calls[0].init?.method, "GET");
  // 데스크톱 브라우저 User-Agent
  const ua = (calls[0].init?.headers as Record<string, string>)["User-Agent"];
  assert.match(ua, /^Mozilla\/5\.0 \((?:Macintosh|Windows)/);
  assert.doesNotMatch(ua, /Mobile|iPhone|Android/);
});

test("resolveShortLink: 실패 분류", async () => {
  const link = { url: "https://naver.me/Ab12Cd", code: "Ab12Cd" };
  const cases: Array<[() => Response | Promise<Response>, string]> = [
    [() => new Response(null, { status: 302, headers: { location: "https://map.naver.com/p/entry/place/1234567890" } }), "NOT_A_LIST"],
    [() => new Response(null, { status: 301, headers: { location: "https://m.place.naver.com/restaurant/1" } }), "NOT_A_LIST"],
    [() => new Response(null, { status: 302 }), "NAVER_FAILED"],
    [() => new Response("not found Ab12Cd", { status: 404 }), "LIST_UNAVAILABLE"],
    [() => new Response("<html>", { status: 200 }), "NAVER_FAILED"],
    [() => new Response("oops", { status: 503 }), "NAVER_FAILED"],
    [() => { throw new DOMException("timeout", "TimeoutError"); }, "NAVER_FAILED"],
  ];
  for (const [respond, code] of cases) {
    const { fetch } = fakeFetch([[/naver\.me/, respond]]);
    await assert.rejects(resolveShortLink(link, fetch, signal()), (e: unknown) => {
      assert.ok(e instanceof NaverListError);
      assert.equal(e.code, code);
      assert.ok(!e.detail.includes("Ab12Cd"), "짧은 링크 코드를 남기지 않는다");
      assert.ok(!e.detail.includes("naver.me/"), "링크를 남기지 않는다");
      return true;
    });
  }
});

test("listStatusCode: 429 밖의 4xx(본문 없는 403 포함)와 500은 열 수 없음, 429와 그 밖의 5xx는 네이버 장애", () => {
  assert.equal(listStatusCode(400), "LIST_UNAVAILABLE");
  assert.equal(listStatusCode(403), "LIST_UNAVAILABLE");
  assert.equal(listStatusCode(429), "NAVER_FAILED");
  assert.equal(listStatusCode(404), "LIST_UNAVAILABLE");
  assert.equal(listStatusCode(500), "LIST_UNAVAILABLE");
  assert.equal(listStatusCode(502), "NAVER_FAILED");
  assert.equal(listStatusCode(503), "NAVER_FAILED");
  assert.equal(listStatusCode(504), "NAVER_FAILED");
});

test("fetchNaverList: 헤더·성공", async () => {
  const { fetch, calls } = fakeFetch([[/pages\.map\.naver\.com/, () => jsonResponse(listBody([bookmark()]))]]);
  const list = await fetchNaverList(SHARE_ID, fetch, signal());
  assert.equal(list.items.length, 1);
  assert.equal(calls[0].url, listApiUrl(SHARE_ID));
  const h = calls[0].init?.headers as Record<string, string>;
  assert.equal(h.Referer, `https://pages.map.naver.com/save-pages/mobile/detail-list/${SHARE_ID}`);
  assert.equal(calls[0].init?.redirect, "manual");
});

test("fetchNaverList: 리다이렉트는 따라가지 않고 NAVER_FAILED (Location을 남기지 않는다)", async () => {
  for (const status of [301, 302, 307]) {
    const { fetch, calls } = fakeFetch([[/pages\.map\.naver\.com/, () => new Response(null, { status, headers: { location: `https://nid.naver.com/login?url=${SHARE_ID}` } })]]);
    await assert.rejects(fetchNaverList(SHARE_ID, fetch, signal()), (e: unknown) => {
      assert.ok(e instanceof NaverListError);
      assert.equal(e.code, "NAVER_FAILED");
      assert.equal(e.detail, `list HTTP ${status} redirect`);
      return true;
    });
    assert.equal(calls.length, 1);
  }
});

test("fetchNaverList: 정상 상태 응답이 JSON이 아니면 본문 대신 길이·모양만 남긴다", async () => {
  const full = JSON.stringify(listBody([bookmark()]));
  for (const text of [full.slice(0, full.length - 10), "<html>로그인 test****</html>", ""]) {
    const { fetch } = fakeFetch([[/pages\.map\.naver\.com/, () => new Response(text, { status: 200 })]]);
    await assert.rejects(fetchNaverList(SHARE_ID, fetch, signal()), (e: unknown) => {
      assert.ok(e instanceof NaverListError);
      assert.equal(e.code, "NAVER_FAILED");
      assert.match(e.detail, /^list HTTP 200 len=\d+ starts=(object|html|empty) invalid-json$/);
      assert.ok(!e.detail.includes("test****") && !e.detail.includes("공개"));
      return true;
    });
  }
  // 200 + apiErrorCode도 본문을 남기지 않는다
  const { fetch } = fakeFetch([[/pages\.map\.naver\.com/, () => jsonResponse({ statusCode: "200", apiErrorCode: 1603, apiErrorMessage: "공유 정보가 존재하지 않습니다." })]]);
  await assert.rejects(fetchNaverList(SHARE_ID, fetch, signal()), (e: unknown) => {
    assert.ok(e instanceof NaverListError);
    assert.equal(e.detail, "list HTTP 200 apiErrorCode=1603");
    return true;
  });
});

test("resolveShortLink: 2xx 응답 본문은 남기지 않는다", async () => {
  const { fetch } = fakeFetch([[/naver\.me/, () => new Response("<html>공개 - 리스트 test****</html>", { status: 200 })]]);
  await assert.rejects(resolveShortLink({ url: "https://naver.me/Ab12Cd", code: "Ab12Cd" }, fetch, signal()), (e: unknown) => {
    assert.ok(e instanceof NaverListError);
    assert.equal(e.code, "NAVER_FAILED");
    assert.ok(!e.detail.includes("test****") && !e.detail.includes("공개"), e.detail);
    return true;
  });
});

test("toNaverListItem: 짝 없는 서로게이트·제어 문자를 지운다 (짝 맞는 이모지는 남긴다)", () => {
  const it = toNaverListItem(bookmark({ name: "맛집\ud83d 😀\u200b", address: "서울 \udc00 성동구\u202e", mcidName: "\u2066음식점\u0085" }));
  assert.ok(it);
  assert.equal(it.place_name, "맛집 😀");
  assert.equal(it.address, "서울 성동구");
  assert.equal(it.category, "음식점");
  assert.equal(toNaverListItem(bookmark({ name: "\ud83d\u200b" })), null);
});

test("fetchNaverList: 실패 분류 (로그 detail에 공유 ID·주인 정보 없음)", async () => {
  const apiError = { statusCode: "400", apiErrorCode: 1603, apiErrorMessage: "공유 정보가 존재하지 않습니다." };
  const cases: Array<[() => Response | Promise<Response>, string]> = [
    [() => jsonResponse(apiError, 400), "LIST_UNAVAILABLE"],
    [() => jsonResponse(apiError, 200), "LIST_UNAVAILABLE"],
    [() => jsonResponse({ message: `share ${SHARE_ID} not found` }, 404), "LIST_UNAVAILABLE"],
    [() => new Response("Internal Server Error", { status: 500 }), "LIST_UNAVAILABLE"],
    [() => jsonResponse(apiError, 503), "LIST_UNAVAILABLE"],
    [() => new Response("Bad Gateway", { status: 502 }), "NAVER_FAILED"],
    [() => new Response("<html>로그인</html>", { status: 200 }), "NAVER_FAILED"],
    [() => jsonResponse({ folder: { userId: "test****", encryptedUserIdNo: "ENCRYPTED-OWNER-NO" }, items: [] }), "FORMAT_CHANGED"],
    [() => { throw new TypeError("network"); }, "NAVER_FAILED"],
  ];
  for (const [respond, code] of cases) {
    const { fetch } = fakeFetch([[/pages\.map\.naver\.com/, respond]]);
    await assert.rejects(fetchNaverList(SHARE_ID, fetch, signal()), (e: unknown) => {
      assert.ok(e instanceof NaverListError);
      assert.equal(e.code, code, e.detail);
      assert.ok(!e.detail.includes(SHARE_ID), "공유 ID 없음");
      assert.ok(!e.detail.includes("test****") && !e.detail.includes("ENCRYPTED"), "주인 정보 없음");
      assert.ok(e.detail.length < 260, "본문은 앞 200자만");
      return true;
    });
  }
});

test("fetchNaverList: 상태 코드와 본문 앞 200자를 남긴다", async () => {
  const { fetch } = fakeFetch([[/pages\.map\.naver\.com/, () => new Response("x".repeat(500), { status: 502 })]]);
  await assert.rejects(fetchNaverList(SHARE_ID, fetch, signal()), (e: unknown) => {
    assert.ok(e instanceof NaverListError);
    assert.equal(e.detail, `list HTTP 502: ${"x".repeat(200)}`);
    return true;
  });
});

// ---------------------------------------------------------------- 증거

test("createNaverEvidenceSink: service_role로 naver_list_evidence (이름·주소·좌표만)", async () => {
  assert.equal(createNaverEvidenceSink({ supabaseUrl: "https://p.supabase.co", serviceRoleKey: undefined, fetch: async () => new Response() }), null);
  const { fetch, calls } = fakeFetch([[/rpc\/naver_list_evidence$/, () => new Response(null, { status: 204 })]]);
  const sink = createNaverEvidenceSink({ supabaseUrl: "https://p.supabase.co", serviceRoleKey: "sb_secret_X", fetch });
  assert.ok(sink);
  await sink.add(SHARE_ID, [{ ...importPlaceInput(item("1", "테스트 국밥", 37.5, 127)) }]);
  assert.equal(calls.length, 1);
  const h = calls[0].init?.headers as Record<string, string>;
  assert.equal(h.apikey, "sb_secret_X");
  assert.equal(h.Authorization, undefined, "새 형식 키는 Authorization에 싣지 않는다");
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
    p_share_id: SHARE_ID,
    p_places: [{ place_name: "테스트 국밥", address: null, lat: 37.5, lng: 127 }],
  });
  await sink.add(SHARE_ID, []);
  assert.equal(calls.length, 1, "빈 목록은 부르지 않는다");
  const failing = createNaverEvidenceSink({ supabaseUrl: "https://p.supabase.co", serviceRoleKey: "eyJlegacy", fetch: async () => new Response("err", { status: 500 }) });
  await assert.rejects(failing!.add(SHARE_ID, [item("1", "a", 37.5, 127)]), /HTTP 500/);
});

test("좌표가 (0,0)이면 좌표 없음으로 보고 보충 대상에 넣는다", () => {
  const r = checkBookmark({ type: "place", sid: "1234567", name: "가게", available: true, px: 0, py: 0, address: "서울 마포구" });
  assert.equal(r.valid, false);
  assert.equal(r.item, null);
  assert.notEqual(r.gap, null);
});
