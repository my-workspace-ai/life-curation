// 저장 흐름 순수 함수 단위 테스트: JWT 판별, 썸네일 호스트·MIME·크기, DB 행 → Place, URL 조립
import { test } from "node:test";
import assert from "node:assert/strict";
import { bearerToken, decodeJwtPayload, isUuid, userTokenCandidate, verifyUser } from "../auth.ts";
import {
  THUMBNAIL_MAX_BYTES,
  downloadThumbnail,
  isAllowedThumbnailHost,
  isAllowedThumbnailUrl,
  readLimited,
  thumbnailMime,
} from "../thumbnail.ts";
import { SAVE_LIMITS, parseSaveResult, publicThumbnailUrl, rowToPlace, rowToSavedPost, saveAnalysisBody, savedPostQueryUrl } from "../posts.ts";
import { SaveStepError, normalizeSupabaseUrl } from "../supabase.ts";
import { fakeFetch, jsonResponse } from "./fake-fetch.ts";

const UID = "11111111-2222-4333-8444-555555555555";

function b64url(s: string): string {
  return Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function jwt(payload: Record<string, unknown>): string {
  return `${b64url('{"alg":"HS256","typ":"JWT"}')}.${b64url(JSON.stringify(payload))}.c2lnbmF0dXJl`;
}

// ---- JWT 판별 ----

test("bearerToken: Bearer 접두사(대소문자 무관)만", () => {
  assert.equal(bearerToken("Bearer abc"), "abc");
  assert.equal(bearerToken("bearer  abc "), "abc");
  assert.equal(bearerToken("Basic abc"), null);
  assert.equal(bearerToken("Bearer a b"), null);
  assert.equal(bearerToken(null), null);
  assert.equal(bearerToken(""), null);
});

test("decodeJwtPayload: base64url + UTF-8, JWT 모양이 아니면 null", () => {
  assert.deepEqual(decodeJwtPayload(jwt({ sub: UID, role: "authenticated", name: "한글?>" })), { sub: UID, role: "authenticated", name: "한글?>" });
  assert.equal(decodeJwtPayload("sb_publishable_abc"), null);
  assert.equal(decodeJwtPayload("a.b"), null);
  assert.equal(decodeJwtPayload("a.!!!.c"), null);
  assert.equal(decodeJwtPayload(`x.${b64url("not json")}.y`), null);
  assert.equal(decodeJwtPayload(`x.${b64url("[1,2]")}.y`), null);
  assert.equal(decodeJwtPayload("x.a.y"), null); // 길이 1 (잘못된 base64)
});

test("userTokenCandidate: role authenticated + sub 일 때만", () => {
  const t = jwt({ sub: UID, role: "authenticated", exp: 1 });
  assert.deepEqual(userTokenCandidate(`Bearer ${t}`), { token: t, sub: UID });
  assert.equal(userTokenCandidate(`Bearer ${jwt({ role: "anon", iss: "supabase" })}`), null); // 레거시 anon 키
  assert.equal(userTokenCandidate(`Bearer ${jwt({ role: "service_role" })}`), null);
  assert.equal(userTokenCandidate(`Bearer ${jwt({ role: "authenticated" })}`), null); // sub 없음
  assert.equal(userTokenCandidate(`Bearer ${jwt({ role: "authenticated", sub: "" })}`), null);
  assert.equal(userTokenCandidate(`Bearer ${jwt({ role: "authenticated", sub: 1 })}`), null);
  assert.equal(userTokenCandidate("Bearer sb_publishable_abc"), null);
  assert.equal(userTokenCandidate(null), null);
});

test("isUuid", () => {
  assert.ok(isUuid(UID));
  assert.ok(!isUuid("../etc"));
  assert.ok(!isUuid(1));
});

test("verifyUser: 200 + id 일치 → ok / 401·403 + 토큰 오류 코드·불일치 → invalid / 그 밖 401·403·5xx·네트워크 → unavailable", async () => {
  const c = { token: jwt({ sub: UID, role: "authenticated" }), sub: UID };
  const base = { supabaseUrl: "https://x.supabase.co", anonKey: "ANONKEY" };
  const run = (h: () => Response | Promise<Response>) => verifyUser(c, { ...base, fetch: fakeFetch([[/\/auth\/v1\/user$/, h]]).fetch });

  const { fetch, calls } = fakeFetch([[/\/auth\/v1\/user$/, () => jsonResponse({ id: UID })]]);
  assert.deepEqual(await verifyUser(c, { ...base, fetch }), { status: "ok", userId: UID, isAnonymous: false });
  const h = calls[0].init?.headers as Record<string, string>;
  assert.equal(h.apikey, "ANONKEY");
  assert.equal(h.Authorization, `Bearer ${c.token}`);
  assert.ok(calls[0].init?.signal instanceof AbortSignal);

  // GoTrue 형식 두 가지 (error_code 필드 / 문자열 code)
  assert.equal((await run(() => jsonResponse({ code: 403, error_code: "bad_jwt", msg: "token is expired" }, 403))).status, "invalid");
  assert.equal((await run(() => jsonResponse({ code: "session_not_found", message: "x" }, 401))).status, "invalid");
  assert.equal((await run(() => jsonResponse({ code: 404, error_code: "user_not_found" }, 403))).status, "invalid");
  // 토큰 오류 코드가 아닌 401·403 = 서버 설정 문제 → 무효로 보지 않음 (전원 로그아웃 방지)
  assert.equal((await run(() => jsonResponse({ message: "Invalid API key", hint: "Double check" }, 401))).status, "unavailable");
  assert.equal((await run(() => jsonResponse({ code: 401, error_code: "no_authorization" }, 401))).status, "unavailable");
  assert.equal((await run(() => jsonResponse({ msg: "expired" }, 401))).status, "unavailable");
  assert.equal((await run(() => jsonResponse({ id: "99999999-2222-4333-8444-555555555555" }))).status, "invalid");
  assert.equal((await run(() => jsonResponse({}, 500))).status, "unavailable");
  assert.equal((await run(() => jsonResponse({}, 429))).status, "unavailable");
  assert.equal((await run(() => new Response("not json"))).status, "unavailable");
  assert.equal((await run(() => Promise.reject(new TypeError("network")))).status, "unavailable");
  // 응답 본문에 토큰이 섞여 와도 detail 에서 가림
  const r = await run(() => new Response(JSON.stringify({ error_code: "bad_jwt", msg: `bad ${c.token} ANONKEY` }), { status: 401 }));
  assert.equal(r.status, "invalid");
  if (r.status === "invalid") assert.ok(!r.detail?.includes(c.token) && !r.detail?.includes("ANONKEY"), r.detail);
});

// ---- 썸네일 ----

test("isAllowedThumbnailHost: 정확히 같거나 하위 도메인만", () => {
  for (const h of ["i.ytimg.com", "scontent-icn2-1.cdninstagram.com", "cdninstagram.com", "scontent.xx.fbcdn.net", "p16-sign.tiktokcdn.com", "p19.tiktokcdn-us.com", "I.YTIMG.COM"]) {
    assert.ok(isAllowedThumbnailHost(h), h);
  }
  for (const h of ["evilcdninstagram.com", "cdninstagram.com.evil.com", "ytimg.com", "x.ytimg.com", "fbcdn.net.attacker.io", "tiktokcdn-us.com.evil", "localhost", "169.254.169.254"]) {
    assert.ok(!isAllowedThumbnailHost(h), h);
  }
});

test("isAllowedThumbnailUrl: https + 기본 포트 + 계정 정보 없음", () => {
  assert.ok(isAllowedThumbnailUrl("https://i.ytimg.com/vi/x/hqdefault.jpg"));
  assert.ok(!isAllowedThumbnailUrl("http://i.ytimg.com/vi/x/hqdefault.jpg"));
  assert.ok(!isAllowedThumbnailUrl("https://i.ytimg.com:8443/a.jpg"));
  assert.ok(!isAllowedThumbnailUrl("https://u:p@i.ytimg.com/a.jpg"));
  assert.ok(!isAllowedThumbnailUrl("https://example.com/a.jpg"));
  assert.ok(!isAllowedThumbnailUrl("not a url"));
});

test("thumbnailMime: jpeg·png·webp 만, 파라미터 무시", () => {
  assert.equal(thumbnailMime("image/jpeg"), "image/jpeg");
  assert.equal(thumbnailMime("Image/PNG; charset=binary"), "image/png");
  assert.equal(thumbnailMime("image/webp"), "image/webp");
  assert.equal(thumbnailMime("image/gif"), null);
  assert.equal(thumbnailMime("text/html"), null);
  assert.equal(thumbnailMime("image/svg+xml"), null);
  assert.equal(thumbnailMime(null), null);
});

test("readLimited: 실제 바이트 수로 제한 (content-length 와 무관)", async () => {
  const stream = (n: number, chunk = 1000) =>
    new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < n; i += chunk) c.enqueue(new Uint8Array(Math.min(chunk, n - i)));
        c.close();
      },
    });
  assert.equal((await readLimited(new Response(stream(5000)), 5000)).byteLength, 5000);
  await assert.rejects(readLimited(new Response(stream(5001)), 5000), SaveStepError);
});

