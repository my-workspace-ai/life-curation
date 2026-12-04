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
  pickResult,
  resultMatches,
  roadNumber,
  roadNumbers,
  sidoOf,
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
  assert.ok(resultMatches({ place_name: "성수파스타집", address: "연무장길" }, r));
  assert.ok(resultMatches({ place_name: "성수파스타집", address: "성수동" }, r));
  assert.ok(!resultMatches({ place_name: "성수파스타집", address: "강릉" }, r)); // 시·군 이름이면 결과의 시·군이 같아야 한다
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

// ---- 지역 확인 ----

const at = (name: string, road: string, jibun = road, o: Record<string, string> = {}) => doc({ place_name: name, road_address_name: road, address_name: jibun, ...o });
const pick = (place_name: string, address: string | null, ...docs: unknown[]) => pickResult({ place_name, address }, docs)?.address ?? null;

test("pickResult: 시·군 이름은 결과와 같아야 하고 그 밖의 낱말은 고르는 데 사용한다", () => {
  const busan = at("할머니국수", "부산 중구 광복로 1", "부산 중구 남포동1가 1");
  const gangneung = at("할머니국수", "강원특별자치도 강릉시 임영로 1", "강원특별자치도 강릉시 명주동 1");
  for (const a of ["강릉", "경주 황리단길", "강릉초당", "전주한옥마을", "울릉도", "경기광주"]) assert.equal(pick("할머니국수", a, busan), null, a);
  assert.equal(pick("할머니국수", "성수동", busan), "부산 중구 광복로 1"); // 같은 이름이 한 지역에만 있다
  assert.equal(pick("할머니국수", "성수동", busan, gangneung), null);
  assert.equal(pick("할머니국수", "명주동", busan, gangneung), "강원특별자치도 강릉시 임영로 1");
  assert.equal(pick("할머니국수", "강릉", busan, gangneung), "강원특별자치도 강릉시 임영로 1");
  assert.equal(pick("할머니국수", "강릉 여행", gangneung), "강원특별자치도 강릉시 임영로 1");
  assert.equal(pick("할머니국수", "남포동", busan), "부산 중구 광복로 1"); // 동 이름은 지번 주소에만 있다
  assert.equal(pick("할머니국수", "해운대", at("할머니국수", "부산 해운대구 중동로 1")), "부산 해운대구 중동로 1");
  assert.equal(pick("할머니국수", "성수역", at("할머니국수", "서울 성동구 연무장길 1", "서울 성동구 성수동2가 1")), "서울 성동구 연무장길 1");
  // 같은 동 이름이 여러 도시에 있으면 알 수 없다
  assert.equal(pick("할머니국수", "중앙동", at("할머니국수", "부산 중구 a길 1", "부산 중구 중앙동1가 1"), at("할머니국수", "강원특별자치도 강릉시 b길 1", "강원특별자치도 강릉시 중앙동 1")), null);
});

test("pickResult: 광주시와 제주시", () => {
  const metro = at("온천집", "광주 동구 충장로 1");
  const gyeonggi = at("온천집", "경기 광주시 오포로 1", "경기 광주시 오포읍 1");
  assert.equal(pick("온천집", "광주시 오포읍", metro, gyeonggi), "경기 광주시 오포로 1");
  assert.equal(pick("온천집", "광주시 오포읍", metro), null);
  assert.equal(pick("온천집", "광주시 동구", gyeonggi, metro), "광주 동구 충장로 1");
  assert.equal(pick("온천집", "광주 동구", gyeonggi, metro), "광주 동구 충장로 1");
  assert.equal(pick("온천집", "제주시 애월읍", at("온천집", "제주특별자치도 서귀포시 a로 1"), at("온천집", "제주특별자치도 제주시 애월로 1")), "제주특별자치도 제주시 애월로 1");
  assert.deepEqual([sidoOf("광주시"), sidoOf("광주시", "북구"), sidoOf("광주"), sidoOf("제주시"), sidoOf("제주도")], [null, "광주", "광주", null, "제주"]);
});

