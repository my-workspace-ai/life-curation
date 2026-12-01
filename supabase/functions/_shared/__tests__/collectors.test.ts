import { test } from "node:test";
import assert from "node:assert/strict";
import { buildYoutubeCaption, fetchYoutubeCaption } from "../collectors/youtube.ts";
import { buildTiktokCaption, fetchTiktokCaption } from "../collectors/tiktok.ts";
import {
  decodeHtmlEntities,
  nextInstagramUrl,
  extractInstagramCaption,
  extractQuotedCaption,
  fetchInstagramCaption,
  getMetaContent,
} from "../collectors/instagram.ts";
import { AnalyzeError } from "../types.ts";
import { fakeFetch, jsonResponse } from "./fake-fetch.ts";

const isCaptionFail = (e: unknown) => e instanceof AnalyzeError && e.code === "CAPTION_FETCH_FAILED";

// ---------- YouTube ----------
test("YouTube: 제목·설명·태그를 하나로", () => {
  const caption = buildYoutubeCaption({
    items: [{ snippet: { title: "성수 파스타 맛집", description: "서울 성동구 연무장길 12\n트러플 크림 파스타 강추", tags: ["성수맛집", "데이트 코스"] } }],
  });
  assert.equal(caption, "성수 파스타 맛집\n\n서울 성동구 연무장길 12\n트러플 크림 파스타 강추\n\n#성수맛집 #데이트코스");
});

test("YouTube: 영상 없음 → CAPTION_FETCH_FAILED", () => {
  assert.throws(() => buildYoutubeCaption({ items: [] }), isCaptionFail);
  assert.throws(() => buildYoutubeCaption({ items: [{ snippet: { title: " ", description: "" } }] }), isCaptionFail);
});

test("YouTube: 키는 X-Goog-Api-Key 헤더로만 (URL에 없음)", async () => {
  const { fetch, calls } = fakeFetch([[/googleapis\.com/, () => jsonResponse({ items: [{ snippet: { title: "t" } }] })]]);
  const caption = await fetchYoutubeCaption("dQw4w9WgXcQ", { apiKey: "KEY-SECRET", fetch });
  assert.equal(caption, "t");
  const u = new URL(calls[0].url);
  assert.equal(u.pathname, "/youtube/v3/videos");
  assert.equal(u.searchParams.get("part"), "snippet");
  assert.equal(u.searchParams.get("id"), "dQw4w9WgXcQ");
  assert.equal(u.searchParams.get("key"), null);
  assert.ok(!calls[0].url.includes("KEY-SECRET"));
  assert.equal((calls[0].init?.headers as Record<string, string>)["X-Goog-Api-Key"], "KEY-SECRET");
});

test("YouTube: 키 없음 / HTTP 에러 / 네트워크 에러", async () => {
  const { fetch } = fakeFetch([[/googleapis/, () => jsonResponse({ error: { message: "API key not valid" } }, 400)]]);
  await assert.rejects(fetchYoutubeCaption("dQw4w9WgXcQ", { apiKey: undefined, fetch }), isCaptionFail);
  await assert.rejects(fetchYoutubeCaption("dQw4w9WgXcQ", { apiKey: "K", fetch }), (e) => isCaptionFail(e) && /HTTP 400/.test((e as Error).message));
  const boom = fakeFetch([]);
  await assert.rejects(fetchYoutubeCaption("dQw4w9WgXcQ", { apiKey: "K", fetch: boom.fetch }), isCaptionFail);
});