test("downloadThumbnail: 성공 시 MIME → 확장자, redirect:error + signal", async () => {
  const { fetch, calls } = fakeFetch([[/ytimg/, () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/webp" } })]]);
  const t = await downloadThumbnail("https://i.ytimg.com/a", fetch);
  assert.equal(t.ext, "webp");
  assert.equal(t.mime, "image/webp");
  assert.equal(t.bytes.byteLength, 3);
  assert.equal(calls[0].init?.redirect, "error");
  assert.ok(calls[0].init?.signal instanceof AbortSignal);
});

test("downloadThumbnail: 호스트 불허면 호출하지 않음 / 3xx·비200·MIME·content-length·실제 크기·빈 본문 → thumbnail 실패", async () => {
  const cases: Array<[string, () => Response]> = [
    ["redirect", () => new Response(null, { status: 302, headers: { location: "https://evil.example/" } })],
    ["404", () => new Response("nope", { status: 404 })],
    ["mime", () => new Response("<html>", { headers: { "content-type": "text/html" } })],
    ["content-length", () => new Response("x", { headers: { "content-type": "image/jpeg", "content-length": String(THUMBNAIL_MAX_BYTES + 1) } })],
    ["actual", () => new Response(new Uint8Array(THUMBNAIL_MAX_BYTES + 1), { headers: { "content-type": "image/jpeg" } })],
    ["empty", () => new Response(new Uint8Array(0), { headers: { "content-type": "image/jpeg" } })],
  ];
  for (const [name, h] of cases) {
    await assert.rejects(downloadThumbnail("https://i.ytimg.com/a.jpg", fakeFetch([[/ytimg/, h]]).fetch), (e: unknown) => {
      assert.ok(e instanceof SaveStepError, name);
      assert.equal((e as SaveStepError).stage, "thumbnail", name);
      return true;
    });
  }
  const { fetch, calls } = fakeFetch([]);
  await assert.rejects(downloadThumbnail("https://evil.example/a.jpg", fetch), SaveStepError);
  assert.equal(calls.length, 0);
});

// ---- DB 행 → Place, URL 조립 ----

test("normalizeSupabaseUrl: 끝 슬래시 제거, http(s)만", () => {
  assert.equal(normalizeSupabaseUrl("https://abc.supabase.co/"), "https://abc.supabase.co");
  assert.equal(normalizeSupabaseUrl("http://kong:8000"), "http://kong:8000");
  assert.equal(normalizeSupabaseUrl(""), null);
  assert.equal(normalizeSupabaseUrl(undefined), null);
  assert.equal(normalizeSupabaseUrl("ftp://x"), null);
  assert.equal(normalizeSupabaseUrl("nope"), null);
});

test("savedPostQueryUrl / publicThumbnailUrl", () => {
  const u = savedPostQueryUrl("https://abc.supabase.co", "tiktok:url:https://vm.tiktok.com/Z?a=1&b=2");
  assert.ok(u.startsWith("https://abc.supabase.co/rest/v1/posts?select=id,caption,thumbnail_path,thumbnail_source_url,places("), u);
  assert.ok(u.includes("&post_key=eq.tiktok%3Aurl%3Ahttps%3A%2F%2Fvm.tiktok.com%2FZ%3Fa%3D1%26b%3D2&"), u);
  assert.ok(u.includes("&places.order=position.asc&limit=1"), u);
  assert.equal(new URL(u).searchParams.get("post_key"), "eq.tiktok:url:https://vm.tiktok.com/Z?a=1&b=2");
  assert.equal(
    publicThumbnailUrl("https://abc.supabase.co", `${UID}/f.jpg`),
    `https://abc.supabase.co/storage/v1/object/public/thumbnails/${UID}/f.jpg`,
  );
});

test("rowToPlace: DB 전용 필드 제외, 좌표 짝, 지도 링크 없으면 다시 조립", () => {
  const p = rowToPlace({
    id: "x",
    position: 0,
    user_id: UID,
    is_public: false,
    place_name: "성수 파스타집",
    address: "서울 성동구",
    category: null,
    recommended_menu: ["파스타", 3, ""],
    mood: "데이트",
    lat: 37.5,
    lng: 127.1,
    naver_map_url: "https://map.naver.com/p/search/a",
    kakao_map_url: "https://map.kakao.com/link/map/a",
  });
  assert.deepEqual(p, {
    place_name: "성수 파스타집",
    address: "서울 성동구",
    category: null,
    recommended_menu: ["파스타"],
    mood: "데이트",
    lat: 37.5,
    lng: 127.1,
    naver_map_url: "https://map.naver.com/p/search/a",
    kakao_map_url: "https://map.kakao.com/link/map/a",
  });
  const q = rowToPlace({ place_name: "카페", lat: 1, lng: null, recommended_menu: null });
  assert.equal(q?.lat, null);
  assert.equal(q?.lng, null);
  assert.deepEqual(q?.recommended_menu, []);
  assert.match(q?.naver_map_url ?? "", /^https:\/\/map\.naver\.com\/p\/search\//);
  assert.equal(rowToPlace({ place_name: "" }), null);
  assert.equal(rowToPlace(null), null);
});

test("rowToSavedPost: position 순, 이상한 행은 null", () => {
  const s = rowToSavedPost({
    id: "post-1",
    caption: "캡션",
    thumbnail_path: null,
    places: [
      { position: 1, place_name: "B" },
      { position: 0, place_name: "A" },
    ],
  });
  assert.deepEqual(s?.places.map((p) => p.place_name), ["A", "B"]);
  assert.equal(s?.thumbnailPath, null);
  assert.deepEqual(rowToSavedPost({ id: "p", caption: "", places: null })?.places, []);
  assert.equal(rowToSavedPost({ caption: "x" }), null);
  assert.equal(rowToSavedPost([]), null);
});

test("saveAnalysisBody / parseSaveResult: 마이그레이션 파라미터·반환 모양", () => {
  assert.deepEqual(
    Object.keys(saveAnalysisBody({ postKey: "k", sourceUrl: "u", platform: "youtube", caption: "c", thumbnailPath: null, thumbnailSourceUrl: null, places: [] })),
    ["p_post_key", "p_source_url", "p_platform", "p_caption", "p_thumbnail_path", "p_thumbnail_source_url", "p_places"],
  );
  assert.deepEqual(parseSaveResult([{ post_id: "p", existing: false }]), { postId: "p", existing: false });
  assert.deepEqual(parseSaveResult({ post_id: "p", existing: true }), { postId: "p", existing: true });
  assert.equal(parseSaveResult([]), null);
  assert.equal(parseSaveResult([{ post_id: null, existing: false }]), null);
  assert.equal(parseSaveResult([{ post_id: "p", existing: "false" }]), null);
});

test("saveAnalysisBody: DB 상한(SAVE_LIMITS)에 맞게 자름, 원본 썸네일은 https만", () => {
  const long = (n: number) => "가".repeat(n);
  const place = {
    place_name: long(300), address: long(400), category: long(60), mood: long(120),
    recommended_menu: Array.from({ length: 30 }, () => long(150)),
    lat: null, lng: null, naver_map_url: "https://map.naver.com/p/search/a", kakao_map_url: "https://map.kakao.com/link/search/a",
  };
  const b = saveAnalysisBody({
    postKey: "k", sourceUrl: "https://u", platform: "youtube", caption: long(7000), thumbnailPath: null,
    thumbnailSourceUrl: "http://i.ytimg.com/a.jpg", places: Array.from({ length: 12 }, () => place),
  }) as any;
  assert.equal([...b.p_caption].length, SAVE_LIMITS.caption);
  assert.equal(b.p_places.length, SAVE_LIMITS.places);
  const p = b.p_places[0];
  assert.equal([...p.place_name].length, SAVE_LIMITS.placeName);
  assert.equal([...p.address].length, SAVE_LIMITS.address);
  assert.equal([...p.category].length, SAVE_LIMITS.category);
  assert.equal([...p.mood].length, SAVE_LIMITS.mood);
  assert.equal(p.recommended_menu.length, SAVE_LIMITS.menuItems);
  assert.equal([...p.recommended_menu[0]].length, SAVE_LIMITS.menuItem);
  assert.equal(b.p_thumbnail_source_url, null);
  assert.equal((saveAnalysisBody({ postKey: "k", sourceUrl: "https://u", platform: "youtube", caption: "c", thumbnailPath: null, thumbnailSourceUrl: "https://i.ytimg.com/a.jpg", places: [] }) as any).p_thumbnail_source_url, "https://i.ytimg.com/a.jpg");
});
