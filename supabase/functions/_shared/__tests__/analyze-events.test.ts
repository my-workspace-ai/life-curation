// analyze 요청 기록 (analyze_events): 관리자 사용 현황·비용 추정 근거
import { DEFAULT_RATE_LIMITS } from "../guard.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleAnalyze } from "../../analyze/handler.ts";
import type { AnalyzeDeps } from "../../analyze/handler.ts";
import { readUsage } from "../claude.ts";
import { EventRecorder, recordEvent } from "../events.ts";
import { PostgrestStore } from "../store.ts";
import { claudeResponse, fakeFetch, jsonResponse } from "./fake-fetch.ts";
import { fakeStore } from "./fake-store.ts";

const PLACE_JSON = '{"places":[{"place_name":"성수 파스타집","address":"서울 성동구 성수동","category":"양식","recommended_menu":["파스타"],"mood":"데이트"}]}';

function setup(opts: { claude?: () => Response; limits?: AnalyzeDeps["limits"] } = {}) {
  const f = fakeFetch([
    [/tiktok\.com\/oembed/, () => jsonResponse({ title: "성수 파스타집 #성수맛집" })],
    [/googleapis\.com/, () => jsonResponse({ items: [{ snippet: { title: "성수 파스타집", description: "", tags: [] } }] })],
    [/api\.hikerapi\.com/, () => jsonResponse({ caption_text: "성수 파스타집" })],
    [/anthropic\.com/, opts.claude ?? (() => claudeResponse(PLACE_JSON))],
  ]);
  const store = fakeStore();
  const pending: Promise<unknown>[] = [];
  let t = Date.parse("2026-12-01T01:10:00Z");
  const d: AnalyzeDeps = {
    fetch: f.fetch,
    anthropicApiKey: "sk-ant-test",
    youtubeApiKey: "yt-test",
    hikerapiKey: "hk-test",
    log: () => {},
    store,
    limits: opts.limits ?? { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 100, ipPerDay: 100, globalPerDay: 100, userPerHour: 100, userPerDay: 100 },
    // 호출마다 5ms씩 흐르는 시계 → duration_ms가 0보다 크다
    now: () => new Date((t += 5)),
    background: (p) => void pending.push(p),
  };
  const call = async (body: unknown, method = "POST") => {
    const req = new Request("http://localhost/functions/v1/analyze", {
      method,
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7" },
      body: method === "POST" ? JSON.stringify(body) : undefined,
    });
    const res = await handleAnalyze(req, d);
    await Promise.all(pending.splice(0));
    return res;
  };
  return { store, call };
}

test("새 분석 성공 → 토큰·외부 호출 수와 함께 한 행 기록 (URL·캡션은 담지 않음)", async () => {
  const { store, call } = setup();
  const res = await call({ url: "https://www.instagram.com/reel/ABCdef123/" });
  assert.equal(res.status, 200);
  assert.equal(store.events.length, 1);
  const row = store.events[0];
  assert.equal(row.platform, "instagram");
  assert.equal(row.cache, "miss");
  assert.equal(row.outcome, "ok");
  assert.equal(row.places_count, 1);
  assert.equal(row.claude_input_tokens, 1000);
  assert.equal(row.claude_output_tokens, 200);
  assert.equal(row.hikerapi_calls, 1);
  assert.equal(row.youtube_units, 0);
  assert.equal(row.user_id, null);
  assert.ok(row.duration_ms > 0);
  assert.doesNotMatch(JSON.stringify(row), /instagram\.com|파스타/);
});

test("캐시 적중 → 외부 호출 0으로 기록", async () => {
  const { store, call } = setup();
  await call({ url: "https://youtube.com/shorts/abcdefghijk" });
  await call({ url: "https://youtu.be/abcdefghijk" });
  assert.equal(store.events.length, 2);
  assert.equal(store.events[0].youtube_units, 1);
  assert.deepEqual(
    { cache: store.events[1].cache, outcome: store.events[1].outcome, yt: store.events[1].youtube_units, tokens: store.events[1].claude_input_tokens },
    { cache: "hit", outcome: "ok", yt: 0, tokens: 0 },
  );
});

