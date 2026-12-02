// handleAnalyze + 캐시·호출 제한 (메모리 저장소)
import { DEFAULT_RATE_LIMITS } from "../guard.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleAnalyze } from "../../analyze/handler.ts";
import type { AnalyzeDeps } from "../../analyze/handler.ts";
import { CACHE_VERSION } from "../guard.ts";
import { claudeResponse, fakeFetch, jsonResponse } from "./fake-fetch.ts";
import { fakeStore } from "./fake-store.ts";

const PLACE_JSON = '{"places":[{"place_name":"성수 파스타집","address":"서울 성동구 성수동","category":"양식","recommended_menu":["파스타"],"mood":"데이트"}]}';

function setup(opts: { claude?: () => Response; limits?: AnalyzeDeps["limits"] } = {}) {
  const f = fakeFetch([
    [/tiktok\.com\/oembed/, () => jsonResponse({ title: "성수 파스타집 #성수맛집", thumbnail_url: "https://p16.tiktokcdn.com/t.jpg" })],
    [/googleapis\.com/, () => jsonResponse({ items: [{ snippet: { title: "성수 파스타집", description: "", tags: [] } }] })],
    [/api\.hikerapi\.com/, () => jsonResponse({ caption_text: "성수 파스타집", location: { name: "성수 파스타집", address: "성수이로 1", city: "Seoul", lat: 37.54, lng: 127.05 } })],
    [/anthropic\.com/, opts.claude ?? (() => claudeResponse(PLACE_JSON))],
  ]);
  const store = fakeStore();
  const lines: string[] = [];
  const pending: Promise<unknown>[] = [];
  const d: AnalyzeDeps = {
    fetch: f.fetch,
    anthropicApiKey: "sk-ant-test",
    youtubeApiKey: "yt-test",
    hikerapiKey: "hk-test",
    log: (l) => lines.push(l),
    store,
    limits: opts.limits ?? { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 100, ipPerDay: 100, globalPerDay: 100, userPerHour: 100, userPerDay: 100 },
    now: () => new Date("2026-12-01T01:10:00Z"),
    background: (p) => void pending.push(p),
  };
  /** 응답 + 응답 뒤 작업(캐시 쓰기)까지 기다림 */
  const call = async (r: Request, dd: AnalyzeDeps = d) => {
    const res = await handleAnalyze(r, dd);
    await Promise.all(pending.splice(0));
    return res;
  };
  return { d, store, calls: f.calls, lines, call, pending };
}

function post(url: string, ip = "203.0.113.7"): Request {
  return new Request("http://localhost/functions/v1/analyze", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `${ip}, 10.0.0.1` },
    body: JSON.stringify({ url }),
  });
}

test("캐시 미스 → 분석 후 저장, 같은 게시물 다른 URL 형식은 외부 호출 없이 같은 결과", async () => {
  const { call, d, store, calls, lines } = setup();
  const first = await call(post("https://youtube.com/shorts/abcdefghijk?si=track"), d);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("x-analyze-cache"), "miss");
  const firstBody = await first.json();
  assert.equal(calls.length, 2); // YouTube + Claude
  assert.deepEqual([...store.cache.keys()], ["youtube:abcdefghijk"]);
  const saved = store.cache.get("youtube:abcdefghijk")!;
  assert.equal(saved.version, CACHE_VERSION);
  assert.equal(saved.platform, "youtube");
  // 캐시에는 지도 링크를 넣지 않는다
  assert.equal("naver_map_url" in saved.payload.places[0], false);

  const second = await call(post("https://youtu.be/abcdefghijk"), d);
  assert.equal(second.status, 200);
  assert.equal(second.headers.get("x-analyze-cache"), "hit");
  assert.equal(calls.length, 2, "캐시 적중은 외부 호출 없음");
  const secondBody = await second.json();
  // sourceUrl만 이번 요청 기준, 나머지(지도 링크·result 포함)는 같다
  assert.equal(secondBody.sourceUrl, "https://www.youtube.com/watch?v=abcdefghijk");
  assert.deepEqual({ ...secondBody, sourceUrl: firstBody.sourceUrl }, firstBody);
  assert.ok(lines.includes("[analyze] cache=hit key=youtube:abcdefghijk places=1"));
});

