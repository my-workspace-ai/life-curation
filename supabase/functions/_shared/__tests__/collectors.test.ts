import { test } from "node:test";
import assert from "node:assert/strict";
import { buildYoutubeCaption, fetchYoutubePost, pickYoutubeThumbnail } from "../collectors/youtube.ts";
import { buildTiktokCaption, fetchTiktokPost } from "../collectors/tiktok.ts";
import { buildInstagramCaption, fetchInstagramPost, nextInstagramUrl, parseTaggedLocation, pickInstagramThumbnail } from "../collectors/instagram.ts";
import { detectPlatform } from "../platform.ts";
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
  const post = await fetchYoutubePost("dQw4w9WgXcQ", { apiKey: "KEY-SECRET", fetch });
  assert.deepEqual(post, { caption: "t", location: null, thumbnailUrl: null });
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
  await assert.rejects(fetchYoutubePost("dQw4w9WgXcQ", { apiKey: undefined, fetch }), isCaptionFail);
  await assert.rejects(fetchYoutubePost("dQw4w9WgXcQ", { apiKey: "K", fetch }), (e) => isCaptionFail(e) && /HTTP 400/.test((e as Error).message));
  const boom = fakeFetch([]);
  await assert.rejects(fetchYoutubePost("dQw4w9WgXcQ", { apiKey: "K", fetch: boom.fetch }), isCaptionFail);
});

test("YouTube: 외부 응답 본문은 message가 아닌 detail로, 키·URL은 지움", async () => {
  const { fetch } = fakeFetch([[/googleapis/, () => jsonResponse({ error: { message: "bad key SECRET-K at https://x.example/?key=SECRET-K" } }, 400)]]);
  const err = await fetchYoutubePost("dQw4w9WgXcQ", { apiKey: "SECRET-K", fetch }).catch((e) => e as AnalyzeError);
  assert.ok(err instanceof AnalyzeError);
  assert.equal(err.message, "YouTube API HTTP 400");
  assert.ok(err.detail && /bad key \*\*\*/.test(err.detail), err.detail);
  assert.ok(!err.detail!.includes("SECRET-K"));
  assert.ok(!err.detail!.includes("https://"));
  const deno = fakeFetch([[/googleapis/, (url) => { throw new TypeError(`error sending request for url (${url}): tcp connect error`); }]]);
  const err2 = await fetchYoutubePost("dQw4w9WgXcQ", { apiKey: "SECRET-K", fetch: deno.fetch }).catch((e) => e as AnalyzeError);
  assert.equal(err2.message, "YouTube API 호출 실패 (TypeError)");
  assert.ok(!err2.detail!.includes("googleapis"), err2.detail);
});

// ---------- TikTok ----------
test("TikTok: oEmbed title을 캡션으로", async () => {
  const { fetch, calls } = fakeFetch([
    [/tiktok\.com\/oembed/, () => jsonResponse({ title: "성수 숨은 파스타집 🍝 #성수맛집 #데이트코스", author_name: "foodie" })],
  ]);
  const post = await fetchTiktokPost("https://vm.tiktok.com/ZMabc/", { fetch });
  assert.equal(post.caption, "성수 숨은 파스타집 🍝 #성수맛집 #데이트코스");
  assert.equal(post.thumbnailUrl, null);
  assert.equal(new URL(calls[0].url).searchParams.get("url"), "https://vm.tiktok.com/ZMabc/");
});

test("TikTok: title 없음 / 404 → CAPTION_FETCH_FAILED", async () => {
  assert.throws(() => buildTiktokCaption({ author_name: "x" }), isCaptionFail);
  assert.throws(() => buildTiktokCaption({ title: "" }), isCaptionFail);
  const { fetch } = fakeFetch([[/oembed/, () => new Response("not found", { status: 404 })]]);
  await assert.rejects(fetchTiktokPost("https://www.tiktok.com/@a/video/1", { fetch }), isCaptionFail);
});

// ---------- Instagram (HikerAPI) ----------
const IG_KEY = "hk-SECRET-hiker-key";
const igInfo = (url: string) => detectPlatform(url)!;
const LOC = { name: "성수 파스타집", address: "서울 성동구 연무장길 12", city: "Seoul", lat: 37.54, lng: 127.05 };