test("LLM_FAILED여도 과금된 토큰은 기록한다", async () => {
  const { store, call } = setup({ claude: () => claudeResponse("장소를 못 찾았어요 (JSON 아님)") });
  const res = await call({ url: "https://youtube.com/shorts/abcdefghijk" });
  assert.equal(res.status, 502);
  assert.equal(store.events.length, 1);
  assert.equal(store.events[0].outcome, "LLM_FAILED");
  assert.equal(store.events[0].claude_input_tokens, 1000);
  assert.equal(store.events[0].places_count, null);
});

test("한도 초과는 RATE_LIMITED로 기록, 외부 호출 0", async () => {
  const { store, call } = setup({ limits: { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 1, ipPerDay: 100, globalPerDay: 100, userPerHour: 1, userPerDay: 100 } });
  await call({ url: "https://youtube.com/shorts/aaaaaaaaaaa" });
  const res = await call({ url: "https://youtube.com/shorts/bbbbbbbbbbb" });
  assert.equal(res.status, 429);
  const last = store.events.at(-1)!;
  assert.equal(last.outcome, "RATE_LIMITED");
  assert.equal(last.youtube_units, 0);
  assert.equal(last.claude_input_tokens, 0);
});

test("잘못된 요청·지원하지 않는 URL·OPTIONS는 기록하지 않는다", async () => {
  const { store, call } = setup();
  await call({});
  await call({ url: "https://example.com/video" });
  await call(undefined, "OPTIONS");
  assert.equal(store.events.length, 0);
});

test("기록 실패는 응답에 영향 없음 (로그만)", async () => {
  const store = fakeStore();
  const lines: string[] = [];
  const pending: Promise<unknown>[] = [];
  const ev = new EventRecorder(() => 0);
  ev.outcome = "ok";
  store.insertEvent = async () => {
    throw new Error("db down");
  };
  recordEvent(store, ev, (p) => void pending.push(p), (l) => lines.push(l));
  await Promise.all(pending);
  assert.match(lines.join("\n"), /event=error/);
});

test("EventRecorder: 로그인 사용자 ID를 담고, 결과가 없으면 행을 만들지 않는다", () => {
  const ev = new EventRecorder(() => 100);
  assert.equal(ev.toRow(), null);
  ev.userId = "11111111-1111-1111-1111-111111111111";
  ev.outcome = "CAPTION_FETCH_FAILED";
  assert.equal(ev.toRow()?.user_id, "11111111-1111-1111-1111-111111111111");
});

test("readUsage: 입력 = input + 캐시 토큰, 형식이 어긋나면 0", () => {
  assert.deepEqual(readUsage({ usage: { input_tokens: 10, cache_read_input_tokens: 5, cache_creation_input_tokens: 1, output_tokens: 7 } }), {
    inputTokens: 16,
    outputTokens: 7,
  });
  assert.deepEqual(readUsage({ usage: { input_tokens: "x", output_tokens: -3 } }), { inputTokens: 0, outputTokens: 0 });
  assert.deepEqual(readUsage(null), { inputTokens: 0, outputTokens: 0 });
});

test("PostgrestStore.insertEvent → POST /rest/v1/analyze_events (service_role 헤더)", async () => {
  const seen: { url: string; init?: RequestInit }[] = [];
  const s = new PostgrestStore({
    supabaseUrl: "https://x.supabase.co/",
    serviceRoleKey: "sb_secret_test",
    fetch: async (url, init) => {
      seen.push({ url, init });
      return new Response(null, { status: 201 });
    },
  });
  const ev = new EventRecorder(() => 0);
  ev.outcome = "ok";
  await s.insertEvent(ev.toRow()!);
  assert.equal(seen[0].url, "https://x.supabase.co/rest/v1/analyze_events");
  assert.equal(seen[0].init?.method, "POST");
  const headers = seen[0].init?.headers as Record<string, string>;
  assert.equal(headers.apikey, "sb_secret_test");
  assert.equal(headers.Prefer, "return=minimal");
  assert.equal(JSON.parse(String(seen[0].init?.body)).outcome, "ok");
});

test("AUTH_INVALID는 기록하지 않는다 (위조 토큰으로 기록을 늘리지 못하게)", async () => {
  const ev = new EventRecorder(() => 0);
  ev.outcome = "AUTH_INVALID";
  assert.equal(ev.toRow(), null);
});
