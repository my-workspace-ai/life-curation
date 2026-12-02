// QA E2E: 캐시·호출 제한 (analyze-guard). 실제 PostgrestStore + 가짜 PostgREST(fetch)로 handleAnalyze 전체 경로를 본다.
// 가짜 PostgREST의 analyze_consume_quota는 마이그레이션 SQL과 같은 의미(전부 아니면 전무, count < limit 일 때만 증가)로 흉내 낸다.
// SQL 자체(권한·RLS·원자성·재적용)는 로컬 Postgres 16에서 따로 확인했다 (QA 보고서 참고).
import { DEFAULT_RATE_LIMITS } from "../../supabase/functions/_shared/guard.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { handleAnalyze } from "../../supabase/functions/analyze/handler.ts";
import type { AnalyzeDeps } from "../../supabase/functions/analyze/handler.ts";
import { PostgrestStore } from "../../supabase/functions/_shared/store.ts";
import { hashBucket } from "../../supabase/functions/_shared/guard.ts";
import type { FetchLike } from "../../supabase/functions/_shared/types.ts";
import { ANTHROPIC_KEY, HIKERAPI_KEY, YOUTUBE_KEY, YT_ID, claudeText, json, upstreamFetch } from "./helpers.ts";
import type { Upstreams } from "./helpers.ts";

const SUPABASE_URL = "https://refrefrefref.supabase.co";
const SERVICE_KEY = "eyJhbGciOiJIUzI1NiJ9.SERVICE-ROLE-SECRET-0004.sig";

// ---------------------------------------------------------------- 가짜 PostgREST

interface Row {
  key: string;
  platform: string;
  version: string;
  payload: unknown;
  expires_at: string;
}

interface FakePostgrest {
  fetch: FetchLike;
  cache: Map<string, Row>;
  counters: Map<string, number>;
  calls: Array<{ url: string; init?: RequestInit }>;
  mode: "ok" | "missing" | "hang" | "500-echo-key";
}

function fakePostgrest(): FakePostgrest {
  const s: FakePostgrest = { cache: new Map(), counters: new Map(), calls: [], mode: "ok", fetch: null as unknown as FetchLike };
  s.fetch = async (url, init) => {
    s.calls.push({ url, init });
    const u = new URL(url);
    if (s.mode === "hang") {
      return await new Promise<Response>((_, reject) => {
        const sig = init?.signal;
        if (!sig) return; // 신호가 없으면 영원히 대기 (= 타임아웃 미적용 버그)
        sig.addEventListener("abort", () => reject(sig.reason ?? new DOMException("aborted", "AbortError")));
      });
    }
    if (s.mode === "missing") {
      // 마이그레이션 전: PostgREST 스키마 캐시에 테이블·함수 없음
      const isRpc = u.pathname.includes("/rpc/");
      return json({ code: isRpc ? "PGRST202" : "PGRST205", message: "Could not find the table/function in the schema cache" }, 404);
    }
    if (s.mode === "500-echo-key") {
      return json({ message: `bad jwt ${SERVICE_KEY} at ${url}` }, 500);
    }
    if (u.pathname === "/rest/v1/analyze_cache" && init?.method === "GET") {
      const key = u.searchParams.get("key")!.replace(/^eq\./, "");
      const version = u.searchParams.get("version")!.replace(/^eq\./, "");
      const gt = u.searchParams.get("expires_at")!.replace(/^gt\./, "");
      const r = s.cache.get(key);
      return json(r && r.version === version && r.expires_at > gt ? [{ payload: structuredClone(r.payload) }] : []);
    }
    if (u.pathname === "/rest/v1/analyze_cache" && init?.method === "POST") {
      const row = JSON.parse(String(init.body)) as Row;
      s.cache.set(row.key, row);
      return new Response(null, { status: 201 });
    }
    if (u.pathname === "/rest/v1/rpc/analyze_consume_quota") {
      const { p_keys, p_limits } = JSON.parse(String(init?.body)) as { p_keys: string[]; p_limits: number[] };
      for (let i = 0; i < p_keys.length; i++) {
        if (p_limits[i] < 1 || (s.counters.get(p_keys[i]) ?? 0) >= p_limits[i]) return json(i + 1);
      }
      for (const k of p_keys) s.counters.set(k, (s.counters.get(k) ?? 0) + 1);
      return json(0);
    }
    return json({ message: "unexpected" }, 400);
  };
  return s;
}

// ---------------------------------------------------------------- 도우미

