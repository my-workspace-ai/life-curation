// E2E: 저장 + My Page 백엔드 (계약 "저장"). 공유 텍스트 → handleAnalyze → 가짜 Supabase(Auth·PostgREST·Storage).
// 실행: node --experimental-strip-types --no-warnings --test tests/e2e/*.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ALLOWED_HOSTS,
  ANTHROPIC_KEY,
  HIKERAPI_KEY,
  SUPABASE_ANON,
  SUPABASE_URL,
  YOUTUBE_KEY,
  YT_ID,
  json,
  outboundHosts,
  shareToAnalyze,
} from "./helpers.ts";
import type { Call, Handler, Upstreams } from "./helpers.ts";

const UID = "6f1c2b3a-1234-4abc-8def-0123456789ab";
const OTHER_UID = "00000000-0000-4000-8000-000000000000";
const POST_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function b64url(s: string): string {
  return Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
/** 사용자 access token 모양 (서명은 가짜. 검증은 /auth/v1/user 가 한다) */
const USER_TOKEN = `${b64url('{"alg":"HS256","typ":"JWT"}')}.${b64url(JSON.stringify({ sub: UID, role: "authenticated", exp: 9999999999 }))}.USER-TOKEN-sig-0005`;
const AUTH = `Bearer ${USER_TOKEN}`;

const SHORTS = `https://youtube.com/shorts/${YT_ID}?si=share`;
const SOURCE_URL = `https://www.youtube.com/shorts/${YT_ID}`;
/** 같은 게시물 판별 키 (guard.ts cacheKey) */
const POST_KEY = `youtube:${YT_ID}`;
const YT_THUMB = `https://i.ytimg.com/vi/${YT_ID}/maxresdefault.jpg`;

const ytWithThumb = (thumb: string | null): Handler => () =>
  json({
    items: [
      {
        snippet: {
          title: "성수 파스타 맛집 #shorts",
          description: "성수동 트러플 파스타",
          tags: [],
          ...(thumb ? { thumbnails: { maxres: { url: thumb, width: 1280, height: 720 } } } : {}),
        },
      },
    ],
  });

interface FakeSupabase {
  handler: Handler;
  /** 저장된 게시물 (source_url → row) */
  posts: Map<string, any>;
  uploads: Array<{ path: string; contentType: string | null; bytes: number }>;
  deletes: string[];
  rpcBodies: any[];
}

interface FakeOpts {
  auth?: Handler;
  lookup?: Handler;
  upload?: Handler;
  rpc?: Handler;
}

/** 사용자 토큰·anon 키 헤더를 확인하는 가짜 Supabase */
function fakeSupabase(opts: FakeOpts = {}): FakeSupabase {
  const posts = new Map<string, any>();
  const uploads: FakeSupabase["uploads"] = [];
  const deletes: string[] = [];
  const rpcBodies: any[] = [];
  const handler: Handler = async (url, init) => {
    const u = new URL(url);
    const h = new Headers(init?.headers);
    assert.equal(h.get("apikey"), SUPABASE_ANON, `apikey: ${u.pathname}`);
    assert.equal(h.get("authorization"), AUTH, `authorization: ${u.pathname}`);
    assert.ok(init?.signal instanceof AbortSignal, `signal 없음: ${u.pathname}`);
    const method = init?.method ?? "GET";

    if (u.pathname === "/auth/v1/user") {
      return opts.auth ? await opts.auth(url, init) : json({ id: UID, aud: "authenticated", role: "authenticated" });
    }
    if (u.pathname === "/rest/v1/posts" && method === "GET") {
      if (opts.lookup) return await opts.lookup(url, init);
      assert.match(u.searchParams.get("select") ?? "", /places\(/);
      assert.equal(u.searchParams.get("places.order"), "position.asc");
      assert.equal(u.searchParams.get("limit"), "1");
      const key = (u.searchParams.get("post_key") ?? "").replace(/^eq\./, "");
      const row = posts.get(key);
      return json(row ? [row] : []);
    }
    const obj = /^\/storage\/v1\/object\/thumbnails\/(.+)$/.exec(u.pathname);
    if (obj && method === "POST") {
      const bytes = (init?.body as ArrayBuffer).byteLength;
      uploads.push({ path: obj[1], contentType: h.get("content-type"), bytes });
      return opts.upload ? await opts.upload(url, init) : json({ Key: `thumbnails/${obj[1]}`, Id: "x" });
    }
    if (obj && method === "DELETE") {
      deletes.push(obj[1]);
      return json({ message: "deleted" });
    }
    if (u.pathname === "/rest/v1/rpc/save_analysis" && method === "POST") {
      const body = JSON.parse(String(init?.body));
      rpcBodies.push(body);
      if (opts.rpc) return await opts.rpc(url, init);
      const prev = posts.get(body.p_post_key);
      if (prev) return json([{ post_id: prev.id, existing: true }]);
      posts.set(body.p_post_key, {
        id: POST_ID,
        caption: body.p_caption,
        thumbnail_path: body.p_thumbnail_path,
        thumbnail_source_url: body.p_thumbnail_source_url,
        places: body.p_places.map((p: any, i: number) => ({ ...p, position: i })),
      });
      return json([{ post_id: POST_ID, existing: false }]);
    }
    throw new Error(`unexpected supabase call: ${method} ${url}`);
  };
  return { handler, posts, uploads, deletes, rpcBodies };
}

const SUPA_DEPS = { supabaseUrl: `${SUPABASE_URL}/`, supabaseAnonKey: SUPABASE_ANON }; // 끝 슬래시도 처리

async function share(sb: FakeSupabase, over: Upstreams = {}, authorization = AUTH, text = SHORTS) {
  return await shareToAnalyze(text, { supabase: sb.handler, youtube: ytWithThumb(YT_THUMB), ...over }, SUPA_DEPS, authorization);
}

function paths(calls: Call[]): string[] {
  return calls.map((c) => `${new URL(c.url).hostname}${new URL(c.url).pathname}`);
}

/** 응답·로그 어디에도 비밀값이 없어야 한다 */
function assertNoSecrets(r: { raw: string; logs: string[] }) {
  const all = [r.raw, ...r.logs].join("\n");
  for (const s of [USER_TOKEN, "USER-TOKEN-sig-0005", SUPABASE_ANON, "ANON-SECRET", ANTHROPIC_KEY, YOUTUBE_KEY, HIKERAPI_KEY]) {
    assert.ok(!all.includes(s), `비밀값 노출: ${s}`);
  }
}

test("비로그인(publishable 키): Supabase 호출 없음, saved:null, 원본 썸네일, user=anon", async () => {
  const sb = fakeSupabase();
  const r = await share(sb, {}, "Bearer sb_publishable_test");
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.saved, null);
  assert.ok("saved" in r.body);
  assert.equal(r.body.thumbnailUrl, YT_THUMB);
  assert.deepEqual(outboundHosts(r.calls), ["www.googleapis.com", "api.anthropic.com"]);
  assert.ok(r.logs.includes("[analyze] user=anon"));
  assert.ok(!r.logs.some((l) => l.includes("save_error") || l.includes("saved post")));
});

test("비로그인: 레거시 anon JWT(role anon) 도 비로그인, Authorization 없음도 비로그인", async () => {
  for (const auth of [`Bearer ${SUPABASE_ANON}`, ""]) {
    const sb = fakeSupabase();
    const r = await share(sb, {}, auth);
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.saved, null);
    assert.ok(!outboundHosts(r.calls).includes("abcdefghijklmnop.supabase.co"));
  }
});

