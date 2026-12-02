// QA E2E (독립 검증): 4단계 자동 저장 × 캐시·호출 제한 병합부 (handler.ts 순서)
//   resolveUser(AUTH_INVALID) → findExisting → readCache → consumeQuota(429) → analyzeFresh → writeCache(백그라운드) → autoSave → 응답
// 실행: node --experimental-strip-types --no-warnings --test tests/e2e/*.test.ts
import { DEFAULT_RATE_LIMITS } from "../../supabase/functions/_shared/guard.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleAnalyze } from "../../supabase/functions/analyze/handler.ts";
import type { AnalyzeDeps } from "../../supabase/functions/analyze/handler.ts";
import { fakeStore } from "../../supabase/functions/_shared/__tests__/fake-store.ts";
import type { FakeStore } from "../../supabase/functions/_shared/__tests__/fake-store.ts";
import { AUTH_TIMEOUT_MS, verifyUser } from "../../supabase/functions/_shared/auth.ts";
import { LOOKUP_TIMEOUT_MS, RPC_TIMEOUT_MS } from "../../supabase/functions/_shared/posts.ts";
import { THUMBNAIL_TIMEOUT_MS, UPLOAD_TIMEOUT_MS, isAllowedThumbnailUrl } from "../../supabase/functions/_shared/thumbnail.ts";
import { STORE_TIMEOUT_MS } from "../../supabase/functions/_shared/store.ts";
import { ANALYZE_DEADLINE_MS, createDeadline } from "../../supabase/functions/_shared/deadline.ts";
import { INSTAGRAM_TIMEOUT_MS } from "../../supabase/functions/_shared/collectors/instagram.ts";
import { CLAUDE_TIMEOUT_MS } from "../../supabase/functions/_shared/claude.ts";
import { analyzeWithAuth } from "../../app/src/lib/analyzeWithAuth.ts";
import { ANTHROPIC_KEY, HIKERAPI_KEY, SUPABASE_ANON, SUPABASE_URL, YOUTUBE_KEY, YT_ID, json, upstreamFetch } from "./helpers.ts";
import type { Handler, Upstreams } from "./helpers.ts";

process.env.EXPO_PUBLIC_SUPABASE_URL ??= "https://abcdefghijklmnop.supabase.co";
process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ??= "sb_publishable_TESTKEY_123";
const { TIMEOUT_MS: APP_TIMEOUT_MS } = await import("../../app/src/lib/analyzeClient.ts");

const UID = "6f1c2b3a-1234-4abc-8def-0123456789ab";
const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const tokenFor = (sub: string, sig = "QA-USER-sig-0006") =>
  `${b64url('{"alg":"HS256","typ":"JWT"}')}.${b64url(JSON.stringify({ sub, role: "authenticated", exp: 9999999999 }))}.${sig}`;
const USER_TOKEN = tokenFor(UID);
const YT_THUMB = `https://i.ytimg.com/vi/${YT_ID}/maxresdefault.jpg`;

const ytUpstream: Upstreams = {
  youtube: () =>
    json({ items: [{ snippet: { title: "성수 파스타 맛집", description: "성수동 트러플 파스타", tags: [], thumbnails: { maxres: { url: YT_THUMB } } } }] }),
};

interface Env {
  store: FakeStore;
  posts: Map<string, any>;
  rpcCalls: any[];
  supaPaths: string[];
  logs: string[];
  pending: Promise<unknown>[];
  run(url: string, authorization?: string, headers?: Record<string, string>): Promise<{ status: number; body: any; headers: Headers; hosts: string[] }>;
}