test("pickResult: 주소가 없으면 같은 이름이 한 지역에만 있을 때", () => {
  const a = at("난포", "서울 성동구 a길 1");
  const b = at("난포", "부산 중구 b길 1");
  const c = at("난포", "서울 마포구 c길 1");
  assert.equal(pick("난포", null, a), "서울 성동구 a길 1");
  assert.equal(pick("난포", null, a, at("난포", "서울 성동구 d길 3")), "서울 성동구 a길 1");
  assert.equal(pick("난포", null, a, b), null);
  assert.equal(pick("난포", " ", a, c), null);
  assert.equal(pick("난포", null, at("난포 부산점", "부산 중구 b길 1"), a), "서울 성동구 a길 1"); // 이름이 다르면 세지 않는다
  // 시·도만 있고 다음 낱말이 결과 주소에 없을 때도 같다
  assert.equal(pick("난포", "서울 성수동", at("난포", "서울 성동구 a길 1", "서울 성동구 성수동1가 1"), c), "서울 성동구 a길 1");
  assert.equal(pick("난포", "서울 홍대", a, c), null);
  assert.equal(pick("난포", "서울 홍대", c, b), "서울 마포구 c길 1");
  assert.equal(pick("난포", "중구", at("난포", "서울 중구 a길 1"), at("난포", "부산 중구 b길 1")), null);
  assert.equal(pick("난포", "중구", at("난포", "서울 중구 a길 1")), "서울 중구 a길 1");
});

test("pickResult: 도로명과 번호가 양쪽에 있으면 같아야 하고 이름이 같은 결과가 먼저", () => {
  const gangnam = at("스타벅스 강남R점", "서울 강남구 강남대로 390");
  assert.equal(pick("스타벅스", "서울 강남구 테헤란로 521", gangnam), null);
  assert.equal(pick("스타벅스", "서울 강남구 강남대로 390 1층", gangnam), "서울 강남구 강남대로 390");
  assert.equal(pick("스타벅스", "서울 강남구 역삼동 1", gangnam), "서울 강남구 강남대로 390"); // 한쪽에만 있으면 비교하지 않는다
  assert.equal(pick("명동교자", "서울 중구", at("명동교자 신관", "서울 중구 명동10길 1"), at("명동교자", "서울 중구 명동10길 29")), "서울 중구 명동10길 29");
  assert.equal(pick("명동교자 본점", "서울 중구", at("명동교자 본점 주차장", "서울 중구 명동10길 2")), null);
  assert.equal(pick("올리브영", "경기 성남시 분당구", at("올리브영 모란점", "경기 성남시 수정구 a로 1")), null);
  assert.deepEqual(["아차산로 9길 8", "서울 성동구 아차산로9길 8, 2층", "강남대로 지하 396", "을지로3가 5", "구로2동 3", "을지로 12가", "테헤란로 5층", null].map(roadNumber),
    ["아차산로9길 8", "아차산로9길 8", "강남대로 396", null, null, null, null, null]);
});

test("geocodePlaces: 원래 주소에 지역이 없으면 결과 주소로 바꾸고 있으면 그대로", async () => {
  const run = async (address: string) => {
    const { fetch } = fakeFetch([[/kakao/, () => jsonResponse({ documents: [doc()] })]]);
    return (await geocodePlaces([place({ address })], { apiKey: KEY, fetch })).places[0];
  };
  const got = async (address: string) => { const p = await run(address); return [p.address, p.lat]; };
  assert.deepEqual(await got("성수동"), ["서울 성동구 연무장길 1", 37.544]);
  assert.deepEqual(await got("성동구 성수동"), ["성동구 성수동", 37.544]);
  // 지역을 확인하지 못했거나 한글이 아니면 원문을 남긴다
  for (const a of ["해운대", "2층", "Seongdong-gu, Seoul", "18-8, Seoulsup 4-gil, Seongdong-gu, Seoul"]) assert.deepEqual(await got(a), [a, 37.544]);
  assert.deepEqual(await got("강릉"), ["강릉", null]);
});

// ---- 확실히 다를 때만 거절한다 ----