test("Instagram: 키는 x-access-key 헤더로만, shortcode는 code 쿼리로", async () => {
  const { fetch, calls } = fakeFetch([[/api\.hikerapi\.com/, () => jsonResponse({ caption_text: "성수 파스타 🍝", location: null })]]);
  const post = await fetchInstagramPost(igInfo("https://www.instagram.com/reel/C9xYz_1AbC/?igsh=x"), { apiKey: IG_KEY, fetch });
  assert.deepEqual(post, { caption: "성수 파스타 🍝", location: null, thumbnailUrl: null });
  assert.equal(calls.length, 1);
  const u = new URL(calls[0].url);
  assert.equal(u.origin + u.pathname, "https://api.hikerapi.com/v1/media/by/code");
  assert.equal(u.searchParams.get("code"), "C9xYz_1AbC");
  assert.deepEqual([...u.searchParams.keys()], ["code"]);
  assert.ok(!calls[0].url.includes(IG_KEY));
  assert.equal((calls[0].init?.headers as Record<string, string>)["x-access-key"], IG_KEY);
  assert.ok(calls[0].init?.signal instanceof AbortSignal);
});

test("Instagram: 캡션 + 위치 태그 조립", () => {
  assert.equal(
    buildInstagramCaption({ caption_text: "  성수 숨은 파스타집 #성수맛집\n", location: LOC }),
    "성수 숨은 파스타집 #성수맛집\n\n위치 태그: 성수 파스타집 (서울 성동구 연무장길 12, Seoul)",
  );
  assert.equal(buildInstagramCaption({ caption_text: "캡션", location: { name: "A", address: "", city: "Seoul" } }), "캡션\n\n위치 태그: A (Seoul)");
  assert.equal(buildInstagramCaption({ caption_text: "캡션", location: { name: "A", address: null, city: null } }), "캡션\n\n위치 태그: A");
  // name 없는 위치는 무시
  assert.equal(buildInstagramCaption({ caption_text: "캡션", location: { name: " ", address: "x" } }), "캡션");
});

test("Instagram: 위치만 있음 / 캡션만 있음 / 둘 다 없음", () => {
  assert.equal(buildInstagramCaption({ caption_text: null, location: LOC }), "위치 태그: 성수 파스타집 (서울 성동구 연무장길 12, Seoul)");
  assert.equal(buildInstagramCaption({ caption_text: "캡션만", location: null }), "캡션만");
  for (const m of [{ caption_text: null, location: null }, { caption_text: "  " }, {}, null]) {
    assert.throws(() => buildInstagramCaption(m), (e) => isCaptionFail(e) && (e as Error).message === "Instagram 캡션이 비어 있음");
  }
});

async function igError(handler: () => Response | Promise<Response>, opts: { apiKey?: string } = { apiKey: IG_KEY }) {
  const { fetch, calls } = fakeFetch([[/api\.hikerapi\.com/, handler]]);
  const err = await fetchInstagramPost(igInfo("https://www.instagram.com/reel/C9xYz_1AbC/"), { apiKey: opts.apiKey, fetch }).catch((e) => e);
  assert.ok(err instanceof AnalyzeError && ["CAPTION_FETCH_FAILED", "SERVICE_UNAVAILABLE"].includes(err.code), String(err));
  return { err: err as AnalyzeError, calls };
}

test("Instagram: 키 없음 → 외부 호출 없이 실패", async () => {
  const { err, calls } = await igError(() => jsonResponse({}), {});
  assert.equal(err.message, "HIKERAPI_KEY가 설정되지 않음");
  assert.equal(calls.length, 0);
});

test("Instagram: 402 / 404 / 429 / 타임아웃 / 깨진 JSON", async () => {
  const insufficient = { state: false, error: "Top up your account at https://hikerapi.com/billing", exc_type: "InsufficientFunds" };
  const r402 = await igError(() => jsonResponse(insufficient, 402));
  assert.equal(r402.err.code, "SERVICE_UNAVAILABLE");
  assert.ok(!/크레딧|API/.test(r402.err.message), "내부 사정은 응답에 싣지 않는다");
  assert.match(r402.err.detail ?? "", /크레딧 부족/);
  assert.match(r402.err.detail ?? "", /InsufficientFunds/);
  assert.ok(!(r402.err.detail ?? "").includes("https://"));
  assert.equal((await igError(() => jsonResponse({ detail: "Not found" }, 404))).err.message, "Instagram 게시물을 찾을 수 없음 (비공개/삭제)");
  const r429 = await igError(() => new Response("rate limited", { status: 429 }));
  assert.equal(r429.err.code, "SERVICE_UNAVAILABLE");
  assert.notEqual(r429.err.message, r402.err.message);
  assert.equal((await igError(() => new Response("x", { status: 500 }))).err.code, "CAPTION_FETCH_FAILED");
  const timeout = await igError(() => {
    throw new DOMException("Signal timed out.", "TimeoutError");
  });
  assert.equal(timeout.err.message, "Instagram 수집 API 호출 실패 (TimeoutError)");
  assert.equal((await igError(() => new Response("{caption_text:", { status: 200 }))).err.message, "Instagram 수집 API 응답 JSON 파싱 실패");
});