test("로그인 + 신규 저장: 검증 → 조회 → 분석 → 썸네일 복사 → RPC, 응답 thumbnailUrl 은 Storage 공개 URL", async () => {
  const sb = fakeSupabase();
  const r = await share(sb);
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.body.ok, true);
  assert.deepEqual(r.body.saved, { postId: POST_ID, existing: false });

  // 호출 순서
  assert.deepEqual(paths(r.calls), [
    "abcdefghijklmnop.supabase.co/auth/v1/user",
    "abcdefghijklmnop.supabase.co/rest/v1/posts",
    "www.googleapis.com/youtube/v3/videos",
    "api.anthropic.com/v1/messages",
    "i.ytimg.com" + new URL(YT_THUMB).pathname,
    `abcdefghijklmnop.supabase.co/storage/v1/object/thumbnails/${sb.uploads[0].path}`,
    "abcdefghijklmnop.supabase.co/rest/v1/rpc/save_analysis",
  ]);
  for (const h of outboundHosts(r.calls)) assert.ok(ALLOWED_HOSTS.has(h), h);
  for (const c of r.calls) assert.ok(c.init?.signal instanceof AbortSignal, `signal 없음: ${c.url}`);
  const thumbCall = r.calls.find((c) => new URL(c.url).hostname === "i.ytimg.com");
  assert.equal(thumbCall?.init?.redirect, "error");

  // 업로드: {uid}/{uuid}.jpg, content-type
  assert.equal(sb.uploads.length, 1);
  assert.match(sb.uploads[0].path, new RegExp(`^${UID}/[0-9a-f-]{36}\\.jpg$`));
  assert.equal(sb.uploads[0].contentType, "image/jpeg");
  assert.equal(sb.uploads[0].bytes, 7);

  // RPC body
  const body = sb.rpcBodies[0];
  assert.equal(body.p_source_url, SOURCE_URL);
  assert.equal(body.p_post_key, POST_KEY);
  assert.equal(body.p_thumbnail_source_url, YT_THUMB);
  assert.equal(body.p_platform, "youtube");
  assert.equal(body.p_caption, r.body.caption);
  assert.equal(body.p_thumbnail_path, sb.uploads[0].path);
  assert.deepEqual(body.p_places, r.body.places);

  assert.equal(r.body.thumbnailUrl, `${SUPABASE_URL}/storage/v1/object/public/thumbnails/${sb.uploads[0].path}`);
  assert.ok(r.logs.includes(`[analyze] user=${UID}`));
  assert.ok(r.logs.includes(`[analyze] saved post=${POST_ID} existing=false thumbnail=${sb.uploads[0].path}`), r.logs.join("\n"));
  assertNoSecrets(r);
});