test("pickResult: 주소 표기가 달라도 같은 가게를 채운다", () => {
  const nanpo = at("난포", "서울 성동구 서울숲4길 18-8", "서울 성동구 성수동1가 668-41");
  for (const a of [
    "서울 성동구 서울숲 4길 18-8", "서울숲", "서울숲역 3번 출구", "Seongdong-gu, Seoul", "Seoul, Korea", "Seongsu-dong", "South Korea",
    "18-8, Seoulsup 4-gil, Seongdong-gu, Seoul", "1F, 12, Seongsu-ro, Seoul",
    "📍 서울 성동구 서울숲4길 18-8", "📍서울 성동구 서울숲4길 18-8", "주소: 서울 성동구 서울숲4길 18-8", "본점: 서울 성동구", "매장 주소 : 서울 성동구", "서울/성수", "서울,성수동", "#성수동", "서울성동구 서울숲4길 18-8",
    "서울 성동구 서울숲4길 18", "서울 성동구 서울숲4길 18 - 8", "서울 성동구 왕십리로 1-5", "서울 성동구 도보로 5분", "서울 성동구 성수역에서 도보로 5분", "서울 홍대입구", "홍대", "서울시내", "2층", "강남점",
  ]) assert.equal(pick("난포", a, nanpo), "서울 성동구 서울숲4길 18-8", a);
  for (const a of ["서울 마포구", "부산 성동구", "강릉", "경기광주", "강릉초당"]) assert.equal(pick("난포", a, nanpo), null, a);

  const same = (name: string, a: string, road: string, jibun = road) => assert.equal(pick(name, a, at(name, road, jibun)), road, `${name} | ${a}`);
  for (const a of ["제주공항 근처", "Jeju", "제주도 제주시", "제주 동문시장 근처"]) same("우진해장국", a, "제주특별자치도 제주시 서사로 11");
  same("송정떡갈비", "전라도 광주", "광주 광산구 광산로29번길 1");
  for (const a of ["경기광주", "경기 광주", "광주시 곤지암읍"]) same("최미자소머리국밥", a, "경기 광주시 곤지암읍 도척로 58");
  for (const a of ["강릉초당", "강릉", "강원 강릉 초당동"]) same("초당버거", a, "강원특별자치도 강릉시 초당원길 1");
  same("한옥집", "전주한옥마을", "전북특별자치도 전주시 완산구 어진길 1");
  same("교토가츠규", "판교", "경기 성남시 분당구 정자일로 1");
  same("온", "Busan", "부산 해운대구 구남로 1");
  for (const a of ["종로3가", "을지로"]) same("을지면옥", a, "서울 종로구 삼일대로30길 12");
  same("칼국수", "강화도", "인천 강화군 a로 1");
  same("칼국수", "울릉도", "경북 울릉군 a로 1");
  same("칼국수", "거제도", "경남 거제시 a로 1");
  same("칼국수", "일산", "경기 고양시 일산동구 a로 1");
  same("칼국수", "테헤란로 1길 5", "서울 강남구 테헤란로1길 5");
  same("칼국수", "서울 마포구 와우산로29길 14-1", "서울 마포구 와우산로29길 14");
  same("칼국수", "부산 수영구 광안해변로 219번가길 3", "부산 수영구 광안해변로219번가길 3");
  same("칼국수", "서울 용산구 한강대로 100가길 5", "서울 용산구 한강대로100가길 5");
  same("온", "경기 하남시 미사지구", "경기 하남시 미사강변로 1");
  same("온", "경기 김포시 한강신도시", "경기 김포시 김포한강로 1");
  same("온", "인천 서구 청라국제도시", "인천 서구 청라대로 1");
  same("온", "서울 마포구 홍대입구", "서울 마포구 동교로 1");
  // 다른 도시의 동네나 시설 이름일 수 있으면 시·군으로 판정하지 않는다
  for (const a of ["영주동", "안양천", "김포공항", "영동시장", "화성행궁"]) same("온", a, "서울 강남구 a로 1");
});