function req(url: string, headers: Record<string, string> = { "cf-connecting-ip": "198.51.100.7" }): Request {
  return new Request("http://localhost/functions/v1/analyze", {
    method: "POST",
    headers: { "content-type": "application/json", apikey: "sb_publishable_x", authorization: "Bearer sb_publishable_x", ...headers },
    body: JSON.stringify({ url }),
  });
}

function env(opts: { upstreams?: Upstreams; limits?: AnalyzeDeps["limits"]; now?: string; timeoutMs?: number } = {}) {
  const pg = fakePostgrest();
  const up = upstreamFetch(opts.upstreams ?? {});
  const logs: string[] = [];
  const pending: Promise<unknown>[] = [];
  let now = new Date(opts.now ?? "2026-12-01T03:10:00Z");
  const store = new PostgrestStore({ supabaseUrl: SUPABASE_URL, serviceRoleKey: SERVICE_KEY, fetch: pg.fetch, timeoutMs: opts.timeoutMs });
  const deps: AnalyzeDeps = {
    fetch: up.fetch,
    anthropicApiKey: ANTHROPIC_KEY,
    youtubeApiKey: YOUTUBE_KEY,
    hikerapiKey: HIKERAPI_KEY,
    log: (l) => logs.push(l),
    store,
    limits: opts.limits ?? { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 100, ipPerDay: 100, globalPerDay: 100, userPerHour: 100, userPerDay: 100 },
    now: () => now,
    // 캐시 쓰기는 응답 뒤 백그라운드로 돈다. 테스트에선 모아 두었다가 call()이 끝나기 전에 기다린다.
    background: (p) => {
      pending.push(p);
    },
  };
  return {
    pg,
    up,
    logs,
    deps,
    setNow: (iso: string) => {
      now = new Date(iso);
    },
    call: async (url: string, headers?: Record<string, string>) => {
      const res = await handleAnalyze(req(url, headers), deps);
      const raw = await res.text();
      await Promise.allSettled(pending.splice(0));
      return { res, raw, body: JSON.parse(raw) };
    },
  };
}

const THREE_PLACES = JSON.stringify({
  places: [
    { place_name: "성수 파스타집", address: "서울 성동구 연무장길 12", category: "양식", recommended_menu: ["트러플 파스타"], mood: "데이트" },
    { place_name: "을지로 노가리", address: "서울 중구 을지로", category: "주점", recommended_menu: [], mood: null },
    { place_name: "망원 빵집 🍞", address: null, category: "카페", recommended_menu: ["소금빵", "앙버터"], mood: "아늑함" },
  ],
});

const youtubeWithThumb: Upstreams = {
  youtube: () =>
    json({
      items: [
        {
          snippet: {
            title: "서울 맛집 3곳 🍝",
            description: "성수 파스타집 / 을지로 노가리 / 망원 빵집\n" + "가".repeat(7000),
            tags: ["맛집"],
            thumbnails: { high: { url: "https://i.ytimg.com/vi/x/hqdefault.jpg" } },
          },
        },
      ],
    }),
  claude: () => claudeText(THREE_PLACES),
};

// ---------------------------------------------------------------- 캐시 적중 = 미스 응답

test("캐시 적중 본문이 미스 본문과 같다 (YouTube, 장소 3개·썸네일·7천자 캡션·이모지)", async () => {
  const e = env({ upstreams: youtubeWithThumb });
  const miss = await e.call(`https://youtube.com/shorts/${YT_ID}?si=AAA`);
  assert.equal(miss.res.status, 200);
  assert.equal(miss.res.headers.get("x-analyze-cache"), "miss");
  assert.equal(miss.body.places.length, 3);
  assert.ok(miss.body.thumbnailUrl);
  const upstreamCalls = e.up.calls.length;

  const hit = await e.call(`https://youtube.com/shorts/${YT_ID}?si=BBB`);
  assert.equal(hit.res.status, 200);
  assert.equal(hit.res.headers.get("x-analyze-cache"), "hit");
  assert.equal(e.up.calls.length, upstreamCalls, "캐시 적중은 외부 호출 없음");
  assert.deepEqual(hit.body, miss.body);
  assert.equal(hit.res.headers.get("content-type"), miss.res.headers.get("content-type"));
});

test("캐시 적중: 다른 URL 형식이면 sourceUrl만 이번 요청 기준, 나머지는 같다", async () => {
  const e = env({ upstreams: youtubeWithThumb });
  const miss = await e.call(`https://youtube.com/shorts/${YT_ID}`);
  const hit = await e.call(`https://youtu.be/${YT_ID}`);
  assert.equal(hit.res.headers.get("x-analyze-cache"), "hit");
  assert.equal(hit.body.sourceUrl, `https://www.youtube.com/watch?v=${YT_ID}`);
  assert.deepEqual({ ...hit.body, sourceUrl: null }, { ...miss.body, sourceUrl: null });
});