test("Instagram 위치 태그 좌표도 캐시에서 그대로 (카카오 핀 링크 재생성)", async () => {
  const { call, d, calls } = setup();
  const a = await (await call(post("https://www.instagram.com/reel/Cxyz_1/"), d)).json();
  const res = await call(post("https://www.instagram.com/p/Cxyz_1/?img_index=1"), d);
  assert.equal(res.headers.get("x-analyze-cache"), "hit");
  const b = await res.json();
  assert.equal(calls.filter((c) => /hikerapi/.test(c.url)).length, 1);
  assert.equal(b.places[0].lat, 37.54);
  assert.deepEqual(b.places, a.places);
  assert.match(b.places[0].kakao_map_url, /^https:\/\/map\.kakao\.com\/link\/map\//);
});

test("캐시 적중은 호출 한도를 쓰지 않는다", async () => {
  const { call, d, store } = setup({ limits: { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 1, ipPerDay: 100, globalPerDay: 100, userPerHour: 1, userPerDay: 100 } });
  assert.equal((await call(post("https://www.tiktok.com/@a/video/7300000000000000000"), d)).status, 200);
  for (let i = 0; i < 3; i++) {
    const res = await call(post("https://www.tiktok.com/@a/video/7300000000000000000?lang=ko"), d);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-analyze-cache"), "hit");
  }
  assert.equal(store.calls.filter((c) => c.startsWith("quota")).length, 1);
});

test("한도 초과 → 429 RATE_LIMITED + Retry-After, 외부 호출 없음", async () => {
  const { call, d, calls, lines } = setup({ limits: { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 1, ipPerDay: 100, globalPerDay: 100, userPerHour: 1, userPerDay: 100 } });
  assert.equal((await call(post("https://youtu.be/aaaaaaaaaaa"), d)).status, 200);
  const before = calls.length;
  const res = await call(post("https://youtu.be/bbbbbbbbbbb"), d);
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("retry-after"), "3000");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(res.headers.get("access-control-expose-headers") ?? "", /retry-after/);
  assert.deepEqual(await res.json(), {
    ok: false,
    platform: "youtube",
    error: { code: "RATE_LIMITED", message: "요청이 너무 많아요. 50분 뒤에 다시 시도해 주세요" },
  });
  assert.equal(calls.length, before);
  assert.ok(lines.some((l) => l.startsWith("[analyze] error=RATE_LIMITED")));
  // 다른 IP는 통과
  assert.equal((await call(post("https://youtu.be/bbbbbbbbbbb", "198.51.100.9"), d)).status, 200);
});

test("실패는 캐시하지 않는다 (다음 요청은 다시 분석), 한도는 쓴다", async () => {
  let fail = true;
  const { call, d, store, calls } = setup({ claude: () => (fail ? new Response("overloaded", { status: 529 }) : claudeResponse(PLACE_JSON)) });
  const res = await call(post("https://youtu.be/ccccccccccc"), d);
  assert.equal(res.status, 502);
  assert.equal(store.cache.size, 0);
  fail = false;
  const again = await call(post("https://youtu.be/ccccccccccc"), d);
  assert.equal(again.status, 200);
  assert.equal(again.headers.get("x-analyze-cache"), "miss");
  assert.equal(calls.filter((c) => /anthropic/.test(c.url)).length, 2);
  assert.equal([...store.counters.values()].reduce((a, b) => Math.max(a, b), 0), 2);
});

test("장소 0개 성공도 캐시한다", async () => {
  const { call, d, store } = setup({ claude: () => claudeResponse('{"places":[]}') });
  assert.equal((await call(post("https://youtu.be/ddddddddddd"), d)).status, 200);
  assert.deepEqual(store.cache.get("youtube:ddddddddddd")?.payload.places, []);
  const res = await call(post("https://youtu.be/ddddddddddd"), d);
  assert.equal(res.headers.get("x-analyze-cache"), "hit");
  assert.deepEqual((await res.json()).places, []);
});