function env(opts: { auth?: Handler; thumbnail?: Handler; limits?: AnalyzeDeps["limits"]; upstreams?: Upstreams; now?: () => Date } = {}): Env {
  const store = fakeStore();
  const posts = new Map<string, any>();
  const rpcCalls: any[] = [];
  const supaPaths: string[] = [];
  const logs: string[] = [];
  const pending: Promise<unknown>[] = [];
  let seq = 0;
  const supabase: Handler = async (url, init) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    supaPaths.push(`${method} ${u.pathname}`);
    if (u.pathname === "/auth/v1/user") return opts.auth ? await opts.auth(url, init) : json({ id: UID });
    if (u.pathname === "/rest/v1/posts" && method === "GET") {
      const row = posts.get((u.searchParams.get("post_key") ?? "").replace(/^eq\./, ""));
      return json(row ? [row] : []);
    }
    if (u.pathname.startsWith("/storage/v1/object/thumbnails/")) return json({ Key: "k" });
    if (u.pathname === "/rest/v1/rpc/save_analysis") {
      const b = JSON.parse(String(init?.body));
      rpcCalls.push(b);
      const prev = posts.get(b.p_post_key);
      if (prev) return json([{ post_id: prev.id, existing: true }]);
      const id = `aaaaaaaa-bbbb-4ccc-8ddd-${String(++seq).padStart(12, "0")}`;
      posts.set(b.p_post_key, { id, caption: b.p_caption, thumbnail_path: b.p_thumbnail_path, thumbnail_source_url: b.p_thumbnail_source_url, places: b.p_places.map((p: any, i: number) => ({ ...p, position: i })) });
      return json([{ post_id: id, existing: false }]);
    }
    throw new Error(`unexpected supabase call ${method} ${url}`);
  };
  return {
    store,
    posts,
    rpcCalls,
    supaPaths,
    logs,
    pending,
    async run(url, authorization = "Bearer sb_publishable_test", headers = { "cf-connecting-ip": "198.51.100.7" }) {
      const up = upstreamFetch({ ...(opts.upstreams ?? ytUpstream), supabase, ...(opts.thumbnail ? { thumbnail: opts.thumbnail } : {}) });
      const req = new Request("http://localhost/functions/v1/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: "sb_publishable_test", Authorization: authorization, ...headers },
        body: JSON.stringify({ url }),
      });
      const res = await handleAnalyze(req, {
        fetch: up.fetch,
        anthropicApiKey: ANTHROPIC_KEY,
        youtubeApiKey: YOUTUBE_KEY,
        hikerapiKey: HIKERAPI_KEY,
        supabaseUrl: SUPABASE_URL,
        supabaseAnonKey: SUPABASE_ANON,
        store,
        limits: opts.limits ?? { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 10, ipPerDay: 30, globalPerDay: 150, userPerHour: 10, userPerDay: 30 },
        now: opts.now ?? (() => new Date("2026-12-01T03:00:00Z")),
        log: (l) => logs.push(l),
        background: (p) => void pending.push(p),
      });
      await Promise.all(pending);
      const body = JSON.parse(await res.text());
      return { status: res.status, body, headers: res.headers, hosts: up.calls.map((c) => new URL(c.url).hostname) };
    },
  };
}

const quotaCalls = (s: FakeStore) => s.calls.filter((c) => c.startsWith("quota")).length;
const SHORTS = `https://youtube.com/shorts/${YT_ID}?si=qa`;

test("병합: 비로그인이 채운 캐시를 로그인 사용자가 적중 → 외부 호출 없이 저장(RPC), 한도 미사용, X-Analyze-Cache: hit", async () => {
  const e = env();
  const anon = await e.run(SHORTS);
  assert.equal(anon.status, 200);
  assert.equal(anon.body.saved, null);
  assert.equal(quotaCalls(e.store), 1);

  const r = await e.run(SHORTS, `Bearer ${USER_TOKEN}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("x-analyze-cache"), "hit");
  assert.deepEqual(r.body.saved, { postId: "aaaaaaaa-bbbb-4ccc-8ddd-000000000001", existing: false });
  assert.ok(!r.hosts.includes("api.anthropic.com") && !r.hosts.includes("www.googleapis.com"), "캐시 적중인데 외부 호출");
  assert.equal(quotaCalls(e.store), 1, "캐시 적중이 한도를 썼다");
  assert.equal(e.rpcCalls.length, 1);
  assert.match(r.body.thumbnailUrl, /\/storage\/v1\/object\/public\/thumbnails\//);
});

test("병합: 저장분이 있으면 한도가 모두 소진돼도 200, 캐시·한도 저장소를 아예 부르지 않음, X-Analyze-Cache: saved", async () => {
  const e = env({ limits: { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 1, ipPerDay: 1, globalPerDay: 1, userPerHour: 1, userPerDay: 1 } });
  const first = await e.run(SHORTS, `Bearer ${USER_TOKEN}`);
  assert.equal(first.body.saved.existing, false);
  // 다른 게시물로 한도 소진 확인
  const blocked = await e.run("https://youtube.com/shorts/ZZZZZZZZZZZ", "Bearer sb_publishable_test");
  assert.equal(blocked.status, 429);
  const before = e.store.calls.length;

  const again = await e.run(`https://www.youtube.com/shorts/${YT_ID}`, `Bearer ${USER_TOKEN}`);
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.saved, { postId: first.body.saved.postId, existing: true });
  assert.equal(e.store.calls.length, before, `저장분 응답이 저장소를 불렀다: ${e.store.calls.slice(before)}`);
  assert.ok(!again.hosts.includes("api.anthropic.com"));
  // 저장분 응답은 X-Analyze-Cache: saved (계약 값 목록 hit|miss|off|saved)
  assert.equal(again.headers.get("x-analyze-cache"), "saved");
  // 구버전 호환 필드
  assert.equal(again.body.result.place_name, first.body.places[0].place_name);
});