test("캐시 적중 = 미스 (Instagram 위치 태그 좌표 → 카카오 핀, /reel/ ↔ /p/ ↔ /user/reel/ 같은 키)", async () => {
  const e = env();
  const miss = await e.call("https://www.instagram.com/reel/C9xYz_1AbC/?igsh=abc");
  assert.equal(miss.res.status, 200);
  assert.equal(miss.body.places[0].lat, 37.54);
  const n = e.up.calls.length;
  const hit = await e.call("https://www.instagram.com/someone/reel/C9xYz_1AbC/");
  assert.equal(hit.res.headers.get("x-analyze-cache"), "hit");
  assert.equal(e.up.calls.length, n);
  assert.deepEqual(hit.body, miss.body);
  const hitP = await e.call("https://www.instagram.com/p/C9xYz_1AbC/");
  assert.equal(hitP.res.headers.get("x-analyze-cache"), "hit");
  assert.equal(hitP.body.sourceUrl, "https://www.instagram.com/p/C9xYz_1AbC/");
});

test("장소 0개 성공도 캐시되고 result(deprecated)는 모두 null·메뉴 []", async () => {
  const e = env({ upstreams: { claude: () => claudeText('{"places":[]}') } });
  const miss = await e.call(`https://youtube.com/shorts/${YT_ID}`);
  const hit = await e.call(`https://youtube.com/shorts/${YT_ID}`);
  assert.equal(hit.res.headers.get("x-analyze-cache"), "hit");
  assert.deepEqual(hit.body, miss.body);
  assert.deepEqual(hit.body.result, { place_name: null, address: null, category: null, recommended_menu: [], mood: null });
});

test("캐시 저장 행: 지도 링크 없음, 플랫폼·버전·만료 30일, service_role 키는 Supabase 호스트로만", async () => {
  const e = env();
  await e.call(`https://youtube.com/shorts/${YT_ID}`);
  const row = e.pg.cache.get(`youtube:${YT_ID}`)!;
  assert.ok(row);
  assert.equal(row.platform, "youtube");
  assert.equal(JSON.stringify(row.payload).includes("map_url"), false);
  assert.equal(new Date(row.expires_at).getTime() - new Date("2026-12-01T03:10:00Z").getTime(), 30 * 86400 * 1000);
  for (const c of e.up.calls) {
    assert.equal(JSON.stringify(c.init?.headers ?? {}).includes(SERVICE_KEY), false, `service_role 키가 ${c.url}로 감`);
  }
  for (const c of e.pg.calls) assert.equal(new URL(c.url).origin, SUPABASE_URL);
});

// ---------------------------------------------------------------- 호출 한도

test("캐시 적중은 한도를 쓰지 않는다: 한도 소진 뒤에도 캐시된 게시물은 200 hit", async () => {
  const e = env({ limits: { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 1, ipPerDay: 100, globalPerDay: 100, userPerHour: 1, userPerDay: 100 } });
  assert.equal((await e.call(`https://youtube.com/shorts/${YT_ID}`)).res.status, 200);
  const other = await e.call("https://youtube.com/shorts/ZZZZZZZZZZZ");
  assert.equal(other.res.status, 429);
  const again = await e.call(`https://youtu.be/${YT_ID}`);
  assert.equal(again.res.status, 200);
  assert.equal(again.res.headers.get("x-analyze-cache"), "hit");
  const sum = [...e.pg.counters.values()].reduce((a, b) => a + b, 0);
  assert.equal(sum, 4, "카운터 4개(global·anon_global·ip_day·ip_hour)를 1번만 올림");
});

test("429 계약: RATE_LIMITED·platform·Retry-After·CORS 노출, 외부 호출 없음", async () => {
  const e = env({ limits: { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 1, ipPerDay: 100, globalPerDay: 100, userPerHour: 1, userPerDay: 100 }, now: "2026-12-01T01:59:30Z" }); // KST 10:59:30
  await e.call(`https://youtube.com/shorts/${YT_ID}`);
  const n = e.up.calls.length;
  const r = await e.call("https://www.tiktok.com/@a/video/123");
  assert.equal(r.res.status, 429);
  assert.deepEqual(Object.keys(r.body).sort(), ["error", "ok", "platform"]);
  assert.equal(r.body.ok, false);
  assert.equal(r.body.platform, "tiktok");
  assert.equal(r.body.error.code, "RATE_LIMITED");
  assert.equal(r.res.headers.get("retry-after"), "30");
  assert.match(r.body.error.message, /1분 뒤/);
  assert.match(r.res.headers.get("access-control-expose-headers") ?? "", /retry-after/i);
  assert.equal(r.res.headers.get("access-control-allow-origin"), "*");
  assert.equal(e.up.calls.length, n);
});