test("이미 저장됨: 캡션 수집·Claude 미호출, DB 행 → 응답 Place, saved.existing=true", async () => {
  const sb = fakeSupabase();
  const first = await share(sb);
  assert.deepEqual(first.body.saved, { postId: POST_ID, existing: false });

  let collected = 0;
  let claude = 0;
  const r = await share(sb, {
    youtube: () => {
      collected++;
      return json({});
    },
    claude: () => {
      claude++;
      return json({});
    },
  });
  assert.equal(r.status, 200, r.raw);
  assert.equal(collected, 0);
  assert.equal(claude, 0);
  assert.deepEqual(paths(r.calls), ["abcdefghijklmnop.supabase.co/auth/v1/user", "abcdefghijklmnop.supabase.co/rest/v1/posts"]);
  assert.deepEqual(r.body.saved, { postId: POST_ID, existing: true });
  assert.equal(r.body.platform, "youtube");
  assert.equal(r.body.sourceUrl, SOURCE_URL);
  assert.equal(r.body.caption, first.body.caption);
  assert.equal(r.body.thumbnailUrl, first.body.thumbnailUrl);
  assert.deepEqual(r.body.places, first.body.places); // position 등 DB 전용 필드 없음
  assert.deepEqual(Object.keys(r.body.places[0]).sort(), ["address", "category", "kakao_map_url", "lat", "lng", "mood", "naver_map_url", "place_name", "recommended_menu"]);
  assert.deepEqual(r.body.result, first.body.result);
  assert.ok(r.logs.some((l) => l.startsWith(`[analyze] saved post=${POST_ID} existing=true thumbnail=${UID}/`)), r.logs.join("\n"));
  assertNoSecrets(r);
});