test("YouTube: 외부 응답 본문은 message가 아닌 detail로, 키·URL은 지움", async () => {
  const { fetch } = fakeFetch([[/googleapis/, () => jsonResponse({ error: { message: "bad key SECRET-K at https://x.example/?key=SECRET-K" } }, 400)]]);
  const err = await fetchYoutubeCaption("dQw4w9WgXcQ", { apiKey: "SECRET-K", fetch }).catch((e) => e as AnalyzeError);
  assert.ok(err instanceof AnalyzeError);
  assert.equal(err.message, "YouTube API HTTP 400");
  assert.ok(err.detail && /bad key \*\*\*/.test(err.detail), err.detail);
  assert.ok(!err.detail!.includes("SECRET-K"));
  assert.ok(!err.detail!.includes("https://"));
  const deno = fakeFetch([[/googleapis/, (url) => { throw new TypeError(`error sending request for url (${url}): tcp connect error`); }]]);
  const err2 = await fetchYoutubeCaption("dQw4w9WgXcQ", { apiKey: "SECRET-K", fetch: deno.fetch }).catch((e) => e as AnalyzeError);
  assert.equal(err2.message, "YouTube API 호출 실패 (TypeError)");
  assert.ok(!err2.detail!.includes("googleapis"), err2.detail);
});

// ---------- TikTok ----------
test("TikTok: oEmbed title을 캡션으로", async () => {
  const { fetch, calls } = fakeFetch([
    [/tiktok\.com\/oembed/, () => jsonResponse({ title: "성수 숨은 파스타집 🍝 #성수맛집 #데이트코스", author_name: "foodie" })],
  ]);
  const caption = await fetchTiktokCaption("https://vm.tiktok.com/ZMabc/", { fetch });
  assert.equal(caption, "성수 숨은 파스타집 🍝 #성수맛집 #데이트코스");
  assert.equal(new URL(calls[0].url).searchParams.get("url"), "https://vm.tiktok.com/ZMabc/");
});

test("TikTok: title 없음 / 404 → CAPTION_FETCH_FAILED", async () => {
  assert.throws(() => buildTiktokCaption({ author_name: "x" }), isCaptionFail);
  assert.throws(() => buildTiktokCaption({ title: "" }), isCaptionFail);
  const { fetch } = fakeFetch([[/oembed/, () => new Response("not found", { status: 404 })]]);
  await assert.rejects(fetchTiktokCaption("https://www.tiktok.com/@a/video/1", { fetch }), isCaptionFail);
});

// ---------- Instagram ----------
test("Instagram: HTML 엔티티 디코딩", () => {
  assert.equal(decodeHtmlEntities("&quot;a&quot; &amp; &#39;b&#39; &#x1F35D; &#54620; &lt;x&gt; &unknown;"), `"a" & 'b' 🍝 한 <x> &unknown;`);
});

test("Instagram: meta 속성 순서 무관", () => {
  const html = `<meta content="B &amp; C" property="og:title"/><meta property='og:description' content='desc'>`;
  assert.equal(getMetaContent(html, "og:title"), "B & C");
  assert.equal(getMetaContent(html, "og:description"), "desc");
  assert.equal(getMetaContent(html, "og:image"), null);
});

test("Instagram: og:description에서 따옴표 안 캡션 추출 (영문/국문)", () => {
  assert.equal(
    extractQuotedCaption('1,234 likes, 5 comments - foodie on March 3, 2025: "성수 파스타 🍝 #성수맛집". '),
    "성수 파스타 🍝 #성수맛집",
  );
  assert.equal(extractQuotedCaption('좋아요 12개, 댓글 3개 - foodie님, 2025년 3월 3일: "을지로 노포 \"호프\" 추천"'), '을지로 노포 "호프" 추천');
  assert.equal(extractQuotedCaption("no quotes here"), null);
});

test("Instagram: 페이지 HTML → 캡션", () => {
  const html = `<html><head>
    <meta property="og:title" content="foodie on Instagram: &quot;성수 파스타&quot;" />
    <meta property="og:description" content="1,234 likes, 5 comments - foodie on March 3, 2025: &quot;성수 숨은 파스타집 &#x1F35D;&#10;서울 성동구 연무장길 12 #성수맛집&quot;. " />
  </head></html>`;
  assert.equal(extractInstagramCaption(html), "성수 숨은 파스타집 🍝\n서울 성동구 연무장길 12 #성수맛집");
});

test("Instagram: og:description 없으면 og:title 사용", () => {
  const html = `<meta property="og:title" content="foodie on Instagram: &quot;을지로 노포&quot;">`;
  assert.equal(extractInstagramCaption(html), "을지로 노포");
});