test("pickResult: 확실히 다른 지역과 구별할 수 없는 같은 이름은 채우지 않는다", () => {
  const dongnam = at("칼국수", "충남 천안시 동남구 a로 1");
  assert.equal(pick("칼국수", "충남 천안시 서북구", dongnam), null);
  assert.equal(pick("칼국수", "충남 천안시", dongnam), "충남 천안시 동남구 a로 1");
  assert.equal(pick("칼국수", "경기 수원시 팔달구", at("칼국수", "경기 수원시 a로 1")), "경기 수원시 a로 1");
  const seoul = at("난포", "서울 성동구 a길 1");
  const busan = at("난포", "부산 중구 b길 1");
  for (const a of ["Seoul", "홍대", "2층"]) assert.equal(pick("난포", a, seoul, busan), null, a);
  assert.equal(pick("난포", "서울", seoul, at("난포", "서울 강남구 c길 1")), "서울 성동구 a길 1");
  assert.equal(pick("국수", "고성", at("국수", "강원특별자치도 고성군 a길 1"), at("국수", "경남 고성군 a길 1")), null);
  assert.equal(pick("국수", "경남 고성", at("국수", "강원특별자치도 고성군 a길 1"), at("국수", "경남 고성군 a길 1")), "경남 고성군 a길 1");
});

test("pickResult: 광주시는 광주광역시와 경기 광주시 둘 다 허용", () => {
  const metro = at("온", "광주 동구 동명로 1", "광주 동구 동명동 1");
  const gyeonggi = at("온", "경기 광주시 오포로 1", "경기 광주시 오포읍 1");
  for (const a of ["광주시", "광주시 동명동", "광주시 상무지구"]) assert.equal(pick("온", a, metro), "광주 동구 동명로 1", a);
  assert.equal(pick("온", "광주시", metro, gyeonggi), null);
  assert.equal(pick("온", "광주시 동명동", gyeonggi, metro), "광주 동구 동명로 1");
  assert.equal(pick("온", "광주시 상무지구", gyeonggi, metro), null);
  assert.equal(pick("온", "광주시 곤지암읍", metro), null); // 광역시에는 읍이 없다
});

test("pickResult: 도로명 번호는 여러 곳 가운데 고르거나 부분 일치를 거를 때만", () => {
  const a = at("난포", "서울 성동구 왕십리로 1");
  const b = at("난포", "서울 성동구 성수이로 7");
  assert.equal(pick("난포", "서울 성동구 성수이로7", a, b), "서울 성동구 성수이로 7");
  assert.equal(pick("난포", "서울 성동구 연무장길 9", a), "서울 성동구 왕십리로 1");
  assert.equal(pick("난포", "서울 성동구 연무장길 9", a, b), null);
  assert.equal(pick("스타벅스", "서울 강남구 테헤란로 521", at("스타벅스 강남R점", "서울 강남구 강남대로 390"), at("스타벅스 파르나스점", "서울 강남구 테헤란로 521")), "서울 강남구 테헤란로 521");
  assert.deepEqual(["도보로 5분", "광안해변로 219번가길 3", "한강대로 100가길 5", "구남로 1번지", "서울숲4길 18 - 8"].map(roadNumber), [null, "광안해변로219번가길 3", "한강대로100가길 5", "구남로 1", "서울숲4길 18-8"]);
});

test("pickResult: 같은 도로의 본번이 같으면 같은 번호이고 번호가 여럿이면 하나만 맞아도 받는다", () => {
  const branch = at("온도카페 성수점", "서울 성동구 연무장길 8", "서울 성동구 성수동2가 320-1");
  assert.equal(pick("온도카페", "서울 성동구 연무장길 8-1", branch), "서울 성동구 연무장길 8");
  assert.equal(pick("온도카페", "서울 성동구 연무장길 8", at("온도카페 성수점", "서울 성동구 연무장길 8-1")), "서울 성동구 연무장길 8-1");
  for (const a of ["서울 성동구 연무장길 80", "서울 성동구 연무장길 18", "서울 성동구 연무장9길 8", "서울 성동구 성수이로 8-1"]) assert.equal(pick("온도카페", a, branch), null, a);
  // 번호까지 같은 곳이 먼저
  assert.equal(pick("온도카페", "서울 성동구 연무장길 8", at("온도카페 별관", "서울 성동구 연무장길 8-1"), branch), "서울 성동구 연무장길 8");
  const two = at("온도카페 연남점", "서울 마포구 동교로 201");
  for (const a of ["서울 마포구 동교로 200, 동교로 201", "서울 마포구 동교로 201 / 동교로 200", "서울 마포구 동교로 200 (성미산로 5), 동교로 201-3"]) assert.equal(pick("온도카페", a, two), "서울 마포구 동교로 201", a);
  assert.equal(pick("온도카페", "서울 마포구 동교로 200, 동교로 202", two), null);
  assert.equal(pick("온도카페", "서울 강남구 역삼동 (테헤란로 5)", at("온도카페 역삼점", "서울 강남구 테헤란로 7")), null);
  assert.deepEqual(roadNumbers("서울 마포구 동교로 200, 성미산로 5-1 도보로 5분"), ["동교로 200", "성미산로 5-1"]);
});