test("잘못된 요청·지원하지 않는 URL은 저장소를 건드리지 않는다", async () => {
  const { call, d, store } = setup();
  assert.equal((await call(post("https://naver.me/abc"), d)).status, 422);
  const bad = new Request("http://localhost/", { method: "POST", body: "{}" });
  assert.equal((await call(bad, d)).status, 400);
  assert.deepEqual(store.calls, []);
});

test("저장소 장애면 캐시·한도 없이 분석 (fail-open)", async () => {
  const { call, d, store, lines } = setup();
  store.failWith = new Error("db down");
  const res = await call(post("https://youtu.be/eeeeeeeeeee"), d);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-analyze-cache"), "miss");
  assert.ok(lines.some((l) => l.startsWith("[analyze] cache=error op=read")));
  assert.ok(lines.some((l) => l.startsWith("[analyze] quota=error")));
  assert.ok(lines.some((l) => l.startsWith("[analyze] cache=error op=write")));
});

test("저장소 없으면 기존 동작 (X-Analyze-Cache: off)", async () => {
  const { call, d } = setup();
  const res = await call(post("https://youtu.be/fffffffffff"), { ...d, store: null });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-analyze-cache"), "off");
});

test("캐시 쓰기는 응답을 막지 않는다 (쓰기가 끝나지 않아도 응답)", async () => {
  const { d, store, pending } = setup();
  let release!: () => void;
  store.putCachedAnalysis = () => new Promise<void>((r) => (release = r));
  const res = await handleAnalyze(post("https://youtu.be/ggggggggggg"), d);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-analyze-cache"), "miss");
  assert.equal(pending.length, 2, "캐시 쓰기와 요청 기록(analyze_events)이 background로 넘어감");
  release();
  await Promise.all(pending);
});

test("ipSalt가 있으면 카운터 키가 HMAC 해시로 바뀐다", async () => {
  const a = setup();
  const b = setup();
  await a.call(post("https://youtu.be/hhhhhhhhhhh"), { ...a.d, ipSalt: "s1" });
  await b.call(post("https://youtu.be/hhhhhhhhhhh"), { ...b.d, ipSalt: "s2" });
  const ipKeys = (m: Map<string, number>) => [...m.keys()].filter((k) => k.startsWith("ip:")).sort();
  assert.equal(ipKeys(a.store.counters).length, 2);
  assert.notDeepEqual(ipKeys(a.store.counters), ipKeys(b.store.counters));
});

// ---------------------------------------------------------------- HikerAPI 402·429 → Instagram만 잠시 막기

function hikerEnv(status: () => number, store: ReturnType<typeof fakeStore> | null = fakeStore()) {
  const t = { ms: Date.parse("2026-12-02T01:10:00Z") };
  const f = fakeFetch([
    [/api\.hikerapi\.com/, () => (status() === 200 ? jsonResponse({ caption_text: "성수 파스타집" }) : jsonResponse({ error: "x" }, status()))],
    [/tiktok\.com\/oembed/, () => jsonResponse({ title: "성수 파스타집" })],
    [/googleapis\.com/, () => jsonResponse({ items: [{ snippet: { title: "성수 파스타집" } }] })],
    [/anthropic\.com/, () => claudeResponse('{"places":[{"place_name":"성수 파스타집"}]}')],
  ]);
  const pending: Promise<unknown>[] = [];
  const lines: string[] = [];
  const call = async (url: string, hikerapiKey: string | undefined = "hk") => {
    const res = await handleAnalyze(
      new Request("http://localhost/analyze", { method: "POST", headers: { "cf-connecting-ip": "203.0.113.7" }, body: JSON.stringify({ url }) }),
      { fetch: f.fetch, anthropicApiKey: "k", youtubeApiKey: "k", hikerapiKey, store, limits: { ...DEFAULT_RATE_LIMITS, ipPerHour: 100, ipPerDay: 100, anonGlobalPerDay: 100 }, now: () => new Date(t.ms), log: (l) => void lines.push(l), background: (p) => void pending.push(p) },
    );
    await Promise.all(pending.splice(0));
    return { status: res.status, retryAfter: res.headers.get("retry-after"), body: await res.json() };
  };
  return { t, store, lines, call, hikerCalls: () => f.calls.filter((c) => c.url.includes("hikerapi")).length };
}