test("이미 저장됨 + thumbnail_path·원본 URL 둘 다 없음 → thumbnailUrl null", async () => {
  const sb = fakeSupabase();
  sb.posts.set(POST_KEY, {
    id: POST_ID,
    caption: "저장된 캡션",
    thumbnail_path: null,
    places: [
      { position: 1, place_name: "둘째", address: null, category: null, recommended_menu: [], mood: null, lat: null, lng: null, naver_map_url: "https://map.naver.com/p/search/b", kakao_map_url: "https://map.kakao.com/link/search/b" },
      { position: 0, place_name: "첫째", address: null, category: null, recommended_menu: ["a"], mood: null, lat: 37.1, lng: 127.2, naver_map_url: "https://map.naver.com/p/search/a", kakao_map_url: "https://map.kakao.com/link/map/a" },
    ],
  });
  const r = await share(sb);
  assert.equal(r.body.thumbnailUrl, null);
  assert.equal(r.body.caption, "저장된 캡션");
  assert.deepEqual(r.body.places.map((p: any) => p.place_name), ["첫째", "둘째"]);
  assert.equal(r.body.result.place_name, "첫째");
});

test("저장분 조회 실패 → 로그만 남기고 일반 분석 + 저장", async () => {
  const sb = fakeSupabase({ lookup: () => json({ message: `boom ${USER_TOKEN}` }, 500) });
  const r = await share(sb);
  assert.equal(r.status, 200, r.raw);
  assert.deepEqual(r.body.saved, { postId: POST_ID, existing: false });
  assert.ok(r.logs.some((l) => l.startsWith("[analyze] save_error=lookup message=posts 조회 HTTP 500")), r.logs.join("\n"));
  assertNoSecrets(r);
});

test("토큰 만료(401·403) / id 불일치 → AUTH_INVALID 401, 분석 안 함", async () => {
  const cases: Handler[] = [
    () => json({ code: 403, error_code: "bad_jwt", msg: "invalid JWT: token is expired" }, 403),
    () => json({ code: "bad_jwt", msg: `bad ${USER_TOKEN}` }, 401),
    () => json({ id: OTHER_UID }),
  ];
  for (const auth of cases) {
    const sb = fakeSupabase({ auth });
    const r = await share(sb);
    assert.equal(r.status, 401, r.raw);
    assert.deepEqual(r.body, {
      ok: false,
      platform: "youtube",
      error: { code: "AUTH_INVALID", message: "로그인 세션이 만료되었거나 올바르지 않습니다" },
    });
    assert.deepEqual(paths(r.calls), ["abcdefghijklmnop.supabase.co/auth/v1/user"]);
    assert.match(r.logs.at(-1)!, /^\[analyze\] error=AUTH_INVALID message=/);
    assertNoSecrets(r);
  }
});

test("auth 서버 5xx·네트워크 오류 → 비로그인으로 분석 (saved:null, 원본 썸네일)", async () => {
  for (const auth of [() => json({ msg: "upstream" }, 503), () => Promise.reject(new TypeError(`connect failed ${SUPABASE_URL}`))] as Handler[]) {
    const sb = fakeSupabase({ auth });
    const r = await share(sb);
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.saved, null);
    assert.equal(r.body.thumbnailUrl, YT_THUMB);
    assert.deepEqual(outboundHosts(r.calls), ["abcdefghijklmnop.supabase.co", "www.googleapis.com", "api.anthropic.com"]);
    assert.ok(r.logs.some((l) => l.startsWith("[analyze] save_error=auth message=auth ")), r.logs.join("\n"));
    assert.ok(r.logs.includes("[analyze] user=anon"));
    assertNoSecrets(r);
  }
});

test("SUPABASE_URL·ANON 키 없음 → 사용자 토큰이어도 저장만 끄고 분석", async () => {
  const sb = fakeSupabase();
  const r = await shareToAnalyze(SHORTS, { supabase: sb.handler, youtube: ytWithThumb(YT_THUMB) }, { supabaseUrl: undefined, supabaseAnonKey: SUPABASE_ANON }, AUTH);
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.body.saved, null);
  assert.deepEqual(outboundHosts(r.calls), ["www.googleapis.com", "api.anthropic.com"]);
  assert.ok(r.logs.some((l) => l.startsWith("[analyze] save_error=config")));
  assertNoSecrets(r);
});

