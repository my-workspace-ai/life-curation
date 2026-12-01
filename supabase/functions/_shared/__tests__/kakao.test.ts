// 카카오 로컬 검색: 일치 판정, SearchResult 변환, 좌표 보강(시간 제한·키 없음·실패), 키 노출 방지
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  KAKAO_CATEGORY_URL,
  KAKAO_KEYWORD_URL,
  categorySearchUrl,
  searchCategory,
  toNearbySuggestion,
  KakaoError,
  geocodePlaces,
  keywordSearchUrl,
  matchKey,
  namesEqual,
  namesMatch,
  hasRegion,
  normalizeSido,
  parseRegion,
  regionsMatch,
  resultMatches,
  searchKeyword,
  toSearchResult,
} from "../kakao.ts";
import type { LocatedPlace } from "../types.ts";
import { fakeFetch, jsonResponse } from "./fake-fetch.ts";

const KEY = "kakao-rest-key-SECRET";

function doc(o: Partial<Record<string, string>> = {}) {
  return {
    id: "1",
    place_name: "성수 파스타집",
    category_name: "음식점 > 양식 > 이탈리안",
    address_name: "서울 성동구 성수동2가 1-1",
    road_address_name: "서울 성동구 연무장길 1",
    x: "127.0560",
    y: "37.5440",
    ...o,
  };
}

function place(o: Partial<LocatedPlace> = {}): LocatedPlace {
  return { place_name: "성수 파스타집", address: null, category: "양식", recommended_menu: ["파스타"], mood: null, lat: null, lng: null, ...o };
}

/** signal이 끊길 때까지 응답하지 않는 fetch 응답 */
function hang(init?: RequestInit): Promise<Response> {
  return new Promise((_, reject) => {
    const s = init?.signal;
    if (s?.aborted) return reject(s.reason);
    s?.addEventListener("abort", () => reject(s.reason ?? new DOMException("aborted", "AbortError")));
  });
}

// ---- 일치 판정 ----

test("matchKey: 공백·특수문자 제거 + 소문자", () => {
  assert.equal(matchKey(" Cafe Onion, 성수! "), "cafeonion성수");
  assert.equal(matchKey("##"), "");
});

test("namesMatch: 한쪽이 다른 쪽을 포함 (짧은 쪽 3자 이상)", () => {
  assert.ok(namesMatch("성수 파스타집", "성수파스타집"));
  assert.ok(namesMatch("어니언", "카페 어니언 성수"));
  assert.ok(namesMatch("카페 어니언 성수", "어니언"));
  assert.ok(namesMatch("CAFE Onion", "cafe onion"));
  assert.ok(namesMatch("카페", "카페")); // 같으면 길이 무관
  assert.ok(!namesMatch("어니언", "베이커리"));
  assert.ok(!namesMatch("가", "가나다라")); // 한 글자 포함은 불일치
  assert.ok(!namesMatch("카페", "카페 어니언 성수")); // 2자 포함도 불일치
  assert.ok(!namesMatch("!!", "가나"));
});

test("namesEqual: 정규화한 이름이 정확히 같을 때만", () => {
  assert.ok(namesEqual("성수 파스타집", "성수파스타집!"));
  assert.ok(namesEqual("CAFE Onion", "cafe onion"));
  assert.ok(!namesEqual("스타벅스", "스타벅스 강남R점"));
  assert.ok(!namesEqual("!!", "##"));
});

test("hasRegion: 시·도나 시·군·구를 읽을 수 있을 때만", () => {
  assert.ok(hasRegion("서울 성동구"));
  assert.ok(hasRegion("성동구 성수동"));
  assert.ok(hasRegion("부산"));
  assert.ok(!hasRegion("성수동 카페거리"));
  assert.ok(!hasRegion(" "));
  assert.ok(!hasRegion(null));
});

test("normalizeSido: 긴 이름·짧은 이름 → 짧은 이름, 시·도가 아니면 null", () => {
  assert.equal(normalizeSido("서울특별시"), "서울");
  assert.equal(normalizeSido("서울시"), "서울");
  assert.equal(normalizeSido("서울"), "서울");
  assert.equal(normalizeSido("부산광역시"), "부산");
  assert.equal(normalizeSido("경기도"), "경기");
  assert.equal(normalizeSido("강원특별자치도"), "강원");
  assert.equal(normalizeSido("전북특별자치도"), "전북");
  assert.equal(normalizeSido("경상남도"), "경남");
  assert.equal(normalizeSido("제주특별자치도"), "제주");
  assert.equal(normalizeSido("세종특별자치시"), "세종");
  assert.equal(normalizeSido("성동구"), null);
  assert.equal(normalizeSido("서울숲"), null);
});

