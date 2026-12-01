// QA E2E: 앱 analyzeClient.analyze() → (전역 fetch 가로채기) → 백엔드 handleAnalyze → 앱 AnalyzeOutcome
// 앱이 실제로 보내는 URL·헤더·body 와 백엔드 응답 처리를 계약(docs/api-contract.md) 기준으로 확인한다.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { handleAnalyze } from "../../supabase/functions/analyze/handler.ts";
import { ANTHROPIC_KEY, YOUTUBE_KEY, YT_ID, claudeText, json, upstreamFetch } from "./helpers.ts";
import type { Upstreams } from "./helpers.ts";

const SUPABASE_URL = "https://abcdefghijklmnop.supabase.co/"; // 끝 슬래시가 있어도 경로가 올바라야 함
const ANON = "sb_publishable_TESTKEY_123";

process.env.EXPO_PUBLIC_SUPABASE_URL = SUPABASE_URL;
process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = ANON;
const client = await import("../../app/src/lib/analyzeClient.ts");

interface Captured {
  url: string;
  method?: string;
  headers: Record<string, string>;
  body: unknown;
}

/** 전역 fetch 를 백엔드 handleAnalyze 로 연결 */
function wireToBackend(over: Upstreams = {}): Captured[] {
  const captured: Captured[] = [];
  const upstream = upstreamFetch(over);
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    captured.push({ url: String(input), method: init?.method, headers, body: JSON.parse(String(init?.body)) });
    const req = new Request(String(input), { method: init?.method, headers: init?.headers, body: init?.body as string });
    return handleAnalyze(req, { fetch: upstream.fetch, anthropicApiKey: ANTHROPIC_KEY, youtubeApiKey: YOUTUBE_KEY, log: () => {} });
  }) as typeof fetch;
  return captured;
}

const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