test("pickResult: 시·도 없이 시·군·구만 있으면 남은 낱말로 먼저 고른 뒤 지역 수를 센다", () => {
  const gangwon = at("온도카페", "강원특별자치도 고성군 토성면 토성로 1", "강원특별자치도 고성군 토성면 교암리 1");
  const gyeongnam = at("온도카페", "경남 고성군 고성읍 성내로 1", "경남 고성군 고성읍 성내리 1");
  assert.match(pick("온도카페", "고성군 토성면", gangwon, gyeongnam) ?? "", /^강원/);
  assert.match(pick("온도카페", "고성군 고성읍", gangwon, gyeongnam) ?? "", /^경남/);
  assert.equal(pick("온도카페", "고성군", gangwon, gyeongnam), null);
  assert.equal(pick("온도카페", "고성군 바닷가", gangwon, gyeongnam), null);
  const seoul = at("온도카페", "서울 중구 을지로 1", "서울 중구 을지로1가 1");
  const daegu = at("온도카페", "대구 중구 동성로 1", "대구 중구 동성로1가 1");
  const busan = at("온도카페", "부산 중구 을지로 9", "부산 중구 중앙동 1");
  assert.equal(pick("온도카페", "중구 을지로", daegu, seoul), "서울 중구 을지로 1");
  assert.equal(pick("온도카페", "중구 동성로1가", seoul, daegu), "대구 중구 동성로 1");
  assert.equal(pick("온도카페", "중구 을지로", daegu, seoul, busan), null); // 낱말이 두 도시에 다 있다
  assert.equal(pick("온도카페", "중구 을지로", at("온도카페", "서울 종로구 을지로 1"), at("온도카페", "서울 강남구 a로 1")), null);
  assert.equal(pick("온도카페", "중구 을지로", daegu, at("온도카페 을지로점", "서울 중구 을지로 1")), "서울 중구 을지로 1");
});

