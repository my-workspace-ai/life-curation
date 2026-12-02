// QA E2E: 실제 공유 문구 → 앱 extractFirstUrl → 백엔드 handleAnalyze (외부 API는 가짜 fetch)
// QA가 발견한 문제(처음엔 `todo`)는 백엔드 수정 후 todo를 떼고 일반 테스트로 통과시킨다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractFirstUrl } from "../../app/src/lib/extractUrl.ts";
import { handleAnalyze } from "../../supabase/functions/analyze/handler.ts";
import { CLAUDE_MODEL, SYSTEM_PROMPT } from "../../supabase/functions/_shared/claude.ts";
import {
  ALLOWED_HOSTS,
  ANTHROPIC_KEY,
  HIKERAPI_KEY,
  YOUTUBE_KEY,
  YT_ID,
  analyzeRequest,
  claudeText,
  json,
  outboundHosts,
  shareToAnalyze,
  upstreamFetch,
} from "./helpers.ts";

// ---------------------------------------------------------------------------
// A. 실제 공유 문구 → 200 성공 (플랫폼, sourceUrl 정규화, 외부 호출 대상)
// ---------------------------------------------------------------------------
interface ShareCase {
  name: string;
  text: string;
  extracted: string;
  platform: "youtube" | "tiktok" | "instagram";
  sourceUrl: string;
  /** 캡션 수집 요청 URL에 들어 있어야 하는 문자열 */
  collectorUrlIncludes: string;
}

