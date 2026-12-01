// QA E2E: places[] · 지도 링크 · 위치 태그 · 썸네일 경계 입력 (0a67905, 964df4a, e223e4f 검증)
// 공유 URL → handleAnalyze(가짜 fetch) → 응답 → 앱 placesOf/safe* 까지. QA가 찾은 문제(서로게이트, 잡담 속 배열, 지역 태그)의 회귀 테스트 포함.
import { test } from "node:test";
import assert from "node:assert/strict";
import { placesOf, safeHttpsUrl, safeMapUrl } from "../../app/src/lib/analyzeClient.ts";
import { normalizePlaces, parseJsonFromText } from "../../supabase/functions/_shared/claude.ts";
import { attachLocation } from "../../supabase/functions/_shared/places.ts";
import { ANTHROPIC_KEY, HIKERAPI_KEY, YOUTUBE_KEY, YT_ID, claudeText, json, shareToAnalyze } from "./helpers.ts";

const IG_REEL = "https://www.instagram.com/reel/C9xYz_1AbC/?igsh=abc";
const YT_SHORTS = `https://youtube.com/shorts/${YT_ID}?si=x`;

function claudePlaces(places: unknown[]): () => Response {
  return () => claudeText(JSON.stringify({ places }));
}

// ---------------------------------------------------------------------------
// 지도 링크: Claude 가 만든 장소명으로 URL 주입 시도 → 호스트·경로 고정
// ---------------------------------------------------------------------------
const NASTY_NAMES = [
  "가게/../../evil?x=1#frag",
  "javascript:alert(1)",
  "A & B, 성수점",
  "https://evil.example.com/",
  "%2F%3F 인코딩된척",
  "@evil.com",
  "줄\n바꿈\t탭",
];

for (const name of NASTY_NAMES) {
  test(`지도 링크 주입 불가: place_name=${JSON.stringify(name)} → 호스트·경로 접두 고정, 앱 safeMapUrl 통과`, async () => {
    const r = await shareToAnalyze(IG_REEL, {
      claude: claudePlaces([{ place_name: name, address: "서울 성동구 성수동" }]),
      hikerapi: () => json({ caption_text: "캡션", location: { name, address: null, city: null, lat: 37.5, lng: 127.05 } }),
    });
    assert.equal(r.status, 200);
    const p = r.body.places[0];
    const naver = new URL(p.naver_map_url);
    const kakao = new URL(p.kakao_map_url);
    assert.equal(naver.origin, "https://map.naver.com");
    assert.equal(kakao.origin, "https://map.kakao.com");
    assert.ok(naver.pathname.startsWith("/p/search/"));
    assert.ok(kakao.pathname.startsWith("/link/map/") || kakao.pathname.startsWith("/link/search/"));
    assert.equal(naver.hash, "");
    assert.equal(kakao.hash, "");
    assert.equal(kakao.search, "", "카카오 링크에 쿼리가 끼어들면 안 됨");
    // 네이버 쿼리는 좌표 c= 하나뿐
    assert.deepEqual([...naver.searchParams.keys()], ["c"]);
    // 카카오 핀: 경로 마지막 조각이 정확히 "이름,위도,경도" 3개
    assert.equal(decodeURIComponent(kakao.pathname.slice("/link/map/".length)).split(",").length, 3);
    // 앱이 버튼을 보여 준다
    const [app] = placesOf(r.body);
    assert.equal(app.naver_map_url, p.naver_map_url);
    assert.equal(app.kakao_map_url, p.kakao_map_url);
  });
}

test("앱 safeMapUrl: 비슷한 호스트·우회 형태는 모두 거부", () => {
  const bad = [
    "https://map.naver.com.evil.com/p/search/a",
    "https://evil.com/?u=https://map.naver.com/",
    "https://map.naver.com@evil.com/p/search/a",
    "https://user:pw@map.naver.com/p/search/a",
    "http://map.naver.com/p/search/a",
    "https://map.naver.com:8443/p/search/a",
    "//map.naver.com/p/search/a",
    "intent://map.naver.com#Intent;end",
    "nmap://search?query=a",
    " javascript:alert(1)",
    "",
    null,
    42,
  ];
  for (const v of bad) assert.equal(safeMapUrl(v, "map.naver.com"), null, String(v));
  // 대문자 호스트는 URL 이 정규화하므로 허용 (원문 그대로 반환)
  assert.equal(safeMapUrl("https://MAP.NAVER.COM/p/search/a", "map.naver.com"), "https://MAP.NAVER.COM/p/search/a");
});

