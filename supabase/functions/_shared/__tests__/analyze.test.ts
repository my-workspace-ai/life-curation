import { test } from "node:test";
import assert from "node:assert/strict";
import { handleAnalyze } from "../../analyze/handler.ts";
import type { AnalyzeDeps } from "../../analyze/handler.ts";
import type { FetchLike } from "../types.ts";
import { claudeResponse, fakeFetch, jsonResponse } from "./fake-fetch.ts";

const PLACE_JSON =
  '{"place_name":"성수 파스타집","address":null,"category":"양식","recommended_menu":["트러플 크림 파스타"],"mood":"데이트"}';

function deps(fetch: FetchLike, overrides: Partial<AnalyzeDeps> = {}) {
  const lines: string[] = [];
  const d: AnalyzeDeps = {
    fetch,
    anthropicApiKey: "sk-ant-test",
    youtubeApiKey: "yt-test",
    hikerapiKey: "hk-test",
    log: (l) => lines.push(l),
    ...overrides,
  };
  return { d, lines };
}

function post(body: unknown, raw = false): Request {
  return new Request("http://localhost/functions/v1/analyze", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: raw ? (body as string) : JSON.stringify(body),
  });
}

const happyFetch = () =>
  fakeFetch([
    [/tiktok\.com\/oembed/, () => jsonResponse({ title: "성수 숨은 파스타집 🍝 #성수맛집 #데이트코스" })],
    [/googleapis\.com/, () => jsonResponse({ items: [{ snippet: { title: "성수 파스타", description: "", tags: ["성수맛집"] } }] })],
    [/api\.hikerapi\.com/, () => jsonResponse({ caption_text: "성수 파스타", location: { name: "성수 파스타집", address: "", city: "Seoul" } })],
    [/anthropic\.com/, () => claudeResponse(PLACE_JSON)],
  ]);

test("OPTIONS → CORS 204", async () => {
  const { d } = deps(happyFetch().fetch);
  const res = await handleAnalyze(new Request("http://localhost/", { method: "OPTIONS" }), d);
  assert.equal(res.status, 204);
  assert.equal(await res.text(), "");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(res.headers.get("access-control-allow-headers") ?? "", /authorization/);
});

test("TikTok 성공: 계약 형식 + 로그 형식", async () => {
  const { d, lines } = deps(happyFetch().fetch);
  const res = await handleAnalyze(post({ url: "https://www.tiktok.com/@foodie/video/7300000000000000000?is_from_webapp=1" }), d);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
  const body = await res.json();
  assert.deepEqual(body, {
    ok: true,
    platform: "tiktok",
    sourceUrl: "https://www.tiktok.com/@foodie/video/7300000000000000000",
    caption: "성수 숨은 파스타집 🍝 #성수맛집 #데이트코스",
    result: {
      place_name: "성수 파스타집",
      address: null,
      category: "양식",
      recommended_menu: ["트러플 크림 파스타"],
      mood: "데이트",
    },
  });
  assert.deepEqual(lines, [
    "[analyze] platform=tiktok url=https://www.tiktok.com/@foodie/video/7300000000000000000",
    '[analyze] caption="성수 숨은 파스타집 🍝 #성수맛집 #데이트코스" length=25',
    `[analyze] result=${JSON.stringify(body.result)}`,
  ]);
});

test("YouTube / Instagram 성공", async () => {
  const { d } = deps(happyFetch().fetch);
  const yt = await (await handleAnalyze(post({ url: "https://youtube.com/shorts/dQw4w9WgXcQ?si=x" }), d)).json();
  assert.equal(yt.ok, true);
  assert.equal(yt.platform, "youtube");
  assert.equal(yt.sourceUrl, "https://www.youtube.com/shorts/dQw4w9WgXcQ");
  assert.equal(yt.caption, "성수 파스타\n\n#성수맛집");
  const ig = await (await handleAnalyze(post({ url: "https://www.instagram.com/reel/ABC123/?igsh=x" }), d)).json();
  assert.equal(ig.platform, "instagram");
  assert.equal(ig.sourceUrl, "https://www.instagram.com/reel/ABC123/");
  assert.equal(ig.caption, "성수 파스타\n\n위치 태그: 성수 파스타집 (Seoul)");
});

test("캡션에 장소 없음 → ok:true, place_name:null", async () => {
  const { fetch } = fakeFetch([
    [/oembed/, () => jsonResponse({ title: "오늘의 브이로그 #일상" })],
    [/anthropic/, () => claudeResponse('{"place_name":null,"address":null,"category":null,"recommended_menu":[],"mood":"일상"}')],
  ]);
  const { d } = deps(fetch);
  const body = await (await handleAnalyze(post({ url: "https://vm.tiktok.com/ZMabc/" }), d)).json();
  assert.equal(body.ok, true);
  assert.equal(body.result.place_name, null);
  assert.deepEqual(body.result.recommended_menu, []);
});