test("parseRegion: 시·도 + 시·군·구 덩어리", () => {
  assert.deepEqual(parseRegion("서울특별시 성동구 연무장길 1"), { sido: "서울", sigungu: ["성동구"] });
  assert.deepEqual(parseRegion("경기 성남시 분당구 정자동 1"), { sido: "경기", sigungu: ["성남시", "분당구"] });
  assert.deepEqual(parseRegion("성동구 성수동"), { sido: null, sigungu: ["성동구"] });
  assert.deepEqual(parseRegion("성수동 카페거리"), { sido: null, sigungu: [] });
});

test("regionsMatch: 장소 주소에서 읽힌 시·도·시군구만 비교", () => {
  assert.ok(regionsMatch("서울특별시 성동구 성수동", "서울 성동구 연무장길 1"));
  assert.ok(!regionsMatch("서울 마포구", "서울 성동구 연무장길 1"));
  assert.ok(!regionsMatch("부산 해운대구", "서울 성동구 연무장길 1"));
  assert.ok(regionsMatch("경기 분당구 정자동", "경기 성남시 분당구 정자일로 1"));
  assert.ok(regionsMatch("성동구", "서울 성동구 연무장길 1"));
  assert.ok(!regionsMatch("마포구", "서울 성동구 연무장길 1"));
  assert.ok(regionsMatch("성수동", "서울 성동구 연무장길 1")); // 비교할 덩어리 없음
});

test("resultMatches: 지역이 확인되면 이름 포함 허용, 아니면 정확히 같은 이름만", () => {
  const r = toSearchResult(doc())!; // "성수 파스타집", "서울 성동구 연무장길 1"
  assert.ok(resultMatches({ place_name: "성수 파스타집", address: null }, r)); // 같은 이름
  assert.ok(resultMatches({ place_name: "성수파스타집", address: "성수동" }, r)); // 지역 못 읽음 + 같은 이름
  assert.ok(resultMatches({ place_name: "파스타집", address: "서울 성동구" }, r)); // 지역 일치 + 포함
  assert.ok(!resultMatches({ place_name: "파스타집", address: null }, r)); // 주소 없음 → 포함 불허
  assert.ok(!resultMatches({ place_name: "파스타집", address: "성수동" }, r)); // 지역 못 읽음 → 포함 불허
  assert.ok(resultMatches({ place_name: "파스타", address: "서울 성동구" }, { ...r, place_name: "파스타 성수" })); // 3자 포함
  assert.ok(!resultMatches({ place_name: "성수 파스타집", address: "부산 해운대구" }, r));
  assert.ok(!resultMatches({ place_name: "망원 파스타", address: null }, r));
  assert.ok(!resultMatches({ place_name: "성수 파스타집", address: "서울 성동구" }, { ...r, address: null }));
  const starbucks = { ...r, place_name: "스타벅스 강남R점", address: "서울 강남구 강남대로 390" };
  assert.ok(!resultMatches({ place_name: "스타벅스", address: null }, starbucks));
  assert.ok(resultMatches({ place_name: "스타벅스", address: "서울 강남구" }, starbucks));
  const onion = { ...r, place_name: "카페 어니언 성수", address: "서울 성동구 아차산로9길 8" };
  assert.ok(!resultMatches({ place_name: "카페", address: null }, onion));
  assert.ok(!resultMatches({ place_name: "카페", address: "서울 성동구" }, onion)); // 2자는 지역이 맞아도 포함 불허
});

// ---- 변환 ----

test("toSearchResult: 도로명 우선, 카테고리 마지막 단계, 좌표 숫자", () => {
  assert.deepEqual(toSearchResult(doc()), {
    place_name: "성수 파스타집",
    address: "서울 성동구 연무장길 1",
    category: "이탈리안",
    lat: 37.544,
    lng: 127.056,
  });
  assert.equal(toSearchResult(doc({ road_address_name: "" }))?.address, "서울 성동구 성수동2가 1-1");
  assert.equal(toSearchResult(doc({ road_address_name: "", address_name: "" }))?.address, null);
  assert.equal(toSearchResult(doc({ category_name: "" }))?.category, null);
  assert.equal(toSearchResult(doc({ category_name: "카페" }))?.category, "카페");
  assert.equal(toSearchResult(doc({ x: "" })), null);
  assert.equal(toSearchResult(doc({ y: "abc" })), null);
  assert.equal(toSearchResult(doc({ y: "91" })), null);
  assert.equal(toSearchResult(doc({ place_name: " " })), null);
  assert.equal(toSearchResult(null), null);
  assert.equal(toSearchResult([1]), null);
});