test("요청 형식: POST {SUPABASE_URL}/functions/v1/analyze + Content-Type·Authorization·apikey + {url}", async () => {
  const captured = wireToBackend();
  const out = await client.analyze(`https://youtube.com/shorts/${YT_ID}?si=abc`);
  assert.equal(captured.length, 1);
  const c = captured[0];
  assert.equal(c.url, "https://abcdefghijklmnop.supabase.co/functions/v1/analyze");
  assert.equal(c.method, "POST");
  assert.equal(c.headers["content-type"], "application/json");
  assert.equal(c.headers["authorization"], `Bearer ${ANON}`);
  assert.equal(c.headers["apikey"], ANON);
  assert.deepEqual(c.body, { url: `https://youtube.com/shorts/${YT_ID}?si=abc` }); // 앱은 정규화하지 않음
  assert.equal(out.ok, true);
  if (out.ok) {
    assert.equal(out.platform, "youtube");
    assert.equal(out.sourceUrl, `https://www.youtube.com/shorts/${YT_ID}`);
    assert.equal(typeof out.caption, "string");
    assert.equal(out.places.length, 1);
    assert.equal(out.places[0].place_name, "성수 파스타집");
    assert.equal(out.thumbnailUrl, null); // 기본 가짜 YouTube 응답에는 썸네일 없음
    // 서버가 만든 지도 링크가 앱 검증(허용 호스트)을 통과
    assert.match(out.places[0].naver_map_url ?? "", /^https:\/\/map\.naver\.com\/p\/search\//);
    assert.match(out.places[0].kakao_map_url ?? "", /^https:\/\/map\.kakao\.com\/link\/search\//);
  }
});

test("CORS: 앱이 보내는 헤더가 Access-Control-Allow-Headers 에 모두 포함", async () => {
  const res = await handleAnalyze(new Request("http://x/", { method: "OPTIONS" }), {
    fetch: upstreamFetch().fetch,
    anthropicApiKey: "k",
    youtubeApiKey: "k",
    log: () => {},
  });
  const allowed = (res.headers.get("access-control-allow-headers") ?? "").toLowerCase();
  for (const h of ["content-type", "authorization", "apikey"]) assert.ok(allowed.includes(h), h);
});

test("장소 없음(place_name null) 성공도 ok:true + places 빈 배열", async () => {
  wireToBackend({
    claude: () => claudeText('{"place_name":null,"address":null,"category":null,"recommended_menu":[],"mood":null}'),
  });
  const out = await client.analyze("https://vt.tiktok.com/ZSkR8aBcD/");
  assert.equal(out.ok, true);
  if (out.ok) assert.deepEqual(out.places, []);
});

const ERROR_CASES: Array<{ url: string; over: Upstreams; code: string; platform: string | null }> = [
  { url: "https://blog.naver.com/x/1", over: {}, code: "UNSUPPORTED_URL", platform: null },
  { url: "https://vt.tiktok.com/ZSkR8aBcD/", over: { tiktok: () => json({}, 404) }, code: "CAPTION_FETCH_FAILED", platform: "tiktok" },
  { url: `https://youtu.be/${YT_ID}`, over: { claude: () => json({ error: {} }, 500) }, code: "LLM_FAILED", platform: "youtube" },
];

for (const c of ERROR_CASES) {
  test(`백엔드 오류 ${c.code} → 앱 AnalyzeFailure 로 그대로 (code·platform·message)`, async () => {
    wireToBackend(c.over);
    const out = await client.analyze(c.url);
    assert.equal(out.ok, false);
    if (!out.ok) {
      assert.equal(out.error.code, c.code);
      assert.equal(out.platform, c.platform);
      assert.ok(out.error.message.length > 0);
    }
  });
}

test("BAD_REQUEST 도 앱 타입으로 처리 (빈 url)", async () => {
  wireToBackend();
  const out = await client.analyze("");
  assert.equal(out.ok, false);
  if (!out.ok) assert.equal(out.error.code, "BAD_REQUEST");
});

test("게이트웨이 비계약 응답: 504 HTML / 546 WORKER_LIMIT → INVALID_RESPONSE + httpStatus", async () => {
  const cases: Array<[number, string]> = [
    [504, "<html>Gateway Timeout</html>"],
    [546, '{"code":"WORKER_LIMIT","message":"Function failed due to not having enough compute resources"}'],
  ];
  for (const [status, body] of cases) {
    globalThis.fetch = (async () => new Response(body, { status })) as typeof fetch;
    const out = await client.analyze("https://vt.tiktok.com/ZSkR8aBcD/");
    assert.equal(out.ok, false);
    if (!out.ok) {
      assert.equal(out.error.code, "INVALID_RESPONSE", body);
      assert.equal((out.error as { httpStatus?: number }).httpStatus, status);
    }
  }
});

test("게이트웨이 401/403 (키 오류·JWT 검증) → UNAUTHORIZED + httpStatus, 재시도 불가", async () => {
  const cases: Array<[number, string]> = [
    [401, '{"msg":"Invalid JWT"}'],
    [401, "Unauthorized"],
    [403, '{"message":"Forbidden"}'],
  ];
  for (const [status, body] of cases) {
    globalThis.fetch = (async () => new Response(body, { status })) as typeof fetch;
    const out = await client.analyze("https://vt.tiktok.com/ZSkR8aBcD/");
    assert.equal(out.ok, false);
    if (!out.ok) {
      assert.equal(out.error.code, "UNAUTHORIZED", body);
      assert.equal((out.error as { httpStatus?: number }).httpStatus, status);
      const d = client.describeFailure(out);
      assert.match(d.title, /Supabase 키/);
      assert.equal(d.retryable, false);
    }
  }
});

test("네트워크 오류 → NETWORK_ERROR", async () => {
  globalThis.fetch = (async () => {
    throw new TypeError("Network request failed");
  }) as typeof fetch;
  const out = await client.analyze("https://vt.tiktok.com/ZSkR8aBcD/");
  assert.equal(out.ok, false);
  if (!out.ok) assert.equal(out.error.code, "NETWORK_ERROR");
});

test("45초 타임아웃 → TIMEOUT (가짜 타이머)", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    globalThis.fetch = ((_: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      })) as typeof fetch;
    const p = client.analyze("https://vt.tiktok.com/ZSkR8aBcD/");
    let settled = false;
    p.then(() => (settled = true));
    assert.equal(client.TIMEOUT_MS, 45_000);
    mock.timers.tick(44_999); // 백엔드 Claude 20초 + 수집 10초를 넘겨도 아직 끊지 않음
    for (let i = 0; i < 5; i++) await Promise.resolve();
    assert.equal(settled, false);
    mock.timers.tick(1);
    const out = await p;
    assert.equal(out.ok, false);
    if (!out.ok) assert.equal(out.error.code, "TIMEOUT");
  } finally {
    mock.timers.reset();
  }
});