const SHARE_CASES: ShareCase[] = [
  {
    name: "YouTube 쇼츠 앱 공유 (제목\\n링크?si=)",
    text: `성수 파스타 맛집 추천 #shorts\nhttps://youtube.com/shorts/${YT_ID}?si=Xy_z-1234abcd`,
    extracted: `https://youtube.com/shorts/${YT_ID}?si=Xy_z-1234abcd`,
    platform: "youtube",
    sourceUrl: `https://www.youtube.com/shorts/${YT_ID}`,
    collectorUrlIncludes: `id=${YT_ID}`,
  },
  {
    name: "youtu.be 링크 + si",
    text: `https://youtu.be/${YT_ID}?si=abcDEF123`,
    extracted: `https://youtu.be/${YT_ID}?si=abcDEF123`,
    platform: "youtube",
    sourceUrl: `https://www.youtube.com/watch?v=${YT_ID}`,
    collectorUrlIncludes: `id=${YT_ID}`,
  },
  {
    name: "m.youtube.com watch + feature=share",
    text: `이거 봐 https://m.youtube.com/watch?v=${YT_ID}&feature=share`,
    extracted: `https://m.youtube.com/watch?v=${YT_ID}&feature=share`,
    platform: "youtube",
    sourceUrl: `https://www.youtube.com/watch?v=${YT_ID}`,
    collectorUrlIncludes: `id=${YT_ID}`,
  },
  {
    name: "m.youtube.com shorts",
    text: `https://m.youtube.com/shorts/${YT_ID}?feature=share`,
    extracted: `https://m.youtube.com/shorts/${YT_ID}?feature=share`,
    platform: "youtube",
    sourceUrl: `https://www.youtube.com/shorts/${YT_ID}`,
    collectorUrlIncludes: `id=${YT_ID}`,
  },
  {
    name: "TikTok 영어 공유 문구 (vt 단축)",
    text: "Check out Seoul Foodie's video! #TikTok https://vt.tiktok.com/ZSkR8aBcD/",
    extracted: "https://vt.tiktok.com/ZSkR8aBcD/",
    platform: "tiktok",
    sourceUrl: "https://vt.tiktok.com/ZSkR8aBcD/",
    collectorUrlIncludes: encodeURIComponent("https://vt.tiktok.com/ZSkR8aBcD/"),
  },
  {
    name: "TikTok 한국어 공유 문구",
    text: "#틱톡 에서 @seoul.foodie 님의 동영상을 확인하세요! #TikTok https://vt.tiktok.com/ZSkR8aBcD/ 더 많은 동영상을 보려면 TikTok을 다운로드하세요!",
    extracted: "https://vt.tiktok.com/ZSkR8aBcD/",
    platform: "tiktok",
    sourceUrl: "https://vt.tiktok.com/ZSkR8aBcD/",
    collectorUrlIncludes: encodeURIComponent("https://vt.tiktok.com/ZSkR8aBcD/"),
  },
  {
    name: "TikTok vm 단축 + 쿼리",
    text: "https://vm.tiktok.com/ZMabc123/?k=1",
    extracted: "https://vm.tiktok.com/ZMabc123/?k=1",
    platform: "tiktok",
    sourceUrl: "https://vm.tiktok.com/ZMabc123/",
    collectorUrlIncludes: encodeURIComponent("https://vm.tiktok.com/ZMabc123/"),
  },
  {
    name: "TikTok 웹 전체 URL + 추적 쿼리",
    text: "https://www.tiktok.com/@seoul.foodie/video/7312345678901234567?is_from_webapp=1&sender_device=pc&web_id=7300",
    extracted: "https://www.tiktok.com/@seoul.foodie/video/7312345678901234567?is_from_webapp=1&sender_device=pc&web_id=7300",
    platform: "tiktok",
    sourceUrl: "https://www.tiktok.com/@seoul.foodie/video/7312345678901234567",
    collectorUrlIncludes: encodeURIComponent("https://www.tiktok.com/@seoul.foodie/video/7312345678901234567"),
  },
  {
    name: "Instagram 릴스 /reel/ + igsh",
    text: "https://www.instagram.com/reel/C9xYz_1AbC/?igsh=MTRhb2s5dHk=",
    extracted: "https://www.instagram.com/reel/C9xYz_1AbC/?igsh=MTRhb2s5dHk=",
    platform: "instagram",
    sourceUrl: "https://www.instagram.com/reel/C9xYz_1AbC/",
    collectorUrlIncludes: "https://api.hikerapi.com/v1/media/by/code?code=C9xYz_1AbC",
  },
  {
    name: "Instagram /reels/ → /reel/",
    text: "https://www.instagram.com/reels/C9xYz_1AbC/",
    extracted: "https://www.instagram.com/reels/C9xYz_1AbC/",
    platform: "instagram",
    sourceUrl: "https://www.instagram.com/reel/C9xYz_1AbC/",
    collectorUrlIncludes: "https://api.hikerapi.com/v1/media/by/code?code=C9xYz_1AbC",
  },
  {
    name: "Instagram 제목 + 줄바꿈 + utm/igsh(== 패딩)",
    text: "성수 숨은 파스타집 🍝\nhttps://www.instagram.com/reel/C9xYz_1AbC/?utm_source=ig_web_copy_link&igsh=MzRlODBiNWFlZA==",
    extracted: "https://www.instagram.com/reel/C9xYz_1AbC/?utm_source=ig_web_copy_link&igsh=MzRlODBiNWFlZA==",
    platform: "instagram",
    sourceUrl: "https://www.instagram.com/reel/C9xYz_1AbC/",
    collectorUrlIncludes: "https://api.hikerapi.com/v1/media/by/code?code=C9xYz_1AbC",
  },
  // 끝에 문장부호·괄호·이모지
  {
    name: "끝 느낌표 + 한글",
    text: `여기 가보자!! https://youtu.be/${YT_ID}!!진짜 맛있음`,
    extracted: `https://youtu.be/${YT_ID}`,
    platform: "youtube",
    sourceUrl: `https://www.youtube.com/watch?v=${YT_ID}`,
    collectorUrlIncludes: `id=${YT_ID}`,
  },
  {
    name: "괄호로 감싼 쇼츠 링크",
    text: `(https://youtube.com/shorts/${YT_ID}?si=x1)`,
    extracted: `https://youtube.com/shorts/${YT_ID}?si=x1`,
    platform: "youtube",
    sourceUrl: `https://www.youtube.com/shorts/${YT_ID}`,
    collectorUrlIncludes: `id=${YT_ID}`,
  },
  {
    name: "이모지가 붙은 TikTok 링크",
    text: "https://vt.tiktok.com/ZSkR8aBcD/🔥🔥",
    extracted: "https://vt.tiktok.com/ZSkR8aBcD/",
    platform: "tiktok",
    sourceUrl: "https://vt.tiktok.com/ZSkR8aBcD/",
    collectorUrlIncludes: encodeURIComponent("https://vt.tiktok.com/ZSkR8aBcD/"),
  },
  {
    name: "꺾쇠 괄호「」 + 마침표",
    text: "「https://www.instagram.com/reel/C9xYz_1AbC/?igsh=abc==」.",
    extracted: "https://www.instagram.com/reel/C9xYz_1AbC/?igsh=abc==",
    platform: "instagram",
    sourceUrl: "https://www.instagram.com/reel/C9xYz_1AbC/",
    collectorUrlIncludes: "https://api.hikerapi.com/v1/media/by/code?code=C9xYz_1AbC",
  },
  {
    name: "대괄호 + 쉼표",
    text: `[https://youtu.be/${YT_ID}], 저장해둠`,
    extracted: `https://youtu.be/${YT_ID}`,
    platform: "youtube",
    sourceUrl: `https://www.youtube.com/watch?v=${YT_ID}`,
    collectorUrlIncludes: `id=${YT_ID}`,
  },
  {
    name: "대문자 호스트",
    text: `HTTPS://YOUTU.BE/${YT_ID}`,
    extracted: `HTTPS://YOUTU.BE/${YT_ID}`,
    platform: "youtube",
    sourceUrl: `https://www.youtube.com/watch?v=${YT_ID}`,
    collectorUrlIncludes: `id=${YT_ID}`,
  },
];