async function expectError(req: Request, d: AnalyzeDeps, status: number, code: string, platform: string | null) {
  const res = await handleAnalyze(req, d);
  assert.equal(res.status, status);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.platform, platform);
  assert.equal(body.error.code, code);
  assert.equal(typeof body.error.message, "string");
}

test("BAD_REQUEST 400: body 없음 / JSON 아님 / url 없음 / GET", async () => {
  const { d, lines } = deps(happyFetch().fetch);
  await expectError(new Request("http://localhost/", { method: "POST" }), d, 400, "BAD_REQUEST", null);
  await expectError(post("{not json", true), d, 400, "BAD_REQUEST", null);
  await expectError(post({}), d, 400, "BAD_REQUEST", null);
  await expectError(post({ url: 123 }), d, 400, "BAD_REQUEST", null);
  await expectError(post(null), d, 400, "BAD_REQUEST", null);
  await expectError(new Request("http://localhost/", { method: "GET" }), d, 400, "BAD_REQUEST", null);
  assert.match(lines[0], /^\[analyze\] error=BAD_REQUEST message=/);
});

test("UNSUPPORTED_URL 422", async () => {
  const { d, lines } = deps(happyFetch().fetch);
  await expectError(post({ url: "https://naver.me/xyz" }), d, 422, "UNSUPPORTED_URL", null);
  assert.equal(lines[0], '[analyze] platform=null url="https://naver.me/xyz"');
  assert.match(lines[1], /^\[analyze\] error=UNSUPPORTED_URL message=/);
});

test("CAPTION_FETCH_FAILED 502 (platform 포함)", async () => {
  const { fetch } = fakeFetch([[/oembed/, () => new Response("", { status: 400 })]]);
  const { d, lines } = deps(fetch);
  await expectError(post({ url: "https://www.tiktok.com/@a/video/1" }), d, 502, "CAPTION_FETCH_FAILED", "tiktok");
  assert.match(lines.at(-1)!, /^\[analyze\] error=CAPTION_FETCH_FAILED message=TikTok oEmbed HTTP 400/);

  const { d: noKey } = deps(happyFetch().fetch, { youtubeApiKey: undefined });
  await expectError(post({ url: "https://youtu.be/dQw4w9WgXcQ" }), noKey, 502, "CAPTION_FETCH_FAILED", "youtube");

  const { d: noHiker, lines: igLines } = deps(happyFetch().fetch, { hikerapiKey: undefined });
  await expectError(post({ url: "https://www.instagram.com/reel/ABC123/" }), noHiker, 502, "CAPTION_FETCH_FAILED", "instagram");
  assert.match(igLines.at(-1)!, /message=HIKERAPI_KEY가 설정되지 않음/);
});

test("LLM_FAILED 502", async () => {
  const { fetch } = fakeFetch([
    [/oembed/, () => jsonResponse({ title: "캡션" })],
    [/anthropic/, () => claudeResponse("JSON 아님")],
  ]);
  const { d, lines } = deps(fetch);
  await expectError(post({ url: "https://www.tiktok.com/@a/video/1" }), d, 502, "LLM_FAILED", "tiktok");
  assert.equal(lines[1], '[analyze] caption="캡션" length=2');
  assert.match(lines.at(-1)!, /^\[analyze\] error=LLM_FAILED/);

  const { d: noKey } = deps(happyFetch().fetch, { anthropicApiKey: undefined });
  await expectError(post({ url: "https://www.tiktok.com/@a/video/1" }), noKey, 502, "LLM_FAILED", "tiktok");
});

test("로그: 캡션은 앞 300자 + 전체 길이, 외부 응답 본문은 응답이 아닌 로그 detail에만", async () => {
  const long = "🍝".repeat(1000);
  const { fetch } = fakeFetch([
    [/oembed/, () => jsonResponse({ title: long })],
    [/anthropic/, () => jsonResponse({ type: "error", error: { message: "INTERNAL-BODY-123" } }, 500)],
  ]);
  const { d, lines } = deps(fetch);
  const res = await handleAnalyze(post({ url: "https://www.tiktok.com/@a/video/1" }), d);
  const raw = await res.text();
  assert.equal(lines[1], `[analyze] caption=${JSON.stringify("🍝".repeat(300))} length=1000`);
  assert.ok(!raw.includes("INTERNAL-BODY-123"), raw);
  assert.equal(JSON.parse(raw).error.message, "Claude API HTTP 500");
  assert.match(lines.at(-1)!, /^\[analyze\] error=LLM_FAILED message=Claude API HTTP 500 detail=".*INTERNAL-BODY-123/);
});

test("로그: 사용자 입력 url은 JSON 문자열로 300자까지 (줄바꿈 주입 불가)", async () => {
  const { d, lines } = deps(happyFetch().fetch);
  await handleAnalyze(post({ url: "x\n[analyze] result={}" + "a".repeat(500) }), d);
  for (const l of lines) assert.ok(!l.includes("\n"), l);
  assert.ok(lines[0].length < 340, String(lines[0].length));
});