test("환경변수 없음 → CONFIG_MISSING, 요청 안 보냄", async () => {
  const saved = { u: process.env.EXPO_PUBLIC_SUPABASE_URL, k: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY };
  delete process.env.EXPO_PUBLIC_SUPABASE_URL;
  delete process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  try {
    const fresh = await import("../../app/src/lib/analyzeClient.ts?no-config");
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response("{}");
    }) as typeof fetch;
    const out = await fresh.analyze("https://vt.tiktok.com/ZSkR8aBcD/");
    assert.equal(out.ok, false);
    if (!out.ok) assert.equal(out.error.code, "CONFIG_MISSING");
    assert.equal(called, false);
  } finally {
    process.env.EXPO_PUBLIC_SUPABASE_URL = saved.u;
    process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = saved.k;
  }
});

test("구버전 서버 응답(result만, places 없음)도 앱에서 places 1개로", async () => {
  globalThis.fetch = (async () =>
    json({
      ok: true,
      platform: "tiktok",
      sourceUrl: "https://vt.tiktok.com/ZSkR8aBcD/",
      caption: "c",
      result: { place_name: "A", address: null, category: null, recommended_menu: [], mood: null },
    })) as typeof fetch;
  const out = await client.analyze("https://vt.tiktok.com/ZSkR8aBcD/");
  assert.equal(out.ok, true);
  if (out.ok) {
    assert.deepEqual(out.places.map((p) => p.place_name), ["A"]);
    assert.equal(out.thumbnailUrl, null); // 구버전 서버: thumbnailUrl 없음 → null
  }
});

test("여러 장소 응답이 앱까지 순서대로", async () => {
  wireToBackend({
    claude: () =>
      claudeText(
        JSON.stringify({
          places: [
            { place_name: "A", address: null, category: null, recommended_menu: [], mood: null },
            { place_name: "B", address: null, category: null, recommended_menu: [], mood: null },
          ],
        }),
      ),
  });
  const out = await client.analyze("https://vt.tiktok.com/ZSkR8aBcD/");
  assert.equal(out.ok, true);
  if (out.ok) assert.deepEqual(out.places.map((p) => p.place_name), ["A", "B"]);
});

test("성공 응답의 caption·platform 형식이 어긋나면: caption 은 빈 문자열, platform 은 INVALID_RESPONSE", async () => {
  globalThis.fetch = (async () => json({ ok: true, platform: "tiktok", sourceUrl: 1, caption: { x: 1 }, places: [] })) as typeof fetch;
  const out = await client.analyze("https://vt.tiktok.com/ZSkR8aBcD/");
  assert.equal(out.ok, true);
  if (out.ok) {
    assert.equal(out.caption, "");
    assert.equal(out.sourceUrl, "");
  }
  globalThis.fetch = (async () => json({ ok: true, platform: "naver", caption: "c", places: [] })) as typeof fetch;
  const bad = await client.analyze("https://vt.tiktok.com/ZSkR8aBcD/");
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.equal(bad.error.code, "INVALID_RESPONSE");
});