// ---- 클라이언트 ----

test("searchKeyword: URL·헤더 (키는 헤더에만), size 1~15", async () => {
  const { fetch, calls } = fakeFetch([[/dapi\.kakao\.com/, () => jsonResponse({ documents: [doc()], meta: {} })]]);
  const docs = await searchKeyword("성수 파스타", { apiKey: KEY, fetch, size: 10 });
  assert.equal(docs.length, 1);
  assert.equal(calls[0].url, `${KAKAO_KEYWORD_URL}?query=%EC%84%B1%EC%88%98+%ED%8C%8C%EC%8A%A4%ED%83%80&size=10`);
  assert.ok(!calls[0].url.includes(KEY));
  const h = calls[0].init?.headers as Record<string, string>;
  assert.equal(h.Authorization, `KakaoAK ${KEY}`);
  assert.ok(calls[0].init?.signal instanceof AbortSignal);
  assert.match(keywordSearchUrl("a", 99), /size=15$/);
  assert.match(keywordSearchUrl("a", 0), /size=1$/);
});

test("searchKeyword: HTTP 오류·형식 오류·네트워크 오류 → KakaoError, detail에 키 없음", async () => {
  const run = (h: () => Response | Promise<Response>) => searchKeyword("q", { apiKey: KEY, fetch: fakeFetch([[/kakao/, h]]).fetch });
  for (const h of [
    () => jsonResponse({ errorType: "AccessDeniedError", message: `bad key ${KEY}` }, 401),
    () => jsonResponse({ nope: 1 }),
    () => new Response("not json"),
    () => Promise.reject(new TypeError(`connect failed https://dapi.kakao.com/?k=${KEY}`)),
  ]) {
    await assert.rejects(run(h), (e: unknown) => {
      assert.ok(e instanceof KakaoError);
      assert.ok(!e.message.includes(KEY) && !(e.detail ?? "").includes(KEY), `${e.message} ${e.detail}`);
      return true;
    });
  }
});

// ---- 카테고리 검색 (주변 추천) ----

test("searchCategory: URL(x=경도·y=위도·radius 800·거리순·size 15), 키는 헤더에만, 타임아웃 signal", async () => {
  const { fetch, calls } = fakeFetch([[/dapi\.kakao\.com/, () => jsonResponse({ documents: [doc({ distance: "120" })], meta: {} })]]);
  const docs = await searchCategory("CE7", { lat: 37.544, lng: 127.056 }, { apiKey: KEY, fetch });
  assert.equal(docs.length, 1);
  assert.equal(calls[0].url, `${KAKAO_CATEGORY_URL}?category_group_code=CE7&x=127.056&y=37.544&radius=800&sort=distance&size=15`);
  assert.ok(!calls[0].url.includes(KEY));
  assert.equal((calls[0].init?.headers as Record<string, string>).Authorization, `KakaoAK ${KEY}`);
  assert.ok(calls[0].init?.signal instanceof AbortSignal);
  assert.match(categorySearchUrl("FD6", 1, 2, 800, 99), /category_group_code=FD6&x=2&y=1&radius=800&sort=distance&size=15$/);
});

test("searchCategory: 오류 → KakaoError(키 없음), 3초 타임아웃으로 끊김", async () => {
  for (const h of [
    () => jsonResponse({ message: `denied ${KEY}` }, 401),
    () => jsonResponse({ nope: 1 }),
    () => Promise.reject(new TypeError(`fail https://dapi.kakao.com/?k=${KEY}`)),
  ]) {
    await assert.rejects(searchCategory("FD6", { lat: 1, lng: 2 }, { apiKey: KEY, fetch: fakeFetch([[/kakao/, h]]).fetch }), (e: unknown) => {
      assert.ok(e instanceof KakaoError);
      assert.match(e.message, /카테고리/);
      assert.ok(!e.message.includes(KEY) && !(e.detail ?? "").includes(KEY));
      return true;
    });
  }
  // AbortSignal.timeout 타이머는 이벤트 루프를 붙잡지 않으므로(unref) 테스트 동안 루프를 살려 둔다
  const keepAlive = setTimeout(() => {}, 2000);
  try {
    const t0 = Date.now();
    await assert.rejects(searchCategory("FD6", { lat: 1, lng: 2 }, { apiKey: KEY, fetch: (_u, init) => hang(init), timeoutMs: 30 }), KakaoError);
    assert.ok(Date.now() - t0 < 1000);
  } finally {
    clearTimeout(keepAlive);
  }
});