test("Instagram: 오류 message에는 외부 본문이 없고, detail의 키는 마스킹", async () => {
  const body = await igError(() => new Response(`bad key ${IG_KEY} at https://api.hikerapi.com/x`, { status: 403 }));
  assert.equal(body.err.message, "Instagram 수집 API HTTP 403");
  assert.match(body.err.detail ?? "", /bad key \*\*\*/);
  assert.ok(!body.err.detail!.includes(IG_KEY));
  const net = await igError(() => {
    throw new TypeError(`error sending request for url (https://api.hikerapi.com/v1/media/by/code?code=X): ${IG_KEY}`);
  });
  assert.equal(net.err.message, "Instagram 수집 API 호출 실패 (TypeError)");
  assert.ok(!net.err.detail!.includes(IG_KEY), net.err.detail);
  assert.ok(!net.err.detail!.includes("hikerapi.com"), net.err.detail);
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

test("Instagram: /share/ 리다이렉트로 코드를 얻으면 HTML은 읽지 않고 HikerAPI 호출", async () => {
  const { fetch, calls } = fakeFetch([
    [/\/share\/reel\/TOKEN/, () => new Response(null, { status: 302, headers: { location: "/share/p/TOKEN2/" } })],
    [/\/share\/p\/TOKEN2/, () => new Response(null, { status: 301, headers: { location: "https://www.instagram.com/reel/C9xYz/?igsh=x" } })],
    [/www\.instagram\.com\/reel\//, () => { throw new Error("게시물 페이지를 요청하면 안 됨"); }],
    [/api\.hikerapi\.com/, () => jsonResponse({ caption_text: "성수 파스타", location: null })],
  ]);
  const info = igInfo("https://www.instagram.com/share/reel/TOKEN/");
  assert.equal(info.id, null);
  assert.equal((await fetchInstagramPost(info, { apiKey: IG_KEY, fetch })).caption, "성수 파스타");
  assert.deepEqual(calls.map((c) => c.url), [
    "https://www.instagram.com/share/reel/TOKEN/",
    "https://www.instagram.com/share/p/TOKEN2/",
    "https://api.hikerapi.com/v1/media/by/code?code=C9xYz",
  ]);
  for (const c of calls.slice(0, 2)) {
    assert.equal(c.init?.redirect, "manual");
    assert.ok(c.init?.signal instanceof AbortSignal);
    assert.equal(c.init?.headers, undefined, "공유 링크 요청에 키·헤더를 싣지 않음");
  }
});

test("Instagram: instagram.com 밖 리다이렉트 / 무한 리다이렉트 / Location 없음 / 200(코드 없음) → 실패, HikerAPI 미호출", async () => {
  const share = (h: () => Response) => fakeFetch([[/instagram\.com/, h]]);
  const run = (f: ReturnType<typeof share>) =>
    fetchInstagramPost(igInfo("https://www.instagram.com/share/reel/T/"), { apiKey: IG_KEY, fetch: f.fetch });

  const out = share(() => new Response(null, { status: 301, headers: { location: "https://evil.example/reel/ABC/" } }));
  await assert.rejects(run(out), isCaptionFail);
  assert.equal(out.calls.length, 1);
  const loop = share(() => new Response(null, { status: 302, headers: { location: "/share/reel/T/" } }));
  await assert.rejects(run(loop), (e) => isCaptionFail(e) && /너무 많음/.test((e as Error).message));
  assert.equal(loop.calls.length, 6);
  const noLoc = share(() => new Response(null, { status: 302 }));
  await assert.rejects(run(noLoc), isCaptionFail);
  const page = share(() => new Response("<html>login</html>", { status: 200 }));
  await assert.rejects(run(page), isCaptionFail);
  for (const f of [out, loop, noLoc, page]) assert.ok(f.calls.every((c) => !c.url.includes("hikerapi")));
});

test("Instagram: 위치 태그 → location (이름·주소·도시·좌표)", async () => {
  const { fetch } = fakeFetch([[/api\.hikerapi\.com/, () => jsonResponse({ caption_text: "캡션", location: LOC })]]);
  const post = await fetchInstagramPost(igInfo("https://www.instagram.com/p/C9xYz_1AbC/"), { apiKey: IG_KEY, fetch });
  assert.deepEqual(post.location, { name: "성수 파스타집", address: "서울 성동구 연무장길 12", city: "Seoul", lat: 37.54, lng: 127.05 });
});

test("parseTaggedLocation: 이름 없음 → null, 빈 문자열 → null, 잘못된 좌표는 둘 다 null", () => {
  assert.equal(parseTaggedLocation(null), null);
  assert.equal(parseTaggedLocation([LOC]), null);
  assert.equal(parseTaggedLocation({ name: " ", lat: 1, lng: 1 }), null);
  assert.deepEqual(parseTaggedLocation({ name: "A", address: "", city: " " }), { name: "A", address: null, city: null, lat: null, lng: null });
  assert.deepEqual(parseTaggedLocation({ name: "A", lat: "37.5", lng: "127.0" }), { name: "A", address: null, city: null, lat: 37.5, lng: 127 });
  for (const [lat, lng] of [[0, 0], [91, 127], [37, 181], [37, null], [NaN, 127], ["", 127], [true, 127]]) {
    const loc = parseTaggedLocation({ name: "A", lat, lng })!;
    assert.equal(loc.lat, null, `${lat},${lng}`);
    assert.equal(loc.lng, null, `${lat},${lng}`);
  }
});

// ---------- 썸네일 ----------
test("YouTube 썸네일: 가장 큰 크기부터, https만", async () => {
  const snippet = (thumbnails: unknown) => ({ items: [{ snippet: { title: "t", thumbnails } }] });
  assert.equal(
    pickYoutubeThumbnail(snippet({ default: { url: "https://i.ytimg.com/vi/x/default.jpg" }, high: { url: "https://i.ytimg.com/vi/x/hqdefault.jpg" } })),
    "https://i.ytimg.com/vi/x/hqdefault.jpg",
  );
  assert.equal(
    pickYoutubeThumbnail(snippet({ maxres: { url: "http://i.ytimg.com/vi/x/maxres.jpg" }, medium: { url: "https://i.ytimg.com/vi/x/mq.jpg" } })),
    "https://i.ytimg.com/vi/x/mq.jpg",
  );
  assert.equal(pickYoutubeThumbnail(snippet(undefined)), null);
  assert.equal(pickYoutubeThumbnail({ items: [] }), null);
  const { fetch } = fakeFetch([[/googleapis/, () => jsonResponse(snippet({ high: { url: "https://i.ytimg.com/vi/x/hq.jpg" } }))]]);
  assert.equal((await fetchYoutubePost("dQw4w9WgXcQ", { apiKey: "K", fetch })).thumbnailUrl, "https://i.ytimg.com/vi/x/hq.jpg");
});

test("TikTok 썸네일: oEmbed thumbnail_url (https만)", async () => {
  const ok = fakeFetch([[/oembed/, () => jsonResponse({ title: "t", thumbnail_url: "https://p16-sign.tiktokcdn.com/x.jpeg?x-expires=1" })]]);
  assert.equal((await fetchTiktokPost("https://vm.tiktok.com/Z/", { fetch: ok.fetch })).thumbnailUrl, "https://p16-sign.tiktokcdn.com/x.jpeg?x-expires=1");
  const bad = fakeFetch([[/oembed/, () => jsonResponse({ title: "t", thumbnail_url: "javascript:alert(1)" })]]);
  assert.equal((await fetchTiktokPost("https://vm.tiktok.com/Z/", { fetch: bad.fetch })).thumbnailUrl, null);
});

test("Instagram 썸네일: thumbnail_url, 없으면 resources[0].thumbnail_url", async () => {
  assert.equal(pickInstagramThumbnail({ thumbnail_url: "https://scontent.cdninstagram.com/a.jpg" }), "https://scontent.cdninstagram.com/a.jpg");
  assert.equal(
    pickInstagramThumbnail({ thumbnail_url: null, resources: [{ thumbnail_url: "https://scontent.cdninstagram.com/b.jpg" }] }),
    "https://scontent.cdninstagram.com/b.jpg",
  );
  assert.equal(pickInstagramThumbnail({ thumbnail_url: "ftp://x/a.jpg", resources: "x" }), null);
  assert.equal(pickInstagramThumbnail(null), null);
  const { fetch } = fakeFetch([[/api\.hikerapi\.com/, () => jsonResponse({ caption_text: "c", thumbnail_url: "https://scontent.cdninstagram.com/c.jpg" })]]);
  const post = await fetchInstagramPost(igInfo("https://www.instagram.com/p/C9xYz_1AbC/"), { apiKey: IG_KEY, fetch });
  assert.equal(post.thumbnailUrl, "https://scontent.cdninstagram.com/c.jpg");
});