test("pickResult: QA 주소 표", () => {
  const doc = at;
  const S = at("카페온도 성수점", "서울 성동구 연무장길 8", "서울 성동구 성수동2가 320-1");
  const rows: [string, string, ReturnType<typeof at>[], string | null][] = [
    ["카페온도", "서울 성동구 연무장길 8", [S], "서울 성동구 연무장길 8"],
    ["카페온도", "서울 성동구 연무장길 8-1", [S], "서울 성동구 연무장길 8"],
    ["카페온도", "서울 성동구 연무장길8 1층", [S], "서울 성동구 연무장길 8"],
    ["카페온도", "서울시 성동구 성수동2가 320-1", [S], "서울 성동구 연무장길 8"],
    ["카페온도", "성수동 연무장길 8", [S], null],
    ["카페온도", "서울 성동구 성수이로 20", [S], null],
    ["카페온도 성수점", "서울 성동구 성수이로 20", [S], "서울 성동구 연무장길 8"],
    ["카페온도", "서울특별시 성동구", [S], "서울 성동구 연무장길 8"],
    ["카페온도", "서울숲 근처", [S], null],
    ["카페온도", "성수역 3번 출구", [S], null],
    ["카페온도 성수점", "성수역 3번 출구", [S], "서울 성동구 연무장길 8"],
    ["카페온도 성수점", "📍서울 성동구 연무장길 8, 1층", [S], "서울 성동구 연무장길 8"],
    ["카페온도 성수점", "Seoul Seongdong-gu", [S], "서울 성동구 연무장길 8"],
    ["한밭식당", "대구 중구 동성로 1", [doc("한밭식당", "대구 중구 동성로 1", "대구 중구 동성로1가 1")], "대구 중구 동성로 1"],
    ["한밭식당", "전라북도 전주시 완산구 1", [doc("한밭식당", "전북특별자치도 전주시 완산구 은행로 1", "전북특별자치도 전주시 완산구 교동 1")], "전북특별자치도 전주시 완산구 은행로 1"],
    ["한밭식당", "강원도 강릉시 초당동", [doc("한밭식당", "강원특별자치도 강릉시 초당순두부길 1", "강원특별자치도 강릉시 초당동 1")], "강원특별자치도 강릉시 초당순두부길 1"],
    ["한밭식당", "제주도 서귀포시 성산읍", [doc("한밭식당", "제주특별자치도 서귀포시 성산읍 일출로 1", "제주특별자치도 서귀포시 성산읍 성산리 1")], "제주특별자치도 서귀포시 성산읍 일출로 1"],
    ["한밭식당", "세종시 나성동", [doc("한밭식당", "세종특별자치시 나성로 1", "세종특별자치시 나성동 1")], "세종특별자치시 나성로 1"],
    ["한밭식당", "세종특별자치시 조치원읍", [doc("한밭식당", "세종특별자치시 조치원읍 새내로 1", "세종특별자치시 조치원읍 원리 1")], "세종특별자치시 조치원읍 새내로 1"],
    ["한밭식당", "경기 부천시 원미구 중동", [doc("한밭식당", "경기 부천시 원미구 길주로 1", "경기 부천시 원미구 중동 1")], "경기 부천시 원미구 길주로 1"],
    ["한밭식당", "경기 화성시 동탄", [doc("한밭식당", "경기 화성시 동탄구 동탄대로 1", "경기 화성시 동탄구 오산동 1")], "경기 화성시 동탄구 동탄대로 1"],
    ["한밭식당", "서울 종로 익선동", [doc("한밭식당", "서울 종로구 돈화문로11다길 1", "서울 종로구 익선동 1")], "서울 종로구 돈화문로11다길 1"],
    ["한밭식당", "서울 종로구 익선동 수표로28길 33-12", [doc("한밭식당", "서울 종로구 수표로28길 33-12", "서울 종로구 익선동 1")], "서울 종로구 수표로28길 33-12"],
    ["한밭식당", "부산 해운대", [doc("한밭식당", "부산 해운대구 구남로 1", "부산 해운대구 우동 1")], "부산 해운대구 구남로 1"],
    ["한밭식당", "부산 광안리", [doc("한밭식당", "부산 수영구 광안해변로 1", "부산 수영구 광안동 1")], "부산 수영구 광안해변로 1"],
    ["한밭식당", "부산 광안리", [doc("한밭식당 광안점", "부산 수영구 광안해변로 1", "부산 수영구 광안동 1")], null],
    ["한밭식당", "경주 황리단길", [doc("한밭식당", "경북 경주시 포석로 1", "경북 경주시 황남동 1")], "경북 경주시 포석로 1"],
    ["한밭식당", "경주 황리단길", [doc("한밭식당 황리단길점", "경북 경주시 포석로 1", "경북 경주시 황남동 1")], null],
    ["한밭식당", "경북 경주시 황리단길", [doc("한밭식당 황리단길점", "경북 경주시 포석로 1", "경북 경주시 황남동 1")], "경북 경주시 포석로 1"],
    ["한밭식당", "수원시 팔달구 행궁동", [doc("한밭식당", "경기 수원시 팔달구 화서문로 1", "경기 수원시 팔달구 장안동 1")], "경기 수원시 팔달구 화서문로 1"],
    ["한밭식당", "고성군 토성면", [doc("한밭식당", "강원특별자치도 고성군 토성면 1", "강원특별자치도 고성군 토성면 교암리 1"),doc("한밭식당", "경남 고성군 고성읍 1", "경남 고성군 고성읍 1")], "강원특별자치도 고성군 토성면 1"],
    ["한밭식당", "중구 을지로", [doc("한밭식당", "서울 중구 을지로 1", "서울 중구 을지로1가 1"),doc("한밭식당", "대구 중구 1", "대구 중구 1")], "서울 중구 을지로 1"],
    ["한밭식당", "포항시 북구", [doc("한밭식당", "경북 포항시 북구 1", "경북 포항시 북구 1")], "경북 포항시 북구 1"],
    ["한밭식당", "창원 마산합포구 오동동", [doc("한밭식당", "경남 창원시 마산합포구 1", "경남 창원시 마산합포구 오동동 1")], "경남 창원시 마산합포구 1"],
    ["한밭식당", "경기도 광주", [doc("한밭식당", "경기 광주시 중앙로 1", "경기 광주시 경안동 1")], "경기 광주시 중앙로 1"],
    ["한밭식당", "광주 동구 동명동", [doc("한밭식당", "광주 동구 동명로 1", "광주 동구 동명동 1")], "광주 동구 동명로 1"],
    ["한밭식당", "광주 동명동", [doc("한밭식당 동명점", "광주 동구 동명로 1", "광주 동구 동명동 1")], "광주 동구 동명로 1"],
    ["한밭식당", "서울 강남구 테헤란로 123길 5", [doc("한밭식당 본점", "서울 강남구 테헤란로123길 5", "서울 강남구 삼성동 1")], "서울 강남구 테헤란로123길 5"],
    ["한밭식당", "서울 강남구 테헤란로 123 (역삼동)", [doc("한밭식당 본점", "서울 강남구 테헤란로 123", "서울 강남구 역삼동 1")], "서울 강남구 테헤란로 123"],
    ["한밭식당", "서울 영등포구 문래동3가 54", [doc("한밭식당 문래점", "서울 영등포구 도림로 1", "서울 영등포구 문래동3가 54")], "서울 영등포구 도림로 1"],
    ["한밭식당", "서울 중구 을지로3가 12-3", [doc("한밭식당 본점", "서울 중구 충무로 9", "서울 중구 을지로3가 12-3")], "서울 중구 충무로 9"],
    ["한밭식당", "서울 마포구 동교로 200, 동교로 201", [doc("한밭식당 연남점", "서울 마포구 동교로 201", "서울 마포구 연남동 1")], "서울 마포구 동교로 201"],
    ["한밭식당", "서울 마포구 와우산로 29길 5", [doc("한밭식당 홍대점", "서울 마포구 와우산로29길 5", "서울 마포구 서교동 1")], "서울 마포구 와우산로29길 5"],
    ["스타벅스", "서울 강남구", [doc("스타벅스 강남R점", "서울 강남구 강남대로 1", "서울 강남구 역삼동 1"),doc("스타벅스 역삼점", "서울 강남구 2", "서울 강남구 역삼동 2")], "서울 강남구 강남대로 1"],
    ["스타벅스", "서울", [doc("스타벅스 강남R점", "서울 강남구 강남대로 1", "서울 강남구 역삼동 1"),doc("스타벅스 역삼점", "서울 종로구 2", "서울 종로구 2")], null],
    ["한밭식당", "서울 을지로", [doc("한밭식당", "서울 중구 충무로 9", "서울 중구 을지로3가 12-3"),doc("한밭식당", "서울 강남구 1", "서울 강남구 역삼동 1")], "서울 중구 충무로 9"],
    ["한밭식당", "전남 여수", [doc("한밭식당 여수점", "전남 여수시 중앙로 1", "전남 여수시 중앙동 1")], "전남 여수시 중앙로 1"],
    ["한밭식당", "여수", [doc("한밭식당 여수점", "전남 여수시 중앙로 1", "전남 여수시 중앙동 1")], null],
    ["한밭식당", "용인시 수지구", [doc("한밭식당 수지점", "경기 용인시 수지구 1", "경기 용인시 수지구 1")], "경기 용인시 수지구 1"],
    ["한밭식당", "성남시 판교", [doc("한밭식당 판교점", "경기 성남시 분당구 판교역로 1", "경기 성남시 분당구 백현동 1")], "경기 성남시 분당구 판교역로 1"],
    ["한밭식당", "경기 안양시 안양예술공원", [doc("한밭식당", "경기 안양시 만안구 예술공원로 1", "경기 안양시 만안구 안양동 1")], "경기 안양시 만안구 예술공원로 1"],
    ["한밭식당", "경남 남해", [doc("한밭식당", "경남 남해군 삼동면 1", "경남 남해군 삼동면 1")], "경남 남해군 삼동면 1"],
    ["한밭식당", "남해", [doc("한밭식당", "경남 남해군 삼동면 1", "경남 남해군 삼동면 1")], "경남 남해군 삼동면 1"],
    ["한밭식당", "속초 영랑호", [doc("한밭식당", "강원특별자치도 속초시 영랑호반길 1", "강원특별자치도 속초시 영랑동 1")], "강원특별자치도 속초시 영랑호반길 1"],
    ["한밭식당", "양양 서피비치", [doc("한밭식당", "강원특별자치도 양양군 현북면 1", "강원특별자치도 양양군 현북면 중광정리 1")], "강원특별자치도 양양군 현북면 1"],
    ["한밭식당", "파주 헤이리", [doc("한밭식당", "경기 파주시 탄현면 1", "경기 파주시 탄현면 1")], "경기 파주시 탄현면 1"],
    ["한밭식당", "서울 강남구 역삼동 (테헤란로 5)", [doc("한밭식당 역삼점", "서울 강남구 테헤란로 7", "서울 강남구 역삼동 1")], null],
  ];
  for (const [name, address, docs, want] of rows) assert.equal(pick(name, address, ...docs), want, `${name} / ${address}`);
});