test("썸네일 호스트 불허 → 다운로드 안 함, path null, 원본 URL, 저장은 됨", async () => {
  const sb = fakeSupabase();
  const evil = "https://evil.example.com/t.jpg";
  const r = await share(sb, { youtube: ytWithThumb(evil) });
  assert.equal(r.status, 200, r.raw);
  assert.deepEqual(r.body.saved, { postId: POST_ID, existing: false });
  assert.equal(r.body.thumbnailUrl, evil);
  assert.equal(sb.rpcBodies[0].p_thumbnail_path, null);
  assert.ok(!outboundHosts(r.calls).includes("evil.example.com"));
  assert.equal(sb.uploads.length, 0);
  assert.ok(r.logs.some((l) => l.startsWith("[analyze] save_error=thumbnail message=허용하지 않는 썸네일 호스트")));
  assert.ok(r.logs.includes(`[analyze] saved post=${POST_ID} existing=false thumbnail=null`));
});

test("썸네일 너무 큼(content-length·실제 크기), MIME 불일치, 리다이렉트, 타임아웃 → path null + 저장은 됨", async () => {
  const big = 2 * 1024 * 1024 + 1;
  const cases: Array<[string, Handler]> = [
    ["content-length", () => new Response("x", { headers: { "content-type": "image/jpeg", "content-length": String(big) } })],
    ["actual", () => new Response(new Uint8Array(big), { headers: { "content-type": "image/jpeg" } })],
    ["mime", () => new Response("<html></html>", { headers: { "content-type": "text/html" } })],
    ["redirect", () => new Response(null, { status: 302, headers: { location: "https://evil.example.com/" } })],
    ["timeout", () => Promise.reject(new DOMException("The operation timed out.", "TimeoutError"))],
  ];
  for (const [name, thumbnail] of cases) {
    const sb = fakeSupabase();
    const r = await share(sb, { thumbnail });
    assert.equal(r.status, 200, `${name}: ${r.raw}`);
    assert.deepEqual(r.body.saved, { postId: POST_ID, existing: false }, name);
    assert.equal(r.body.thumbnailUrl, YT_THUMB, name);
    assert.equal(sb.rpcBodies[0].p_thumbnail_path, null, name);
    assert.equal(sb.uploads.length, 0, name);
    assert.ok(r.logs.some((l) => l.startsWith("[analyze] save_error=thumbnail ")), `${name}: ${r.logs.join("\n")}`);
  }
});

test("썸네일 확장자는 MIME 에서 (png·webp)", async () => {
  for (const [mime, ext] of [["image/png", "png"], ["image/webp; q=1", "webp"]]) {
    const sb = fakeSupabase();
    await share(sb, { thumbnail: () => new Response(new Uint8Array([1]), { headers: { "content-type": mime } }) });
    assert.match(sb.uploads[0].path, new RegExp(`\\.${ext}$`));
    assert.equal(sb.uploads[0].contentType, mime.split(";")[0]);
  }
});

test("Storage 업로드 실패 → path null, 원본 URL, 저장은 됨", async () => {
  const sb = fakeSupabase({ upload: () => json({ statusCode: "403", error: "Unauthorized", message: "new row violates row-level security policy" }, 400) });
  const r = await share(sb);
  assert.deepEqual(r.body.saved, { postId: POST_ID, existing: false });
  assert.equal(r.body.thumbnailUrl, YT_THUMB);
  assert.equal(sb.rpcBodies[0].p_thumbnail_path, null);
  assert.ok(r.logs.some((l) => l.startsWith("[analyze] save_error=upload message=Storage 업로드 HTTP 400")));
});

test("RPC 실패 → saved:null + ok:true, 올린 썸네일은 지우고 원본 URL, detail 에 비밀값 없음", async () => {
  const sb = fakeSupabase({
    rpc: () => json({ code: "42501", message: `permission denied ${USER_TOKEN} ${SUPABASE_ANON} ${SUPABASE_URL}/rest/v1` }, 403),
  });
  const r = await share(sb);
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.saved, null);
  assert.equal(r.body.thumbnailUrl, YT_THUMB);
  assert.equal(r.body.places.length, 1);
  assert.deepEqual(sb.deletes, [sb.uploads[0].path]);
  const line = r.logs.find((l) => l.startsWith("[analyze] save_error=rpc "));
  assert.ok(line, r.logs.join("\n"));
  assert.match(line!, /^\[analyze\] save_error=rpc message=save_analysis HTTP 403 detail=".*permission denied/);
  assert.ok(!line!.includes(SUPABASE_URL), line);
  assert.ok(!r.logs.some((l) => l.startsWith("[analyze] saved post=")));
  assertNoSecrets(r);
});