// ---------------------------------------------------------------------------
// 위치 태그 → 이름 맞는 장소 하나에만 좌표, result 에는 좌표 없음
// ---------------------------------------------------------------------------
test("Instagram 위치 태그: 여러 장소 중 이름 맞는 두 번째에만 좌표·태그 주소, 나머지는 검색 링크", async () => {
  const r = await shareToAnalyze(IG_REEL, {
    claude: claudePlaces([
      { place_name: "대림창고", address: "서울 성동구" },
      { place_name: "어니언 성수", address: null },
      { place_name: "할아버지공장", address: null },
    ]),
    hikerapi: () =>
      json({
        caption_text: "성수 카페 3곳",
        location: { name: "어니언 성수점", address: "서울 성동구 아차산로9길 8", city: "Seoul", lat: "37.5447", lng: "127.0582" },
      }),
  });
  assert.equal(r.status, 200);
  const [a, b, c] = r.body.places;
  // "어니언성수" ⊂ "어니언성수점" → 포함 일치
  assert.deepEqual([a.lat, a.lng, c.lat, c.lng], [null, null, null, null]);
  assert.equal(b.lat, 37.5447);
  assert.equal(b.lng, 127.0582);
  assert.equal(b.address, "서울 성동구 아차산로9길 8");
  assert.ok(b.kakao_map_url.startsWith("https://map.kakao.com/link/map/"));
  assert.ok(a.kakao_map_url.startsWith("https://map.kakao.com/link/search/"));
  // deprecated result = places[0], 좌표·링크 없음
  assert.deepEqual(Object.keys(r.body.result).sort(), ["address", "category", "mood", "place_name", "recommended_menu"]);
  assert.equal(r.body.result.place_name, "대림창고");
});

test("Instagram 위치 태그 좌표가 이상하면(문자열 아님·범위 밖·한쪽만) 좌표 없이 검색 링크", async () => {
  for (const loc of [
    { lat: 91, lng: 127 },
    { lat: 37.5, lng: null },
    { lat: "abc", lng: "127" },
    { lat: 0, lng: 0 },
    { lat: true, lng: 127 },
  ]) {
    const r = await shareToAnalyze(IG_REEL, {
      claude: claudePlaces([{ place_name: "성수 파스타집" }]),
      hikerapi: () => json({ caption_text: "x", location: { name: "성수 파스타집", ...loc } }),
    });
    const p = r.body.places[0];
    assert.equal(p.lat, null, JSON.stringify(loc));
    assert.equal(p.lng, null, JSON.stringify(loc));
    assert.ok(p.kakao_map_url.startsWith("https://map.kakao.com/link/search/"));
  }
});

// ---------------------------------------------------------------------------
// Claude 출력 형태
// ---------------------------------------------------------------------------
test("Claude 출력: 11개·중복·이름 없음 → 중복 제거 후 최대 10개, 순서 유지", async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ place_name: `가게 ${i + 1}` }));
  many.splice(1, 0, { place_name: "가게-1" } as { place_name: string }, { place_name: null } as unknown as { place_name: string });
  const r = await shareToAnalyze(YT_SHORTS, { claude: claudePlaces(many) });
  assert.equal(r.status, 200);
  assert.equal(r.body.places.length, 10);
  assert.equal(r.body.places[0].place_name, "가게 1");
  assert.equal(r.body.places[1].place_name, "가게 2");
});

test("Claude 출력: {\"places\": \"없음\"} 처럼 배열이 아니면 LLM_FAILED 502 (키 미노출)", async () => {
  const r = await shareToAnalyze(YT_SHORTS, { claude: () => claudeText('{"places":"없음"}') });
  assert.equal(r.status, 502);
  assert.equal(r.body.error.code, "LLM_FAILED");
  for (const k of [ANTHROPIC_KEY, YOUTUBE_KEY, HIKERAPI_KEY]) {
    assert.ok(!r.raw.includes(k));
    assert.ok(!r.logs.join("\n").includes(k));
  }
});

test(
  "Claude 출력의 place_name 에 짝 없는 서로게이트(\\ud83d)가 있어도 계약 응답(200 또는 LLM_FAILED 502)",
  async () => {
    let res: Awaited<ReturnType<typeof shareToAnalyze>> | null = null;
    let thrown: unknown = null;
    try {
      res = await shareToAnalyze(YT_SHORTS, { claude: () => claudeText('{"places":[{"place_name":"\\ud83d카페"}]}') });
    } catch (e) {
      thrown = e;
    }
    assert.equal(thrown, null, `handleAnalyze 가 throw: ${String(thrown)}`);
    assert.ok(res && [200, 502].includes(res.status!));
  },
);

