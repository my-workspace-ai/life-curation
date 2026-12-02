// QA E2E: 백엔드 429 RATE_LIMITED → 앱 analyzeClient.analyze() → describeFailure
import { DEFAULT_RATE_LIMITS } from "../../supabase/functions/_shared/guard.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleAnalyze } from "../../supabase/functions/analyze/handler.ts";
import { fakeStore } from "../../supabase/functions/_shared/__tests__/fake-store.ts";
import { ANTHROPIC_KEY, YOUTUBE_KEY, YT_ID, upstreamFetch } from "./helpers.ts";

process.env.EXPO_PUBLIC_SUPABASE_URL = "https://abcdefghijklmnop.supabase.co";
process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = "sb_publishable_TESTKEY_123";
const client = await import("../../app/src/lib/analyzeClient.ts");

const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

test("429 RATE_LIMITED: 앱은 계약 실패로 받고 서버 메시지를 그대로 보여 준다", async () => {
  const store = fakeStore();
  const up = upstreamFetch();
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
    handleAnalyze(new Request(String(input), { method: init?.method, headers: init?.headers, body: init?.body as string }), {
      fetch: up.fetch,
      anthropicApiKey: ANTHROPIC_KEY,
      youtubeApiKey: YOUTUBE_KEY,
      hikerapiKey: undefined,
      log: () => {},
      store,
      limits: { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 0, ipPerDay: 1, globalPerDay: 0, userPerHour: 0, userPerDay: 1 },
      now: () => new Date("2026-12-01T03:00:00Z"),
    })) as typeof fetch;

  const first = await client.analyze(`https://youtube.com/shorts/${YT_ID}`);
  assert.equal(first.ok, true);
  const second = await client.analyze("https://youtube.com/shorts/ZZZZZZZZZZZ");
  assert.equal(second.ok, false);
  if (second.ok) return;
  assert.equal(second.error.code, "RATE_LIMITED");
  assert.equal(second.platform, "youtube");
  const d = client.describeFailure(second);
  assert.equal(d.title, "잠시 후 다시 시도해 주세요");
  assert.match(d.message, /내일 다시 시도/);
  // 같은 게시물은 캐시라 한도와 무관하게 성공
  const cached = await client.analyze(`https://youtu.be/${YT_ID}`);
  assert.equal(cached.ok, true);
});
