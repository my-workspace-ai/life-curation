import { test } from "node:test";
import assert from "node:assert/strict";
import { PostgrestStore, StoreError, createPostgrestStore } from "../store.ts";
import { fakeFetch, jsonResponse } from "./fake-fetch.ts";

const JWT_KEY = "eyJhbGciOiJIUzI1NiJ9.service.role";

function store(routes: Parameters<typeof fakeFetch>[0], key = JWT_KEY) {
  const f = fakeFetch(routes);
  return { s: new PostgrestStore({ supabaseUrl: "https://ref.supabase.co/", serviceRoleKey: key, fetch: f.fetch }), calls: f.calls };
}

const hdr = (init: RequestInit | undefined, name: string) => (init?.headers as Record<string, string>)[name];

test("createPostgrestStore: URL·키 없으면 null (캐시·한도 꺼짐)", () => {
  const f = fakeFetch([]).fetch;
  assert.equal(createPostgrestStore({ fetch: f }), null);
  assert.equal(createPostgrestStore({ fetch: f, supabaseUrl: "https://x.supabase.co" }), null);
  assert.ok(createPostgrestStore({ fetch: f, supabaseUrl: "https://x.supabase.co", serviceRoleKey: "k" }));
});

test("getCachedAnalysis: 키·버전·만료 필터, 첫 행 payload", async () => {
  const { s, calls } = store([[/analyze_cache/, () => jsonResponse([{ payload: { caption: "c" } }])]]);
  const out = await s.getCachedAnalysis("instagram:url:https://www.instagram.com/share/reel/T/", "v1:m", new Date("2026-12-01T00:00:00Z"));
  assert.deepEqual(out, { caption: "c" });
  const u = new URL(calls[0].url);
  assert.equal(u.origin + u.pathname, "https://ref.supabase.co/rest/v1/analyze_cache");
  assert.equal(u.searchParams.get("key"), "eq.instagram:url:https://www.instagram.com/share/reel/T/");
  assert.equal(u.searchParams.get("version"), "eq.v1:m");
  assert.equal(u.searchParams.get("expires_at"), "gt.2026-12-01T00:00:00.000Z");
  assert.equal(u.searchParams.get("select"), "payload");
  assert.equal(calls[0].init?.method, "GET");
  assert.equal(hdr(calls[0].init, "apikey"), JWT_KEY);
  assert.equal(hdr(calls[0].init, "Authorization"), `Bearer ${JWT_KEY}`);
  assert.ok(calls[0].init?.signal);
});

test("getCachedAnalysis: 행 없으면 null", async () => {
  const { s } = store([[/analyze_cache/, () => jsonResponse([])]]);
  assert.equal(await s.getCachedAnalysis("k", "v", new Date()), null);
});

test("sb_secret_ 키는 apikey 헤더만 (JWT가 아님)", async () => {
  const { s, calls } = store([[/analyze_cache/, () => jsonResponse([])]], "sb_secret_abc");
  await s.getCachedAnalysis("k", "v", new Date());
  assert.equal(hdr(calls[0].init, "apikey"), "sb_secret_abc");
  assert.equal(hdr(calls[0].init, "Authorization"), undefined);
});

test("putCachedAnalysis: upsert (merge-duplicates)", async () => {
  const { s, calls } = store([[/analyze_cache/, () => new Response(null, { status: 201 })]]);
  await s.putCachedAnalysis("youtube:x", {
    platform: "youtube",
    version: "v1",
    payload: { caption: "c", thumbnailUrl: null, places: [] },
    expiresAt: new Date("2026-12-31T00:00:00Z"),
  });
  assert.equal(calls[0].url, "https://ref.supabase.co/rest/v1/analyze_cache?on_conflict=key");
  assert.equal(calls[0].init?.method, "POST");
  assert.equal(hdr(calls[0].init, "Prefer"), "resolution=merge-duplicates,return=minimal");
  assert.equal(hdr(calls[0].init, "apikey"), JWT_KEY);
  assert.deepEqual(JSON.parse(calls[0].init?.body as string), {
    key: "youtube:x",
    platform: "youtube",
    version: "v1",
    payload: { caption: "c", thumbnailUrl: null, places: [] },
    expires_at: "2026-12-31T00:00:00.000Z",
  });
});

test("consumeQuota: RPC 인자 배열과 정수 결과", async () => {
  const { s, calls } = store([[/rpc\/analyze_consume_quota/, () => jsonResponse(2)]]);
  const n = await s.consumeQuota([
    { key: "a", limit: 1, ttlSeconds: 10 },
    { key: "b", limit: 2, ttlSeconds: 20 },
  ]);
  assert.equal(n, 2);
  assert.equal(calls[0].url, "https://ref.supabase.co/rest/v1/rpc/analyze_consume_quota");
  assert.deepEqual(JSON.parse(calls[0].init?.body as string), { p_keys: ["a", "b"], p_limits: [1, 2], p_ttl_seconds: [10, 20] });
});

test("consumeQuota: 이상한 응답은 StoreError", async () => {
  for (const body of ["x", 5, -1, 1.5, null]) {
    const { s } = store([[/rpc/, () => jsonResponse(body)]]);
    await assert.rejects(s.consumeQuota([{ key: "a", limit: 1, ttlSeconds: 1 }]), StoreError);
  }
});

test("HTTP 오류는 StoreError, 메시지에 키가 남지 않는다", async () => {
  const { s } = store([[/analyze_cache/, () => new Response(`{"message":"bad ${JWT_KEY}"}`, { status: 401 })]]);
  await assert.rejects(s.getCachedAnalysis("k", "v", new Date()), (e: unknown) => {
    assert.ok(e instanceof StoreError);
    assert.match(e.message, /PostgREST HTTP 401/);
    assert.ok(!e.message.includes(JWT_KEY));
    return true;
  });
});