test("KST 자정 경계: 23:59:59 KST에 일일 한도 → Retry-After 1, 00:00 KST(15:00Z)에 새 창", async () => {
  const e = env({ limits: { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 100, ipPerDay: 1, globalPerDay: 100, userPerHour: 100, userPerDay: 1 }, now: "2026-12-01T14:59:59Z" });
  assert.equal((await e.call(`https://youtube.com/shorts/${YT_ID}`)).res.status, 200);
  const r = await e.call("https://youtube.com/shorts/ZZZZZZZZZZZ");
  assert.equal(r.res.status, 429);
  assert.equal(r.res.headers.get("retry-after"), "1");
  assert.match(r.body.error.message, /내일/);
  e.setNow("2026-12-01T15:00:00Z");
  assert.equal((await e.call("https://youtube.com/shorts/ZZZZZZZZZZZ")).res.status, 200);
  // UTC 자정(KST 09:00)은 경계가 아니다
  const e2 = env({ limits: { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 100, ipPerDay: 1, globalPerDay: 100, userPerHour: 100, userPerDay: 1 }, now: "2026-12-01T23:59:59Z" });
  await e2.call(`https://youtube.com/shorts/${YT_ID}`);
  e2.setNow("2026-12-02T00:00:01Z");
  const r2 = await e2.call("https://youtube.com/shorts/ZZZZZZZZZZZ");
  assert.equal(r2.res.status, 429);
  assert.equal(r2.res.headers.get("retry-after"), String(15 * 3600 - 1));
});

test("전체 일일 한도: IP가 달라도 막히고 메시지는 서비스 전체 안내", async () => {
  const e = env({ limits: { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 100, ipPerDay: 100, globalPerDay: 2, userPerHour: 100, userPerDay: 100 } });
  assert.equal((await e.call("https://youtube.com/shorts/AAAAAAAAAAA", { "cf-connecting-ip": "1.1.1.1" })).res.status, 200);
  assert.equal((await e.call("https://youtube.com/shorts/BBBBBBBBBBB", { "cf-connecting-ip": "2.2.2.2" })).res.status, 200);
  const r = await e.call("https://youtube.com/shorts/CCCCCCCCCCC", { "cf-connecting-ip": "3.3.3.3" });
  assert.equal(r.res.status, 429);
  assert.match(r.body.error.message, /서비스 전체/);
});

test("cf-connecting-ip가 있으면 위조된 x-forwarded-for를 바꿔도 같은 주체로 센다", async () => {
  const e = env({ limits: { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 1, ipPerDay: 100, globalPerDay: 100, userPerHour: 1, userPerDay: 100 } });
  assert.equal((await e.call("https://youtube.com/shorts/AAAAAAAAAAA", { "cf-connecting-ip": "1.1.1.1", "x-forwarded-for": "9.9.9.1" })).res.status, 200);
  const r = await e.call("https://youtube.com/shorts/BBBBBBBBBBB", { "cf-connecting-ip": "1.1.1.1", "x-forwarded-for": "9.9.9.2" });
  assert.equal(r.res.status, 429);
});

test("한도 카운터 키에 IP 원문이 없다", async () => {
  const e = env();
  await e.call(`https://youtube.com/shorts/${YT_ID}`, { "cf-connecting-ip": "198.51.100.77" });
  for (const k of e.pg.counters.keys()) assert.equal(k.includes("198.51.100.77"), false, k);
  for (const c of e.pg.calls) assert.equal(String(c.init?.body ?? "").includes("198.51.100.77"), false);
});

test("IP 해시는 서버 비밀(ANALYZE_IP_SALT)이 있으면 비밀 없이 재계산할 수 없다", async () => {
  // salt가 없으면 SHA-256("analyze-rate-limit:" + IP)라 2^32 대입으로 역산된다 → 운영은 salt 필수.
  const ours = await hashBucket("198.51.100.77", "server-secret");
  const attacker = createHash("sha256").update("analyze-rate-limit:198.51.100.77").digest("hex").slice(0, 32);
  assert.notEqual(ours, attacker);
});