test("병합: 비로그인 응답은 구버전 계약 키 + thumbnailUrl·saved(null)·places — 캐시 미스·적중 모두 같은 키", async () => {
  const e = env();
  const miss = await e.run(SHORTS);
  const hit = await e.run(`https://youtu.be/${YT_ID}`);
  for (const r of [miss, hit]) {
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.body).sort(), ["caption", "ok", "places", "platform", "result", "saved", "sourceUrl", "thumbnailUrl"]);
    assert.equal(r.body.saved, null);
    assert.deepEqual(Object.keys(r.body.result).sort(), ["address", "category", "mood", "place_name", "recommended_menu"]);
  }
  assert.equal(e.supaPaths.length, 0, "비로그인인데 Supabase 호출");
});

test("병합: AUTH_INVALID 가 한도보다 먼저 — 한도 소진 상태에서도 401, 한도 카운터 그대로 → 앱은 로그아웃 후 비로그인 재시도에서 429", async () => {
  const e = env({
    auth: () => json({ code: 403, error_code: "bad_jwt", msg: "invalid JWT: token is expired" }, 403),
    limits: { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 1, ipPerDay: 1, globalPerDay: 1, userPerHour: 1, userPerDay: 1 },
  });
  await e.run("https://youtube.com/shorts/ZZZZZZZZZZZ"); // 한도 1 사용
  const counters = JSON.stringify([...e.store.counters]);

  const r = await e.run(SHORTS, `Bearer ${USER_TOKEN}`);
  assert.equal(r.status, 401);
  assert.equal(r.body.error.code, "AUTH_INVALID");
  assert.equal(r.body.platform, "youtube");
  assert.equal(JSON.stringify([...e.store.counters]), counters, "AUTH_INVALID 가 한도를 썼다");

  // 앱 흐름: 갱신 실패 → 로그아웃 → 비로그인 재시도 → 429 그대로 (AUTH_INVALID 로 덮이지 않음)
  let signedOut = false;
  const out = await analyzeWithAuth(SHORTS, {
    analyze: async (url, o) => {
      const res = await e.run(url, o?.accessToken ? `Bearer ${o.accessToken}` : "Bearer sb_publishable_test");
      return res.body;
    },
    getAccessToken: async () => USER_TOKEN,
    refreshAccessToken: async () => null,
    signOut: async () => {
      signedOut = true;
    },
  });
  assert.equal(signedOut, true);
  assert.equal(out.signedOut, true);
  assert.equal(out.authed, false);
  assert.equal(out.outcome.ok, false);
  if (!out.outcome.ok) assert.equal(out.outcome.error.code, "RATE_LIMITED");
});

test("병합: 로그인 + 캐시 적중인데 캐시된 CDN 썸네일이 만료(403) → 저장은 되고 thumbnail_path null, 응답은 만료된 원본 URL (현재 동작)", async () => {
  const e = env({ thumbnail: () => new Response("expired", { status: 403 }) });
  await e.run(SHORTS); // 비로그인으로 캐시 채움
  const r = await e.run(SHORTS, `Bearer ${USER_TOKEN}`);
  assert.equal(r.headers.get("x-analyze-cache"), "hit");
  assert.equal(r.body.saved.existing, false);
  assert.equal(e.rpcCalls[0].p_thumbnail_path, null);
  assert.equal(r.body.thumbnailUrl, YT_THUMB);
  assert.ok(e.logs.some((l) => l.includes("save_error=thumbnail")));
});

test("로그 유출 없음: AUTH_INVALID 본문이 토큰·anon 키를 되돌려도 응답·로그에 없음", async () => {
  const e = env({ auth: (_u, init) => json({ error_code: "bad_jwt", msg: `bad ${new Headers(init?.headers).get("authorization")} key=${SUPABASE_ANON}` }, 401) });
  const r = await e.run(SHORTS, `Bearer ${USER_TOKEN}`);
  assert.equal(r.status, 401);
  const all = [JSON.stringify(r.body), ...e.logs].join("\n");
  for (const s of [USER_TOKEN, "QA-USER-sig-0006", SUPABASE_ANON, ANTHROPIC_KEY, YOUTUBE_KEY, HIKERAPI_KEY]) assert.ok(!all.includes(s), s);
});