test("toNearbySuggestion: SearchResult + distance_m(정수), distance 없으면 좌표로 계산", () => {
  assert.deepEqual(toNearbySuggestion(doc({ distance: "120.6" }), () => 999), {
    place_name: "성수 파스타집", address: "서울 성동구 연무장길 1", category: "이탈리안", lat: 37.544, lng: 127.056, distance_m: 121,
  });
  assert.equal(toNearbySuggestion(doc({ distance: "" }), () => 42.4)?.distance_m, 42);
  assert.equal(toNearbySuggestion(doc({ distance: "abc" }), () => 7)?.distance_m, 7);
  assert.equal(toNearbySuggestion({ place_name: "좌표 없음", distance: "1" }, () => 0), null);
});

// ---- 좌표 보강 ----

test("geocodePlaces: 좌표 없는 장소만 병렬 검색, 이름 맞는 첫 결과의 좌표 + 빈 주소만 채움", async () => {
  const { fetch, calls } = fakeFetch([
    [/kakao/, (url) => {
      const q = new URL(url).searchParams.get("query") ?? "";
      if (q.startsWith("성수 파스타집")) return jsonResponse({ documents: [doc({ place_name: "다른 가게" }), doc()] });
      if (q.startsWith("망원 카페")) return jsonResponse({ documents: [doc({ place_name: "망원 카페 본점", road_address_name: "서울 마포구 망원로 1", x: "126.9", y: "37.55" })] });
      return jsonResponse({ documents: [] });
    }],
  ]);
  const input = [
    place(),
    place({ place_name: "망원 카페", address: "서울 마포구 망원동", category: "카페" }),
    place({ place_name: "이미 좌표", lat: 1, lng: 2 }),
    place({ place_name: "없는 가게" }),
  ];
  const g = await geocodePlaces(input, { apiKey: KEY, fetch });
  assert.equal(calls.length, 3); // 좌표 있는 장소는 검색하지 않음
  assert.deepEqual({ filled: g.filled, targets: g.targets, failures: g.failures, timedOut: g.timedOut }, { filled: 2, targets: 3, failures: 0, timedOut: false });
  assert.deepEqual(g.places[0], { ...input[0], lat: 37.544, lng: 127.056, address: "서울 성동구 연무장길 1" });
  // 주소가 있으면 그대로, 이름·카테고리도 그대로
  assert.deepEqual(g.places[1], { ...input[1], lat: 37.55, lng: 126.9 });
  assert.deepEqual(g.places[2], input[2]);
  assert.deepEqual(g.places[3], input[3]);
  // 원본 배열은 바꾸지 않는다
  assert.equal(input[0].lat, null);
});

test("geocodePlaces: 주소 지역이 다르면 채우지 않음", async () => {
  const { fetch } = fakeFetch([[/kakao/, () => jsonResponse({ documents: [doc()] })]]);
  const g = await geocodePlaces([place({ address: "부산 해운대구 우동" })], { apiKey: KEY, fetch });
  assert.equal(g.filled, 0);
  assert.equal(g.places[0].lat, null);
});

test("geocodePlaces: 키 없음 → 호출 없이 그대로", async () => {
  const { fetch, calls } = fakeFetch([]);
  const input = [place()];
  const g = await geocodePlaces(input, { apiKey: undefined, fetch });
  assert.equal(calls.length, 0);
  assert.deepEqual(g.places, input);
  assert.deepEqual([g.filled, g.targets], [0, 1]);
});

test("geocodePlaces: 전체 시간 제한 — 끝난 검색만 쓰고 나머지는 끊는다", async () => {
  const { fetch } = fakeFetch([
    [/kakao/, (url, init) => {
      const q = new URL(url).searchParams.get("query") ?? "";
      return q.startsWith("성수") ? jsonResponse({ documents: [doc()] }) : hang(init);
    }],
  ]);
  const started = Date.now();
  const g = await geocodePlaces([place(), place({ place_name: "느린 가게" })], { apiKey: KEY, fetch, timeoutMs: 80 });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 1000, `elapsed ${elapsed}`);
  assert.equal(g.timedOut, true);
  assert.equal(g.filled, 1);
  assert.equal(g.places[0].lat, 37.544);
  assert.equal(g.places[1].lat, null);
});

test("geocodePlaces: 검색 실패는 그 장소만 그대로, detail에 키 없음", async () => {
  const { fetch } = fakeFetch([[/kakao/, () => jsonResponse({ message: `quota ${KEY}` }, 429)]]);
  const g = await geocodePlaces([place()], { apiKey: KEY, fetch });
  assert.deepEqual([g.filled, g.targets, g.failures], [0, 1, 1]);
  assert.ok(g.detail && !g.detail.includes(KEY), g.detail);
  assert.equal(g.places[0].lat, null);
});