// ---------------------------------------------------------------- 실패 경로 (fail-open)

test("마이그레이션 전(테이블·함수 없음, PostgREST 404): 200 분석 성공 + cache/quota=error 로그", async () => {
  const e = env();
  e.pg.mode = "missing";
  const r = await e.call(`https://youtube.com/shorts/${YT_ID}`);
  assert.equal(r.res.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.res.headers.get("x-analyze-cache"), "miss");
  assert.ok(e.logs.some((l) => l.includes("cache=error op=read")));
  assert.ok(e.logs.some((l) => l.includes("quota=error")));
  assert.ok(e.logs.some((l) => l.includes("cache=error op=write")));
});

test("저장소가 응답하지 않으면(행) 타임아웃 후 fail-open으로 200", async () => {
  const e = env({ timeoutMs: 30 });
  e.pg.mode = "hang";
  const started = Date.now();
  // AbortSignal.timeout 타이머는 unref라 Node 테스트에선 이벤트 루프를 붙잡아 둔다 (Deno.serve에선 서버가 붙잡음)
  const keepAlive = setInterval(() => {}, 10);
  const r = await e.call(`https://youtube.com/shorts/${YT_ID}`).finally(() => clearInterval(keepAlive));
  assert.equal(r.res.status, 200);
  assert.ok(Date.now() - started < 2000, "store 타임아웃 3번 이내");
  assert.equal(e.logs.filter((l) => /(cache|quota)=error/.test(l)).length, 3);
});

test("저장소 500 본문에 service_role 키·URL이 있어도 로그·응답·헤더에 남지 않는다", async () => {
  const e = env();
  e.pg.mode = "500-echo-key";
  const r = await e.call(`https://youtube.com/shorts/${YT_ID}`);
  assert.equal(r.res.status, 200);
  const all = [r.raw, ...e.logs, JSON.stringify([...r.res.headers])].join("\n");
  assert.equal(all.includes(SERVICE_KEY), false);
  assert.equal(all.includes("SERVICE-ROLE-SECRET"), false);
  assert.equal(all.includes("refrefrefref.supabase.co"), false);
});

test("캐시 행이 깨졌으면 미스로 보고 다시 분석 + 덮어쓰기", async () => {
  const e = env();
  e.pg.cache.set(`youtube:${YT_ID}`, {
    key: `youtube:${YT_ID}`,
    platform: "youtube",
    version: (await import("../../supabase/functions/_shared/guard.ts")).CACHE_VERSION,
    payload: { caption: 1, places: "x" },
    expires_at: "2099-01-01T00:00:00.000Z",
  });
  const r = await e.call(`https://youtube.com/shorts/${YT_ID}`);
  assert.equal(r.res.status, 200);
  assert.equal(r.res.headers.get("x-analyze-cache"), "miss");
  assert.ok(e.logs.some((l) => l.includes("cache=invalid")));
  assert.equal(typeof (e.pg.cache.get(`youtube:${YT_ID}`)!.payload as { caption: unknown }).caption, "string");
});

test("실패(CAPTION_FETCH_FAILED)는 캐시하지 않고 한도는 쓴다", async () => {
  const e = env({ upstreams: { youtube: () => json({ items: [] }) } });
  const r = await e.call(`https://youtube.com/shorts/${YT_ID}`);
  assert.equal(r.res.status, 502);
  assert.equal(e.pg.cache.size, 0);
  assert.equal(e.pg.counters.size, 4);
});

test("BAD_REQUEST·UNSUPPORTED_URL·OPTIONS는 저장소를 부르지 않는다", async () => {
  const e = env();
  await handleAnalyze(new Request("http://localhost/x", { method: "POST", body: "{" }), e.deps);
  await e.call("https://naver.me/abc");
  await handleAnalyze(new Request("http://localhost/x", { method: "OPTIONS" }), e.deps);
  assert.equal(e.pg.calls.length, 0);
});

test.todo("Instagram /share/ 로 분석한 게시물은 리다이렉트로 얻은 /reel/CODE 키로도 캐시돼야 한다 (같은 게시물 중복 분석 방지)", async () => {
  const e = env();
  await e.call("https://www.instagram.com/share/reel/BAbCdEf123/");
  const n = e.up.calls.length;
  const r = await e.call("https://www.instagram.com/reel/C9xYz_1AbC/");
  assert.equal(r.res.headers.get("x-analyze-cache"), "hit");
  assert.equal(e.up.calls.length, n);
});