test("썸네일 SSRF: 허용 호스트 흉내·포트·계정·http·IP 는 거부", () => {
  for (const u of [
    "https://i.ytimg.com.evil.example/a.jpg",
    "https://evilcdninstagram.com/a.jpg",
    "https://i.ytimg.com@evil.example/a.jpg",
    "https://user:pw@i.ytimg.com/a.jpg",
    "https://i.ytimg.com:8443/a.jpg",
    "http://i.ytimg.com/a.jpg",
    "https://127.0.0.1/a.jpg",
    "https://[::1]/a.jpg",
    "https://abcdefghijklmnop.supabase.co/storage/v1/object/public/x.jpg",
    "file:///etc/passwd",
  ]) {
    assert.equal(isAllowedThumbnailUrl(u), false, u);
  }
  assert.equal(isAllowedThumbnailUrl("https://I.YTIMG.COM/vi/x/0.jpg"), true);
  assert.equal(isAllowedThumbnailUrl("https://scontent-icn2-1.cdninstagram.com/v/a.jpg?oe=1"), true);
});

// ---------------------------------------------------------------- 찾은 문제 → 고침 (회귀 테스트)

test("[중요] 같은 YouTube 영상을 /shorts/ID 와 youtu.be/ID 로 공유하면 같은 게시물로 저장된다 (저장 키 = 캐시 키 post_key)", async () => {
  const e = env();
  const a = await e.run(SHORTS, `Bearer ${USER_TOKEN}`);
  const b = await e.run(`https://youtu.be/${YT_ID}?si=qa`, `Bearer ${USER_TOKEN}`);
  assert.equal(a.body.saved.existing, false);
  assert.equal(b.body.saved?.existing, true, "두 번째 공유가 새 게시물로 저장됨");
  assert.equal(e.posts.size, 1);
});

test("[중요] /auth/v1/user 가 게이트웨이 401 'Invalid API key'(서버 SUPABASE_ANON_KEY 문제)면 AUTH_INVALID 가 아니라 unavailable (전원 로그아웃 방지)", async () => {
  const v = await verifyUser(
    { token: USER_TOKEN, sub: UID },
    {
      supabaseUrl: SUPABASE_URL,
      anonKey: SUPABASE_ANON,
      fetch: async () => json({ message: "Invalid API key", hint: "Double check your Supabase `anon` or `service_role` API key." }, 401),
    },
  );
  assert.equal(v.status, "unavailable");
});

test("[중요] 로그인 경로 서버 최악 지연이 앱 타임아웃 45초 안: 전체 마감 40초 + 마감 뒤 시작 가능한 호출 없음", () => {
  // 모든 외부 호출 타임아웃은 min(기본값, 남은 시간)이라 합이 마감을 넘지 못한다. 캐시·한도 저장소 호출(고정 1.5초)만 예외라 더한다.
  assert.ok(ANALYZE_DEADLINE_MS + 2 * STORE_TIMEOUT_MS < APP_TIMEOUT_MS, `${ANALYZE_DEADLINE_MS} + store ≥ ${APP_TIMEOUT_MS}`);
  const t = { ms: 0 };
  const d = createDeadline(() => t.ms);
  for (const step of [AUTH_TIMEOUT_MS, LOOKUP_TIMEOUT_MS, INSTAGRAM_TIMEOUT_MS, CLAUDE_TIMEOUT_MS, THUMBNAIL_TIMEOUT_MS, UPLOAD_TIMEOUT_MS, RPC_TIMEOUT_MS, UPLOAD_TIMEOUT_MS]) {
    const b = d.budget(step);
    if (b !== null) t.ms += b; // 각 단계가 타임아웃까지 꽉 쓴 최악
  }
  assert.ok(t.ms <= ANALYZE_DEADLINE_MS, `${t.ms}ms`);
});