for (const [status, seconds] of [[402, 1800], [429, 60]] as const) {
  test(`HikerAPI ${status}: 과금 0으로 기록하고 ${seconds}초 동안 Instagram만 한도·외부 호출·기록 없이 503, 지나면 다시 시도`, async () => {
    let now: number = 200;
    const e = hikerEnv(() => now);
    const store = e.store!;
    const cached = "https://www.instagram.com/reel/CACHED00001/";
    assert.equal((await e.call(cached)).status, 200);
    assert.equal(store.events[0].hikerapi_calls, 1);
    now = status;
    const first = await e.call("https://www.instagram.com/reel/AAAAAAAAAA1/");
    assert.equal(first.status, 503);
    assert.equal(first.body.error.code, "SERVICE_UNAVAILABLE");
    assert.equal(first.retryAfter, String(seconds));
    assert.equal(store.events.at(-1)!.hikerapi_calls, 0);
    const counters = [...store.counters.entries()];
    const events = store.events.length;
    for (let i = 0; i < 20; i++) {
      const r = await e.call(`https://www.instagram.com/${i % 2 ? "p/BBBBBBBB" : "share/reel/CCCC"}${i}/`);
      assert.equal(r.status, 503);
      assert.equal(r.body.error.code, "SERVICE_UNAVAILABLE");
      assert.ok(Number(r.retryAfter) > 0);
    }
    assert.equal(e.hikerCalls(), 2);
    assert.deepEqual([...store.counters.entries()], counters, "막힌 동안 한도를 쓰지 않는다");
    assert.equal(store.events.length, events, "막힌 요청으로 기록이 늘지 않는다");
    // 캐시 적중, 다른 플랫폼은 그대로
    assert.equal((await e.call(cached)).status, 200);
    assert.equal((await e.call("https://youtu.be/abcdefghijk")).status, 200);
    assert.equal((await e.call("https://www.tiktok.com/@a/video/7300000000000000001")).status, 200);
    now = 200;
    e.t.ms += seconds * 1000 - 1;
    assert.equal((await e.call("https://www.instagram.com/reel/DDDDDDDDDD1/")).status, 503);
    e.t.ms += 1;
    assert.equal((await e.call("https://www.instagram.com/reel/DDDDDDDDDD1/")).status, 200);
  });
}

test("HikerAPI 다른 오류(404·500)는 막지 않고 호출 1로 기록한다", async () => {
  for (const status of [404, 500]) {
    const e = hikerEnv(() => status);
    for (const id of ["AAAAAAAAAA1", "AAAAAAAAAA2"]) assert.equal((await e.call(`https://www.instagram.com/reel/${id}/`)).status, 502);
    assert.equal(e.hikerCalls(), 2);
    assert.deepEqual(e.store!.events.map((x) => x.hikerapi_calls), [1, 1]);
  }
});

test("막기 표시를 읽거나 쓰지 못하거나 저장소가 없으면 평소처럼 HikerAPI에 묻는다 (fail-open)", async () => {
  const broken = fakeStore();
  broken.failWith = new Error("db down");
  for (const s of [broken, null]) {
    const e = hikerEnv(() => 429, s);
    for (let i = 0; i < 2; i++) assert.equal((await e.call("https://www.instagram.com/reel/AAAAAAAAAA1/")).body.error.code, "SERVICE_UNAVAILABLE");
    assert.equal(e.hikerCalls(), 2);
  }
});

test("비로그인 IP 하나가 비로그인 전체 한도를 다 쓰지 못한다", () => {
  assert.equal(DEFAULT_RATE_LIMITS.ipPerDay, 10);
  assert.equal(DEFAULT_RATE_LIMITS.ipPerHour, 5);
  assert.ok(DEFAULT_RATE_LIMITS.ipPerDay * 3 <= DEFAULT_RATE_LIMITS.anonGlobalPerDay);
});