test("Instagram: 로그인 벽 / 메타 없음 → CAPTION_FETCH_FAILED", () => {
  assert.throws(() => extractInstagramCaption("<html><head><title>Instagram</title></head></html>"), isCaptionFail);
  assert.throws(
    () =>
      extractInstagramCaption(
        `<meta property="og:title" content="Instagram"><meta property="og:description" content="Create an account or log in to Instagram - Share what you&#039;re into.">`,
      ),
    isCaptionFail,
  );
});

test("Instagram: fetch 경로 (UA 헤더, HTTP 에러)", async () => {
  const ok = fakeFetch([[/instagram\.com/, () => new Response(`<meta property="og:description" content="x on y: &quot;캡션&quot;">`)]]);
  assert.equal(await fetchInstagramCaption("https://www.instagram.com/reel/ABC/", { fetch: ok.fetch }), "캡션");
  const headers = ok.calls[0].init?.headers as Record<string, string>;
  assert.ok(headers["User-Agent"]);
  const bad = fakeFetch([[/instagram\.com/, () => new Response("", { status: 429 })]]);
  await assert.rejects(fetchInstagramCaption("https://www.instagram.com/reel/ABC/", { fetch: bad.fetch }), isCaptionFail);
});

test("Instagram: 리다이렉트 Location → www.instagram.com 고정, 밖이면 null", () => {
  const base = "https://www.instagram.com/share/reel/TOKEN/";
  assert.equal(nextInstagramUrl("/reel/C9xYz/?igsh=1", base), "https://www.instagram.com/reel/C9xYz/?igsh=1");
  assert.equal(nextInstagramUrl("https://instagram.com/reel/C9xYz/", base), "https://www.instagram.com/reel/C9xYz/");
  assert.equal(nextInstagramUrl("http://m.instagram.com:8080/reel/C9xYz/", base), "https://www.instagram.com/reel/C9xYz/");
  assert.equal(nextInstagramUrl("https://evil.example/reel/C9xYz/", base), null);
  assert.equal(nextInstagramUrl("https://www.instagram.com.evil.example/", base), null);
  assert.equal(nextInstagramUrl("javascript:alert(1)", base), null);
});

test("Instagram: /share/ 리다이렉트를 따라가 캡션 수집", async () => {
  const { fetch, calls } = fakeFetch([
    [/\/share\//, () => new Response(null, { status: 302, headers: { location: "https://www.instagram.com/reel/C9xYz/?igsh=x" } })],
    [/\/reel\/C9xYz/, () => new Response(`<meta property="og:description" content="a on b: &quot;성수 파스타&quot;">`)],
  ]);
  assert.equal(await fetchInstagramCaption("https://www.instagram.com/share/reel/TOKEN/", { fetch }), "성수 파스타");
  assert.deepEqual(calls.map((c) => c.url), ["https://www.instagram.com/share/reel/TOKEN/", "https://www.instagram.com/reel/C9xYz/?igsh=x"]);
  for (const c of calls) {
    assert.equal(c.init?.redirect, "manual");
    assert.ok(c.init?.signal instanceof AbortSignal);
  }
});

test("Instagram: instagram.com 밖 리다이렉트 / 무한 리다이렉트 / Location 없음 → 실패", async () => {
  const out = fakeFetch([[/instagram\.com/, () => new Response(null, { status: 301, headers: { location: "https://evil.example/" } })]]);
  await assert.rejects(fetchInstagramCaption("https://www.instagram.com/share/reel/T/", { fetch: out.fetch }), isCaptionFail);
  assert.equal(out.calls.length, 1);
  const loop = fakeFetch([[/instagram\.com/, () => new Response(null, { status: 302, headers: { location: "/share/reel/T/" } })]]);
  await assert.rejects(fetchInstagramCaption("https://www.instagram.com/share/reel/T/", { fetch: loop.fetch }), isCaptionFail);
  assert.equal(loop.calls.length, 6);
  const noLoc = fakeFetch([[/instagram\.com/, () => new Response(null, { status: 302 })]]);
  await assert.rejects(fetchInstagramCaption("https://www.instagram.com/share/reel/T/", { fetch: noLoc.fetch }), isCaptionFail);
});