test("RPC 응답 모양이 다름 → saved:null + ok:true", async () => {
  const sb = fakeSupabase({ rpc: () => json([]) });
  const r = await share(sb);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.saved, null);
  assert.ok(r.logs.some((l) => l.startsWith("[analyze] save_error=rpc message=save_analysis 응답 모양이 다름")));
});

test("조회와 저장 사이에 다른 요청이 먼저 저장(RPC existing:true) → 올린 썸네일 지움, saved.existing=true", async () => {
  const sb = fakeSupabase({ rpc: () => json([{ post_id: POST_ID, existing: true }]) });
  const r = await share(sb);
  assert.deepEqual(r.body.saved, { postId: POST_ID, existing: true });
  assert.equal(r.body.thumbnailUrl, YT_THUMB);
  assert.deepEqual(sb.deletes, [sb.uploads[0].path]);
  assert.ok(r.logs.includes(`[analyze] saved post=${POST_ID} existing=true thumbnail=null`));
});

test("썸네일 없는 게시물: 다운로드·업로드 없이 저장", async () => {
  const sb = fakeSupabase();
  const r = await share(sb, { youtube: ytWithThumb(null) });
  assert.deepEqual(r.body.saved, { postId: POST_ID, existing: false });
  assert.equal(r.body.thumbnailUrl, null);
  assert.equal(sb.uploads.length, 0);
  assert.ok(!r.logs.some((l) => l.includes("save_error")));
});

test("Instagram 로그인 저장: CDN 썸네일 복사", async () => {
  const sb = fakeSupabase();
  const r = await share(
    sb,
    {
      hikerapi: () =>
        json({ code: "C9xYz_1AbC", caption_text: "성수 숨은 파스타집 #성수맛집", thumbnail_url: "https://scontent.cdninstagram.com/v/t51/abc.jpg?oh=1" }),
    },
    AUTH,
    "https://www.instagram.com/reel/C9xYz_1AbC/?igsh=e2e",
  );
  assert.equal(r.status, 200, r.raw);
  assert.deepEqual(r.body.saved, { postId: POST_ID, existing: false });
  assert.equal(sb.rpcBodies[0].p_platform, "instagram");
  assert.equal(sb.rpcBodies[0].p_source_url, "https://www.instagram.com/reel/C9xYz_1AbC/");
  assert.ok(r.body.thumbnailUrl.startsWith(`${SUPABASE_URL}/storage/v1/object/public/thumbnails/${UID}/`));
});

test("캡션 수집 실패 시에는 저장 안 함 (CAPTION_FETCH_FAILED 그대로)", async () => {
  const sb = fakeSupabase();
  const r = await share(sb, { youtube: () => json({ items: [] }) });
  assert.equal(r.status, 502);
  assert.equal(r.body.error.code, "CAPTION_FETCH_FAILED");
  assert.equal(sb.rpcBodies.length, 0);
});

test("이미 저장됨 + Storage 복사본 없음 + 원본 URL 있음 → 원본 URL, X-Analyze-Cache: saved", async () => {
  const sb = fakeSupabase();
  sb.posts.set(POST_KEY, { id: POST_ID, caption: "c", thumbnail_path: null, thumbnail_source_url: YT_THUMB, places: [] });
  const r = await share(sb);
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.body.thumbnailUrl, YT_THUMB);
  assert.deepEqual(r.body.saved, { postId: POST_ID, existing: true });
});

test("같은 영상을 다른 URL 형태(youtu.be)로 공유해도 같은 게시물 (post_key)", async () => {
  const sb = fakeSupabase();
  const a = await share(sb);
  assert.deepEqual(a.body.saved, { postId: POST_ID, existing: false });
  const b = await share(sb, {}, AUTH, `https://youtu.be/${YT_ID}?si=x`);
  assert.deepEqual(b.body.saved, { postId: POST_ID, existing: true });
  assert.equal(sb.posts.size, 1);
  assert.equal(sb.rpcBodies.length, 1, "두 번째는 저장분 조회로 끝나 RPC 미호출");
});