test("[중요] 마감이 가까우면 썸네일 복사를 건너뛰고 저장(RPC)은 한다, 마감을 넘기면 저장도 건너뛰고 응답", async () => {
  // 가짜 시계: Claude 응답 시점에 36초가 지난 것으로 → 남은 4초 < 썸네일 5초 + RPC 몫 3초
  const clock = { ms: Date.UTC(2026, 11, 1) };
  const slowClaude: Upstreams = {
    ...ytUpstream,
    claude: () => {
      clock.ms += 36_000;
      return json({ content: [{ type: "text", text: JSON.stringify({ places: [{ place_name: "성수 파스타집" }] }) }] });
    },
  };
  const e = env({ upstreams: slowClaude, now: () => new Date(clock.ms) });
  const r = await e.run(SHORTS, `Bearer ${USER_TOKEN}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.saved.existing, false, "RPC는 했어야 함");
  assert.ok(!r.hosts.includes("i.ytimg.com"), "썸네일 다운로드를 시작하면 안 됨");
  assert.equal(e.rpcCalls[0].p_thumbnail_path, null);
  assert.equal(e.rpcCalls[0].p_thumbnail_source_url, YT_THUMB);
  assert.ok(e.logs.some((l) => l.startsWith("[analyze] save_error=thumbnail message=시간 부족")), e.logs.join("\n"));

  // 39.8초 지남 → 남은 0.2초 < 최소 단계 시간 → 저장도 건너뜀 (응답은 ok)
  const clock2 = { ms: Date.UTC(2026, 11, 1) };
  const e2 = env({
    upstreams: {
      ...ytUpstream,
      claude: () => {
        clock2.ms += 39_800;
        return json({ content: [{ type: "text", text: JSON.stringify({ places: [{ place_name: "성수 파스타집" }] }) }] });
      },
    },
    now: () => new Date(clock2.ms),
  });
  const r2 = await e2.run(SHORTS, `Bearer ${USER_TOKEN}`);
  assert.equal(r2.status, 200);
  assert.equal(r2.body.saved, null);
  assert.equal(e2.rpcCalls.length, 0);
  assert.ok(e2.logs.some((l) => l.startsWith("[analyze] save_error=rpc message=시간 부족")), e2.logs.join("\n"));
});

// ---------------------------------------------------------------- 재검증 (a558bd3)

test("재검증: Instagram /reel/CODE 와 /p/CODE 도 같은 post_key → 두 번째는 저장분(saved) 응답, 외부 호출 없음", async () => {
  const e = env({ upstreams: {} });
  const a = await e.run("https://www.instagram.com/reel/C9xYz_1AbC/?igsh=qa", `Bearer ${USER_TOKEN}`);
  assert.equal(a.status, 200);
  assert.equal(a.body.saved.existing, false);
  const b = await e.run("https://www.instagram.com/p/C9xYz_1AbC/", `Bearer ${USER_TOKEN}`);
  assert.equal(b.headers.get("x-analyze-cache"), "saved");
  assert.equal(b.body.saved.existing, true);
  assert.ok(!b.hosts.includes("api.hikerapi.com") && !b.hosts.includes("api.anthropic.com"));
  assert.equal(e.posts.size, 1);
  assert.equal(e.rpcCalls[0].p_post_key, "instagram:C9xYz_1AbC");
});

test("재검증: AUTH_INVALID 판별 — GoTrue 토큰 오류 코드만 invalid, 코드 없는 401·403 은 unavailable", async () => {
  const cases: Array<[number, unknown, string]> = [
    [403, { code: 403, error_code: "bad_jwt", msg: "invalid JWT: token is expired" }, "invalid"],
    [403, { code: 403, error_code: "session_not_found", msg: "Session from session_id claim in JWT does not exist" }, "invalid"],
    [401, { code: "session_expired", message: "x" }, "invalid"],
    [403, { code: 403, error_code: "user_not_found" }, "invalid"],
    [401, { message: "Invalid API key" }, "unavailable"],
    [403, { message: "Forbidden" }, "unavailable"],
    // 구형 GoTrue 형식(error_code 없음)은 unavailable — 호스티드 GoTrue는 error_code 를 준다 (실서버 확인 항목)
    [401, { code: 401, msg: "Invalid JWT" }, "unavailable"],
    [401, "not json", "unavailable"],
  ];
  for (const [status, body, want] of cases) {
    const v = await verifyUser(
      { token: USER_TOKEN, sub: UID },
      { supabaseUrl: SUPABASE_URL, anonKey: SUPABASE_ANON, fetch: async () => (typeof body === "string" ? new Response(body, { status }) : json(body, status)) },
    );
    assert.equal(v.status, want, JSON.stringify(body));
  }
  // id 불일치는 여전히 invalid
  const mismatch = await verifyUser({ token: USER_TOKEN, sub: UID }, { supabaseUrl: SUPABASE_URL, anonKey: SUPABASE_ANON, fetch: async () => json({ id: "00000000-0000-4000-8000-000000000000" }) });
  assert.equal(mismatch.status, "invalid");
});

test("[경미] 장소 이름이 길어도(한글 250자) RPC 본문의 지도 URL은 잘린 이름으로 다시 만들어 DB 상한 2048자 안 (save_analysis 실패 방지)", async () => {
  const { withMapLinks } = await import("../../supabase/functions/_shared/maps.ts");
  const { saveAnalysisBody, SAVE_LIMITS } = await import("../../supabase/functions/_shared/posts.ts");
  const places = withMapLinks([{ place_name: "가".repeat(250), address: "서울 성동구 성수동", category: null, recommended_menu: [], mood: null, lat: 37.5, lng: 127.0 }]);
  const body = saveAnalysisBody({ postKey: "youtube:x", sourceUrl: "https://x", platform: "youtube", caption: "c", thumbnailPath: null, thumbnailSourceUrl: null, places }) as any;
  for (const p of body.p_places) {
    assert.ok(p.naver_map_url.length <= SAVE_LIMITS.url, `naver ${p.naver_map_url.length}`);
    assert.ok(p.kakao_map_url.length <= SAVE_LIMITS.url, `kakao ${p.kakao_map_url.length}`);
    // 잘린 이름(200자)으로 만든 링크 — withMapLinks 규칙 그대로
    assert.equal(p.place_name, "가".repeat(SAVE_LIMITS.placeName));
    assert.ok(p.kakao_map_url.includes(encodeURIComponent("가".repeat(SAVE_LIMITS.placeName)) + ","), "카카오 핀 이름이 잘린 이름");
    assert.match(p.naver_map_url, /^https:\/\/map\.naver\.com\/p\/search\//);
  }
  // 주소 덩어리가 아주 길어 상한을 넘으면 주소 없이 이름만으로
  const longAddr = withMapLinks([{ place_name: "가".repeat(200), address: "나".repeat(150) + " " + "다".repeat(150), category: null, recommended_menu: [], mood: null, lat: null, lng: null }]);
  const b2 = saveAnalysisBody({ postKey: "youtube:y", sourceUrl: "https://x", platform: "youtube", caption: "c", thumbnailPath: null, thumbnailSourceUrl: null, places: longAddr }) as any;
  assert.ok(b2.p_places[0].naver_map_url.length <= SAVE_LIMITS.url, `naver ${b2.p_places[0].naver_map_url.length}`);
  assert.ok(!b2.p_places[0].naver_map_url.includes(encodeURIComponent("나")), "주소 없이 이름만");
});

test("캡션 수집은 Claude 몫 8초(CLAUDE_RESERVE_MS)를 남긴다: 남은 시간이 그보다 적으면 수집하지 않고 CAPTION_FETCH_FAILED", async () => {
  const { CLAUDE_RESERVE_MS } = await import("../../supabase/functions/analyze/handler.ts");
  assert.equal(CLAUDE_RESERVE_MS, 8_000);
  // 토큰 확인이 32초 걸린 것으로 → 남은 8초 - 예약 8초 = 0 → 수집 건너뜀
  const clock = { ms: Date.UTC(2026, 11, 1) };
  const e = env({
    auth: () => {
      clock.ms += ANALYZE_DEADLINE_MS - CLAUDE_RESERVE_MS;
      return json({ id: UID });
    },
    now: () => new Date(clock.ms),
  });
  const r = await e.run(SHORTS, `Bearer ${USER_TOKEN}`);
  assert.equal(r.status, 502);
  assert.equal(r.body.error.code, "CAPTION_FETCH_FAILED");
  assert.ok(!r.hosts.includes("www.googleapis.com"), "수집기를 부르면 안 됨");
  assert.ok(!r.hosts.includes("api.anthropic.com"));

  // 예약을 빼고도 최소 단계 시간 이상 남으면 정상 분석
  const clock2 = { ms: Date.UTC(2026, 11, 1) };
  const ok = env({
    auth: () => {
      clock2.ms += ANALYZE_DEADLINE_MS - CLAUDE_RESERVE_MS - 2_000;
      return json({ id: UID });
    },
    now: () => new Date(clock2.ms),
  });
  const r2 = await ok.run(SHORTS, `Bearer ${USER_TOKEN}`);
  assert.equal(r2.status, 200);
  assert.ok(r2.hosts.includes("www.googleapis.com"));
});