test("Claude 출력 앞 잡담에 유효한 JSON 배열([1])이 있어도 뒤의 {\"places\":[...]} 를 쓴다", () => {
  const parsed = parseJsonFromText('참고 [1] 기준으로 정리했습니다.\n{"places":[{"place_name":"성수 파스타집"}]}');
  assert.deepEqual(
    normalizePlaces(parsed).map((p) => p.place_name),
    ["성수 파스타집"],
  );
});

test(
  "지역 단위 위치 태그(\"성수동\")는 그 지역명을 포함한 가게(\"성수동 감자탕\")에 좌표를 붙이지 않는다",
  () => {
    const out = attachLocation(
      [{ place_name: "성수동 감자탕", address: "서울 성동구", category: null, recommended_menu: [], mood: null }],
      { name: "성수동", address: null, city: "Seoul", lat: 37.544, lng: 127.056 },
    );
    assert.equal(out[0].lat, null);
    assert.equal(out[0].lng, null);
  },
);

// ---------------------------------------------------------------------------
// 썸네일
// ---------------------------------------------------------------------------
test("썸네일: 업스트림이 http·javascript·data·계정정보 URL 이면 null, https 면 그대로", async () => {
  const cases: Array<[unknown, string | null]> = [
    ["http://i.ytimg.com/vi/x/hq.jpg", null],
    ["javascript:alert(1)", null],
    ["data:image/png;base64,AAAA", null],
    ["https://u:p@i.ytimg.com/vi/x/hq.jpg", null],
    [{ nested: true }, null],
    ["https://i.ytimg.com/vi/x/maxresdefault.jpg", "https://i.ytimg.com/vi/x/maxresdefault.jpg"],
  ];
  for (const [url, expected] of cases) {
    const r = await shareToAnalyze(YT_SHORTS, {
      youtube: () => json({ items: [{ snippet: { title: "성수 맛집", thumbnails: { maxres: { url } } } }] }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.thumbnailUrl, expected, String(url));
    assert.equal(safeHttpsUrl(r.body.thumbnailUrl), expected);
  }
});

test("썸네일: YouTube maxres 가 http 면 다음 크기(high https)로", async () => {
  const r = await shareToAnalyze(YT_SHORTS, {
    youtube: () =>
      json({
        items: [{ snippet: { title: "t", thumbnails: { maxres: { url: "http://x/a.jpg" }, standard: null, high: { url: "https://i.ytimg.com/h.jpg" } } } }],
      }),
  });
  assert.equal(r.body.thumbnailUrl, "https://i.ytimg.com/h.jpg");
});

test("Instagram 캐러셀: thumbnail_url 없으면 resources[0], resources 가 null 항목이어도 200", async () => {
  const r1 = await shareToAnalyze(IG_REEL, {
    hikerapi: () => json({ caption_text: "x", resources: [{ thumbnail_url: "https://scontent.cdninstagram.com/a.jpg" }] }),
  });
  assert.equal(r1.body.thumbnailUrl, "https://scontent.cdninstagram.com/a.jpg");
  const r2 = await shareToAnalyze(IG_REEL, { hikerapi: () => json({ caption_text: "x", resources: [null] }) });
  assert.equal(r2.status, 200);
  assert.equal(r2.body.thumbnailUrl, null);
});

// ---------------------------------------------------------------------------
// 구버전 서버 응답 호환 (앱)
// ---------------------------------------------------------------------------
test("구버전 서버: result 만, 지도 링크·좌표 없음 → 장소 1개, 버튼 숨김(null), 좌표 null", () => {
  const places = placesOf({
    result: { place_name: "성수 파스타집", address: "서울", category: "양식", recommended_menu: ["파스타", 3, ""], mood: null },
  });
  assert.equal(places.length, 1);
  assert.equal(places[0].naver_map_url, null);
  assert.equal(places[0].kakao_map_url, null);
  assert.equal(places[0].lat, null);
  assert.deepEqual(places[0].recommended_menu, ["파스타"]);
});

test("앱: 좌표 한쪽만·NaN 문자열이면 둘 다 null", () => {
  const [p] = placesOf({ places: [{ place_name: "A", lat: 37.5, lng: "127" }] });
  assert.equal(p.lat, null);
  assert.equal(p.lng, null);
});