for (const c of SHARE_CASES) {
  test(`공유 성공: ${c.name}`, async () => {
    const r = await shareToAnalyze(c.text);
    assert.equal(r.extracted, c.extracted, "앱 extractFirstUrl 결과");
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.platform, c.platform);
    assert.equal(r.body.sourceUrl, c.sourceUrl);
    assert.equal(typeof r.body.caption, "string");
    assert.deepEqual(Object.keys(r.body.result).sort(), ["address", "category", "mood", "place_name", "recommended_menu"]);
    assert.ok(Array.isArray(r.body.result.recommended_menu));
    assert.ok("thumbnailUrl" in r.body);
    assert.ok(Array.isArray(r.body.places));
    assert.equal(r.body.places.length, 1);
    assert.deepEqual(Object.keys(r.body.places[0]).sort(), ["address", "category", "kakao_map_url", "lat", "lng", "mood", "naver_map_url", "place_name", "recommended_menu"]);
    assert.equal(r.body.places[0].place_name, r.body.result.place_name);
    assert.match(r.body.places[0].naver_map_url, /^https:\/\/map\.naver\.com\/p\/search\//);
    assert.match(r.body.places[0].kakao_map_url, /^https:\/\/map\.kakao\.com\/link\/(search|map)\//);
    // 외부 호출: 캡션 수집 1회 + Claude 1회, 고정 호스트만
    assert.equal(r.calls.length, 2, JSON.stringify(r.calls.map((x) => x.url)));
    assert.ok(r.calls[0].url.includes(c.collectorUrlIncludes), r.calls[0].url);
    assert.equal(new URL(r.calls[1].url).hostname, "api.anthropic.com");
    for (const h of outboundHosts(r.calls)) assert.ok(ALLOWED_HOSTS.has(h), h);
    // 모든 외부 호출에 타임아웃 signal
    for (const call of r.calls) assert.ok(call.init?.signal instanceof AbortSignal, `signal 없음: ${call.url}`);
    // 로그 형식 (계약의 로그 절)
    assert.equal(r.logs[0], `[analyze] platform=${c.platform} url=${c.sourceUrl}`);
    assert.equal(r.logs[1], "[analyze] user=anon"); // 비로그인 (publishable 키)
    assert.match(r.logs[2], /^\[analyze\] caption="/);
    assert.match(r.logs[3], /^\[analyze\] places=\[/);
    assert.equal(r.body.saved, null);
  });
}

// ---------------------------------------------------------------------------
// B. URL 없음 / 지원하지 않는 사이트
// ---------------------------------------------------------------------------
test("URL 없음: 앱이 null 반환 → 백엔드 호출 없음", async () => {
  for (const text of ["성수 파스타 맛집 꼭 가봐", "www.youtube.com/shorts/AbCdEfGhIj1", "https://", ""]) {
    const r = await shareToAnalyze(text);
    assert.equal(r.extracted, null, text);
    assert.equal(r.calls.length, 0);
  }
});

test("지원하지 않는 사이트 → 422 UNSUPPORTED_URL, platform null, 외부 호출 없음", async () => {
  const texts = [
    "네이버 블로그 https://blog.naver.com/foodie/223456789",
    "https://www.youtube.com/@seoulfoodie",
    "https://www.youtube.com/watch?v=short",
    "https://www.instagram.com/seoul.foodie/",
    "https://www.tiktok.com/@seoul.foodie",
    "https://vt.tiktok.com/",
    "http://example.com/a.b.c",
  ];
  for (const text of texts) {
    const r = await shareToAnalyze(text);
    assert.ok(r.extracted, text);
    assert.equal(r.status, 422, text);
    assert.deepEqual(r.body.ok, false);
    assert.equal(r.body.platform, null);
    assert.equal(r.body.error.code, "UNSUPPORTED_URL");
    assert.equal(typeof r.body.error.message, "string");
    assert.equal(r.calls.length, 0, text);
  }
});

test("공유 텍스트의 첫 URL이 영상이 아니면 422 (앱은 첫 URL만 보냄)", async () => {
  // 앱 계약: '첫 번째 http(s) URL'. 다른 링크가 먼저 오면 영상 링크가 있어도 422가 된다 — 현재 동작 기록용
  const r = await shareToAnalyze(`프로필 https://linktr.ee/foodie 영상 https://youtu.be/${YT_ID}`);
  assert.equal(r.extracted, "https://linktr.ee/foodie");
  assert.equal(r.status, 422);
});

test("YouTube live / music 링크는 현재 미지원 (422) — 현재 동작 기록용", async () => {
  for (const t of [`https://youtube.com/live/${YT_ID}?si=a`, `https://music.youtube.com/watch?v=${YT_ID}`]) {
    const r = await shareToAnalyze(t);
    assert.equal(r.status, 422, t);
  }
});

test(
  "Instagram /share/ 단축 링크를 /reel/{공유토큰}/ 으로 잘못 정규화하지 않아야 함",
  async () => {
    const r = await shareToAnalyze("https://www.instagram.com/share/reel/BAgdA1Xy2Z3/");
    // 기대: 공유 토큰은 shortcode가 아니므로 리다이렉트를 따라갈 원본 URL을 쓰거나 UNSUPPORTED 로 거절
    assert.notEqual(r.body?.sourceUrl, "https://www.instagram.com/reel/BAgdA1Xy2Z3/");
  },
);

test("Instagram /share/ 링크: 리다이렉트로 shortcode를 얻어 HikerAPI 호출 (게시물 HTML 미요청)", async () => {
  const r = await shareToAnalyze("https://www.instagram.com/share/reel/BAgdA1Xy2Z3/?igsh=x");
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.body.sourceUrl, "https://www.instagram.com/share/reel/BAgdA1Xy2Z3/");
  assert.deepEqual(
    r.calls.map((c) => c.url),
    [
      "https://www.instagram.com/share/reel/BAgdA1Xy2Z3/",
      "https://api.hikerapi.com/v1/media/by/code?code=C9xYz_1AbC",
      "https://api.anthropic.com/v1/messages",
    ],
  );
  assert.equal(r.body.caption, "성수 숨은 파스타집 🍝 #성수맛집\n\n위치 태그: 성수 파스타집 (서울 성동구 연무장길 12, Seoul)");
});

// ---------------------------------------------------------------------------
// C. 외부 API 실패 흉내 → 502 + 올바른 code/platform
// ---------------------------------------------------------------------------
const timeoutError = () => {
  throw new DOMException("Signal timed out.", "TimeoutError");
};

const FAILURES: Array<{ name: string; text: string; platform: string; code: string; over: Parameters<typeof shareToAnalyze>[1] }> = [
  { name: "YouTube 타임아웃", text: `https://youtu.be/${YT_ID}`, platform: "youtube", code: "CAPTION_FETCH_FAILED", over: { youtube: timeoutError } },
  { name: "YouTube 403 quota", text: `https://youtu.be/${YT_ID}`, platform: "youtube", code: "CAPTION_FETCH_FAILED", over: { youtube: () => json({ error: { code: 403, message: "quotaExceeded" } }, 403) } },
  { name: "YouTube 깨진 JSON", text: `https://youtu.be/${YT_ID}`, platform: "youtube", code: "CAPTION_FETCH_FAILED", over: { youtube: () => new Response("{items:[", { status: 200 }) } },
  { name: "YouTube items 빈 배열(삭제/비공개)", text: `https://youtu.be/${YT_ID}`, platform: "youtube", code: "CAPTION_FETCH_FAILED", over: { youtube: () => json({ items: [] }) } },
  { name: "TikTok 타임아웃", text: "https://vt.tiktok.com/ZSkR8aBcD/", platform: "tiktok", code: "CAPTION_FETCH_FAILED", over: { tiktok: timeoutError } },
  { name: "TikTok 400", text: "https://vt.tiktok.com/ZSkR8aBcD/", platform: "tiktok", code: "CAPTION_FETCH_FAILED", over: { tiktok: () => json({ code: 400, message: "Something went wrong" }, 400) } },
  { name: "TikTok 깨진 JSON(HTML)", text: "https://vt.tiktok.com/ZSkR8aBcD/", platform: "tiktok", code: "CAPTION_FETCH_FAILED", over: { tiktok: () => new Response("<html>blocked</html>", { status: 200 }) } },
  { name: "TikTok title 없음", text: "https://vt.tiktok.com/ZSkR8aBcD/", platform: "tiktok", code: "CAPTION_FETCH_FAILED", over: { tiktok: () => json({ author_name: "x", title: "" }) } },
  { name: "Instagram 수집 API 타임아웃", text: "https://www.instagram.com/reel/C9xYz_1AbC/", platform: "instagram", code: "CAPTION_FETCH_FAILED", over: { hikerapi: timeoutError } },
  {
    name: "Instagram 수집 API 402 크레딧 부족",
    text: "https://www.instagram.com/reel/C9xYz_1AbC/",
    platform: "instagram",
    code: "SERVICE_UNAVAILABLE",
    over: { hikerapi: () => json({ state: false, error: "Top up your account at https://hikerapi.com/billing", exc_type: "InsufficientFunds" }, 402) },
  },
  { name: "Instagram 수집 API 404 (비공개/삭제)", text: "https://www.instagram.com/reel/C9xYz_1AbC/", platform: "instagram", code: "CAPTION_FETCH_FAILED", over: { hikerapi: () => json({ detail: "Not found" }, 404) } },
  { name: "Instagram 수집 API 429", text: "https://www.instagram.com/reel/C9xYz_1AbC/", platform: "instagram", code: "SERVICE_UNAVAILABLE", over: { hikerapi: () => new Response("rate limited", { status: 429 }) } },
  { name: "Instagram 캡션·위치 둘 다 없음", text: "https://www.instagram.com/reel/C9xYz_1AbC/", platform: "instagram", code: "CAPTION_FETCH_FAILED", over: { hikerapi: () => json({ caption_text: null, location: null }) } },
  {
    name: "Instagram /share/ 가 instagram.com 밖으로 리다이렉트",
    text: "https://www.instagram.com/share/reel/BAgdA1Xy2Z3/",
    platform: "instagram",
    code: "CAPTION_FETCH_FAILED",
    over: { instagram: () => new Response(null, { status: 302, headers: { location: "https://evil.example/reel/X/" } }) },
  },
  { name: "Claude 타임아웃", text: `https://youtu.be/${YT_ID}`, platform: "youtube", code: "LLM_FAILED", over: { claude: timeoutError } },
  { name: "Claude 529 overloaded", text: `https://youtu.be/${YT_ID}`, platform: "youtube", code: "LLM_FAILED", over: { claude: () => json({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, 529) } },
  { name: "Claude 401", text: `https://youtu.be/${YT_ID}`, platform: "youtube", code: "LLM_FAILED", over: { claude: () => json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, 401) } },
  { name: "Claude 응답 body 깨진 JSON", text: `https://youtu.be/${YT_ID}`, platform: "youtube", code: "LLM_FAILED", over: { claude: () => new Response("{\"content\":[", { status: 200 }) } },
  { name: "Claude 텍스트가 JSON 아님", text: `https://youtu.be/${YT_ID}`, platform: "youtube", code: "LLM_FAILED", over: { claude: () => claudeText("죄송하지만 장소를 찾을 수 없습니다.") } },
  { name: "Claude 숫자만 응답", text: `https://youtu.be/${YT_ID}`, platform: "youtube", code: "LLM_FAILED", over: { claude: () => claudeText("42") } },
  {
    name: "Claude max_tokens로 잘린 JSON",
    text: `https://youtu.be/${YT_ID}`,
    platform: "youtube",
    code: "LLM_FAILED",
    over: { claude: () => claudeText('{"place_name":"성수 파스타집","address":"서울', { stop_reason: "max_tokens" }) },
  },
  { name: "Claude content 빈 배열", text: `https://youtu.be/${YT_ID}`, platform: "youtube", code: "LLM_FAILED", over: { claude: () => json({ content: [] }) } },
];

for (const f of FAILURES) {
  test(`외부 실패: ${f.name} → ${f.code}`, async () => {
    const r = await shareToAnalyze(f.text, f.over);
    assert.equal(r.status, f.code === "SERVICE_UNAVAILABLE" ? 503 : 502, r.raw);
    assert.equal(r.body.ok, false);
    assert.equal(r.body.platform, f.platform);
    assert.equal(r.body.error.code, f.code);
    assert.ok(r.body.error.message.length > 0);
    assert.match(r.logs.at(-1) ?? "", new RegExp(`^\\[analyze\\] error=${f.code} message=`));
  });
}

test("키 미설정: YOUTUBE_API_KEY 없음 → 외부 호출 없이 CAPTION_FETCH_FAILED", async () => {
  const r = await shareToAnalyze(`https://youtu.be/${YT_ID}`, {}, { youtubeApiKey: undefined });
  assert.equal(r.status, 502);
  assert.equal(r.body.error.code, "CAPTION_FETCH_FAILED");
  assert.equal(r.calls.length, 0);
});

test("키 미설정: HIKERAPI_KEY 없음 → 외부 호출 없이 CAPTION_FETCH_FAILED", async () => {
  const r = await shareToAnalyze("https://www.instagram.com/reel/C9xYz_1AbC/", {}, { hikerapiKey: undefined });
  assert.equal(r.status, 502);
  assert.equal(r.body.error.code, "CAPTION_FETCH_FAILED");
  assert.equal(r.body.error.message, "HIKERAPI_KEY가 설정되지 않음");
  assert.equal(r.calls.length, 0);
});

test("키 미설정: ANTHROPIC_API_KEY 없음 → Claude 호출 없이 LLM_FAILED", async () => {
  const r = await shareToAnalyze("https://vt.tiktok.com/ZSkR8aBcD/", {}, { anthropicApiKey: undefined });
  assert.equal(r.status, 502);
  assert.equal(r.body.error.code, "LLM_FAILED");
  assert.deepEqual(outboundHosts(r.calls), ["www.tiktok.com"]);
});

// ---------------------------------------------------------------------------
// D. Claude 출력 형태 다양성 → 200 + 계약 스키마
// ---------------------------------------------------------------------------
const CLAUDE_OUTPUTS: Array<{ name: string; text: string; expect: Record<string, unknown> }> = [
  {
    name: "코드펜스로 감싼 JSON",
    text: "```json\n" + '{"place_name":"성수 파스타집","address":null,"category":"양식","recommended_menu":["파스타"],"mood":"데이트"}' + "\n```",
    expect: { place_name: "성수 파스타집", address: null, category: "양식", recommended_menu: ["파스타"], mood: "데이트" },
  },
  {
    name: "설명문 + 코드펜스 JSON",
    text: '캡션을 분석한 결과입니다.\n\n```json\n{"place_name":"성수 파스타집","address":null,"category":"양식","recommended_menu":[],"mood":null}\n```',
    expect: { place_name: "성수 파스타집", address: null, category: "양식", recommended_menu: [], mood: null },
  },
  {
    name: "place_name null (장소 없음)",
    text: '{"place_name":null,"address":null,"category":null,"recommended_menu":[],"mood":null}',
    expect: { place_name: null, address: null, category: null, recommended_menu: [], mood: null },
  },
  {
    name: "메뉴가 쉼표 문자열",
    text: '{"place_name":"A","address":null,"category":"양식","recommended_menu":"트러플 파스타, 리조또","mood":null}',
    expect: { place_name: "A", address: null, category: "양식", recommended_menu: ["트러플 파스타", "리조또"], mood: null },
  },
  {
    name: "메뉴가 null / 필드 누락",
    text: '{"place_name":"A","recommended_menu":null}',
    expect: { place_name: "A", address: null, category: null, recommended_menu: [], mood: null },
  },
  {
    name: "메뉴 배열에 객체·null 섞임",
    text: '{"place_name":"A","address":null,"category":null,"recommended_menu":[{"name":"파스타"},null,"리조또",""],"mood":null}',
    expect: { place_name: "A", address: null, category: null, recommended_menu: ["리조또"], mood: null },
  },
  {
    name: '"null"·"없음" 문자열',
    text: '{"place_name":"null","address":"없음","category":"N/A","recommended_menu":[],"mood":"unknown"}',
    expect: { place_name: null, address: null, category: null, recommended_menu: [], mood: null },
  },
  {
    // 최상위 배열도 장소 배열로 받는다
    name: "객체 하나를 배열로 감싼 응답",
    text: '[{"place_name":"A","address":null,"category":null,"recommended_menu":[],"mood":null}]',
    expect: { place_name: "A", address: null, category: null, recommended_menu: [], mood: null },
  },
  {
    name: "place_name 이 객체 → null",
    text: '{"place_name":{"ko":"가게"},"address":null,"category":null,"recommended_menu":[],"mood":null}',
    expect: { place_name: null, address: null, category: null, recommended_menu: [], mood: null },
  },
];

for (const c of CLAUDE_OUTPUTS) {
  test(`Claude 출력: ${c.name} → 200 계약 스키마`, async () => {
    const r = await shareToAnalyze("https://vt.tiktok.com/ZSkR8aBcD/", { claude: () => claudeText(c.text) });
    assert.equal(r.status, 200, r.raw);
    assert.deepEqual(r.body.result, c.expect);
    // places: 이름이 있으면 1개 (result와 같은 값 + 좌표 null), 없으면 빈 배열
    const places = r.body.places.map(({ naver_map_url: _n, kakao_map_url: _k, ...rest }: Record<string, unknown>) => rest);
    assert.deepEqual(places, c.expect.place_name === null ? [] : [{ ...c.expect, lat: null, lng: null }]);
  });
}

test("Claude 출력: 여러 장소 {places:[...]} → places 전부 + result는 첫 장소", async () => {
  const text = JSON.stringify({
    places: [
      { place_name: "기장 카페", address: "부산 기장", category: "카페", recommended_menu: [], mood: "오션뷰" },
      { place_name: "해운대 암소갈비집", address: "부산 해운대", category: "한식", recommended_menu: ["생갈비"], mood: null },
      { place_name: "기장 카페", address: null, category: null, recommended_menu: [], mood: null },
    ],
  });
  const r = await shareToAnalyze("https://vt.tiktok.com/ZSkR8aBcD/", { claude: () => claudeText(text) });
  assert.equal(r.status, 200, r.raw);
  assert.deepEqual(r.body.places.map((p: { place_name: string }) => p.place_name), ["기장 카페", "해운대 암소갈비집"]);
  assert.equal(r.body.result.place_name, "기장 카페");
});

test("Instagram 위치 태그 이름이 장소명과 같으면 그 장소에 태그 주소·좌표", async () => {
  const r = await shareToAnalyze("https://www.instagram.com/reel/C9xYz_1AbC/?igsh=abc");
  assert.equal(r.status, 200, r.raw);
  assert.deepEqual(r.body.places, [
    {
      place_name: "성수 파스타집",
      address: "서울 성동구 연무장길 12",
      category: "양식",
      recommended_menu: ["트러플 크림 파스타"],
      mood: "데이트",
      lat: 37.54,
      lng: 127.05,
      naver_map_url: `https://map.naver.com/p/search/${encodeURIComponent("성수 파스타집 서울 성동구")}?c=127.05,37.54,17,0,0,0,dh`,
      kakao_map_url: `https://map.kakao.com/link/map/${encodeURIComponent("성수 파스타집")},37.54,127.05`,
    },
  ]);
  assert.equal(r.body.result.address, "서울 성동구 연무장길 12");
  assert.equal("lat" in r.body.result, false);
});

test(
  "Claude 출력: JSON 뒤 설명문에 중괄호가 있어도 파싱",
  async () => {
    const text = '{"place_name":"성수 파스타집","address":null,"category":"양식","recommended_menu":[],"mood":null}\n\n참고: {가게명}은 해시태그에서 추정했습니다.';
    const r = await shareToAnalyze("https://vt.tiktok.com/ZSkR8aBcD/", { claude: () => claudeText(text) });
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.result.place_name, "성수 파스타집");
  },
);

test(
  'Claude 출력: "정보 없음"·"미상" 같은 변형도 null',
  async () => {
    const text = '{"place_name":"정보 없음","address":"미상","category":null,"recommended_menu":[],"mood":"알수없음"}';
    const r = await shareToAnalyze("https://vt.tiktok.com/ZSkR8aBcD/", { claude: () => claudeText(text) });
    assert.equal(r.body.result.place_name, null);
    assert.equal(r.body.result.address, null);
    assert.equal(r.body.result.mood, null);
  },
);

test("Claude 요청: 모델·system 프롬프트·캡션 전달, null 규칙 문구 포함", async () => {
  const r = await shareToAnalyze("https://vt.tiktok.com/ZSkR8aBcD/");
  const call = r.calls.find((c) => c.url.includes("anthropic.com"))!;
  const headers = call.init!.headers as Record<string, string>;
  assert.equal(headers["x-api-key"], ANTHROPIC_KEY);
  assert.equal(headers["anthropic-version"], "2023-06-01");
  const body = JSON.parse(String(call.init!.body));
  assert.equal(body.model, CLAUDE_MODEL);
  assert.equal(body.model, "claude-haiku-5-5");
  assert.equal(body.system, SYSTEM_PROMPT);
  assert.match(SYSTEM_PROMPT, /지어내지 말고 null/);
  assert.match(SYSTEM_PROMPT, /JSON 객체 하나만/);
  assert.match(body.messages[0].content, /성수 숨은 파스타집/);
});

// ---------------------------------------------------------------------------
// E. 보안·비용
// ---------------------------------------------------------------------------
test("API 키가 응답·로그에 새지 않음 (일반 실패 경로들)", async () => {
  const scenarios: Array<[string, Parameters<typeof shareToAnalyze>[1]]> = [
    [`https://youtu.be/${YT_ID}`, { youtube: () => json({ error: { message: "API key not valid" } }, 400) }],
    [`https://youtu.be/${YT_ID}`, { youtube: timeoutError }],
    [`https://youtu.be/${YT_ID}`, { claude: () => json({ type: "error", error: { message: "invalid x-api-key" } }, 401) }],
    [`https://youtu.be/${YT_ID}`, {}],
    ["https://vt.tiktok.com/ZSkR8aBcD/", { claude: timeoutError }],
    ["https://www.instagram.com/reel/C9xYz_1AbC/", {}],
    ["https://www.instagram.com/reel/C9xYz_1AbC/", { hikerapi: timeoutError }],
    ["https://www.instagram.com/reel/C9xYz_1AbC/", { hikerapi: () => json({ detail: `invalid key ${HIKERAPI_KEY}` }, 403) }],
    ["https://www.instagram.com/reel/C9xYz_1AbC/", { hikerapi: () => json({ state: false, error: "Top up", exc_type: "InsufficientFunds" }, 402) }],
    [
      "https://www.instagram.com/reel/C9xYz_1AbC/",
      {
        hikerapi: (url) => {
          throw new TypeError(`error sending request for url (${url}): x-access-key=${HIKERAPI_KEY}`);
        },
      },
    ],
  ];
  for (const [text, over] of scenarios) {
    const r = await shareToAnalyze(text, over);
    const all = r.raw + "\n" + r.logs.join("\n");
    assert.ok(!all.includes(YOUTUBE_KEY), `YouTube 키 노출: ${all}`);
    assert.ok(!all.includes(ANTHROPIC_KEY), `Anthropic 키 노출: ${all}`);
    assert.ok(!all.includes(HIKERAPI_KEY), `HikerAPI 키 노출: ${all}`);
  }
});

test(
  "API 키 누출: Deno식 네트워크 오류 메시지(요청 URL 포함)에도 YouTube 키가 응답·로그에 없어야 함",
  async () => {
    // Deno fetch 의 연결 실패 메시지 형식: "error sending request for url (<요청 URL>): ..."
    const denoStyle = (url: string) => {
      throw new TypeError(`error sending request for url (${url}): client error (Connect): tcp connect error`);
    };
    const r = await shareToAnalyze(`https://youtu.be/${YT_ID}`, { youtube: denoStyle });
    assert.equal(r.body.error.code, "CAPTION_FETCH_FAILED");
    assert.ok(!r.raw.includes(YOUTUBE_KEY), `응답에 키 노출: ${r.raw}`);
    assert.ok(!r.logs.join("\n").includes(YOUTUBE_KEY), "로그에 키 노출");
  },
);

test(
  "로그 길이: 긴 캡션(YouTube 설명 5000자)도 로그 한 줄은 제한된 길이",
  async () => {
    const long = "성수동 맛집 ".repeat(800); // ~5,600자
    const r = await shareToAnalyze(`https://youtu.be/${YT_ID}`, {
      youtube: () => json({ items: [{ snippet: { title: "t", description: long } }] }),
    });
    const captionLine = r.logs.find((l) => l.startsWith("[analyze] caption="))!;
    assert.ok(captionLine.length <= 1000, `caption 로그 ${captionLine.length}자`);
  },
);

test(
  "비용: Claude로 보내는 캡션에 상한이 있어야 함",
  async () => {
    const huge = "가".repeat(50_000);
    const r = await shareToAnalyze(`https://youtu.be/${YT_ID}`, {
      youtube: () => json({ items: [{ snippet: { title: "t", description: huge } }] }),
    });
    const call = r.calls.find((c) => c.url.includes("anthropic.com"))!;
    const content: string = JSON.parse(String(call.init!.body)).messages[0].content;
    assert.ok(content.length <= 10_000, `Claude 입력 ${content.length}자`);
  },
);

test("SSRF: 플랫폼 판별 이후 요청 호스트가 고정됨 (호스트 위장 입력)", async () => {
  const attacks = [
    "https://www.instagram.com.evil.example/reel/ABCdef123/",
    "https://evil.example/www.instagram.com/reel/ABCdef123/",
    "https://www.instagram.com@evil.example/reel/ABCdef123/",
    "https://user:pw@www.instagram.com/reel/ABCdef123/",
    "http://instagram.com:8080/reel/ABCdef123/",
    "https://m.instagram.com/reel/ABCdef123/",
    "https://instagram.com/foo/reel/ABCdef123/?next=https://evil.example",
    "https://vt.tiktok.com/ZS1/?redirect=https://evil.example",
    "https://www.tiktok.com/t/ZS1/../../evil",
    `https://youtu.be/${YT_ID}#@evil.example`,
    "http://169.254.169.254/reel/ABCdef123/",
  ];
  for (const a of attacks) {
    const { fetch, calls } = upstreamFetch();
    const res = await handleAnalyze(analyzeRequest({ url: a }), {
      fetch,
      anthropicApiKey: ANTHROPIC_KEY,
      youtubeApiKey: YOUTUBE_KEY,
      hikerapiKey: HIKERAPI_KEY,
      log: () => {},
    });
    await res.text();
    for (const c of calls) {
      const u = new URL(c.url);
      assert.ok(ALLOWED_HOSTS.has(u.hostname), `${a} → ${c.url}`);
      assert.equal(u.protocol, "https:", `${a} → ${c.url}`);
      assert.equal(u.port, "", `${a} → ${c.url}`);
      assert.equal(u.username + u.password, "", `${a} → ${c.url}`);
    }
  }
});

test(
  "로그 인젝션: 지원하지 않는 url의 줄바꿈이 가짜 로그 줄을 만들지 않아야 함",
  async () => {
    const lines: string[] = [];
    const { fetch } = upstreamFetch();
    const res = await handleAnalyze(
      analyzeRequest({ url: 'nope\n[analyze] result={"place_name":"가짜"}' }),
      { fetch, anthropicApiKey: ANTHROPIC_KEY, youtubeApiKey: YOUTUBE_KEY, hikerapiKey: HIKERAPI_KEY, log: (l) => lines.push(l) },
    );
    assert.equal(res.status, 422);
    for (const l of lines) assert.ok(!l.includes("\n"), JSON.stringify(l));
  },
);

// ---------------------------------------------------------------------------
// F. 계약 세부 규칙
// ---------------------------------------------------------------------------
test(
  "계약: OPTIONS preflight → 204",
  async () => {
    const { fetch } = upstreamFetch();
    const res = await handleAnalyze(new Request("http://localhost/functions/v1/analyze", { method: "OPTIONS" }), {
      fetch,
      anthropicApiKey: ANTHROPIC_KEY,
      youtubeApiKey: YOUTUBE_KEY,
      hikerapiKey: HIKERAPI_KEY,
      log: () => {},
    });
    assert.equal(res.status, 204);
  },
);

test("계약: BAD_REQUEST 400 (빈 body, JSON 아님, url 누락/빈 문자열/숫자, GET)", async () => {
  const { fetch, calls } = upstreamFetch();
  const deps = { fetch, anthropicApiKey: ANTHROPIC_KEY, youtubeApiKey: YOUTUBE_KEY, hikerapiKey: HIKERAPI_KEY, log: () => {} };
  const reqs = [
    analyzeRequest(""),
    analyzeRequest("not json"),
    analyzeRequest("null"),
    analyzeRequest({}),
    analyzeRequest({ url: "   " }),
    analyzeRequest({ url: 123 }),
    new Request("http://localhost/functions/v1/analyze", { method: "GET" }),
  ];
  for (const req of reqs) {
    const res = await handleAnalyze(req, deps);
    assert.equal(res.status, 400);
    const b = await res.json();
    assert.deepEqual([b.ok, b.platform, b.error.code], [false, null, "BAD_REQUEST"]);
  }
  assert.equal(calls.length, 0);
});

test("계약: http(s) 아닌 문자열 → 422 UNSUPPORTED_URL", async () => {
  const { fetch } = upstreamFetch();
  for (const url of ["youtube.com/shorts/AbCdEfGhIj1", "ftp://youtu.be/AbCdEfGhIj1", "javascript:alert(1)", "https://"]) {
    const res = await handleAnalyze(analyzeRequest({ url }), { fetch, anthropicApiKey: "k", youtubeApiKey: "k", hikerapiKey: "k", log: () => {} });
    assert.equal(res.status, 422, url);
    assert.equal((await res.json()).error.code, "UNSUPPORTED_URL");
  }
});

test("extractFirstUrl 결과는 항상 백엔드가 http(s)로 파싱 가능", () => {
  const samples = SHARE_CASES.map((c) => c.text);
  for (const s of samples) {
    const u = extractFirstUrl(s)!;
    assert.doesNotThrow(() => new URL(u), s);
    assert.match(u, /^https?:\/\//i);
  }
});

test("썸네일: YouTube snippet / Instagram thumbnail_url 이 응답 thumbnailUrl 로", async () => {
  const yt = await shareToAnalyze(`https://youtube.com/shorts/${YT_ID}`, {
    youtube: () =>
      json({ items: [{ snippet: { title: "성수 파스타", thumbnails: { high: { url: `https://i.ytimg.com/vi/${YT_ID}/hqdefault.jpg` } } } }] }),
  });
  assert.equal(yt.body.thumbnailUrl, `https://i.ytimg.com/vi/${YT_ID}/hqdefault.jpg`);
  const ig = await shareToAnalyze("https://www.instagram.com/reel/C9xYz_1AbC/", {
    hikerapi: () => json({ caption_text: "성수 파스타", thumbnail_url: "https://scontent.cdninstagram.com/v/t51/abc.jpg?oh=1" }),
  });
  assert.equal(ig.body.thumbnailUrl, "https://scontent.cdninstagram.com/v/t51/abc.jpg?oh=1");
  const none = await shareToAnalyze("https://vt.tiktok.com/ZSkR8aBcD/");
  assert.equal(none.body.thumbnailUrl, null);
});