test("pickResult: 시·도와 동네를 붙여 쓴 주소", () => {
  const jeju = at("카페 온도", "제주특별자치도 제주시 애월읍 애월로 1");
  const seogwipo = at("카페 온도", "제주특별자치도 서귀포시 성산읍 일출로 1");
  const gwangju = at("카페 온도", "광주 남구 백서로 1", "광주 남구 양림동 1");
  const seoul = at("카페 온도", "서울 강남구 강남대로 1");
  for (const a of ["제주성산", "제주도성산"]) {
    assert.match(pick("카페 온도", a, jeju, seogwipo) ?? "", /서귀포시/, a);
    assert.equal(pick("카페 온도", a, seoul), null, a);
  }
  assert.match(pick("카페 온도", "제주중문", seogwipo) ?? "", /서귀포시/);
  assert.equal(pick("카페 온도", "제주중문", jeju, seogwipo), null);
  for (const a of ["광주양림", "광주동명", "광주양림동"]) assert.match(pick("카페 온도", a, seoul, gwangju) ?? "", /^광주 남구/, a);
  assert.match(pick("카페 온도", "광주곤지암", at("카페 온도", "경기 광주시 곤지암읍 도척로 1")) ?? "", /^경기 광주시/);
});

test("pickResult: 시·도 뒤의 낱말이 지점 이름에 있으면 포함 관계를 받는다", () => {
  for (const [a, branch, road] of [
    ["서울 홍대", "홍대점", "서울 마포구 와우산로 1"], ["부산 서면", "서면점", "부산 부산진구 서전로 1"], ["서울 가로수길", "가로수길점", "서울 강남구 압구정로 1"],
    ["경기 판교", "판교점", "경기 성남시 분당구 판교역로 1"], ["서울 잠실 롯데월드몰", "잠실점", "서울 송파구 올림픽로 300"],
  ]) assert.equal(pick("카페 온도", a, at(`카페 온도 ${branch}`, road)), road, a);
  const hongdae = (road: string) => at("카페 온도 홍대점", road);
  assert.equal(pick("카페 온도", "서울 홍대", hongdae("서울 마포구 와우산로 1"), hongdae("서울 서대문구 신촌로 1")), null);
  assert.equal(pick("카페 온도", "서울 홍대", at("카페 온도 강남점", "서울 강남구 강남대로 1")), null);
  assert.equal(pick("홍대 온도", "서울 홍대", at("홍대 온도 강남점", "서울 강남구 강남대로 1")), null);
  assert.equal(pick("카페 온도", "서울 홍대 와우산로 9", hongdae("서울 마포구 와우산로 1")), null);
});
