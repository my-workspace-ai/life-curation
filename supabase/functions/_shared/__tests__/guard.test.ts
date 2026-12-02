import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CACHE_TTL_SECONDS,
  CACHE_VERSION,
  DEFAULT_RATE_LIMITS,
  cacheKey,
  clientIp,
  consumeQuota,
  defaultBackground,
  hashBucket,
  ipBucket,
  limitMessage,
  parseCachedAnalysis,
  quotaPlan,
  rateLimitSubject,
  rateLimitsFromEnv,
  readCache,
  writeCache,
} from "../guard.ts";
import { detectPlatform } from "../platform.ts";
import { CLAUDE_MODEL } from "../claude.ts";
import { fakeStore } from "./fake-store.ts";

const key = (url: string) => cacheKey(detectPlatform(url)!);
const req = (headers: Record<string, string> = {}) => new Request("http://localhost/", { method: "POST", headers });

test("cacheKey: 같은 게시물의 여러 URL 형식은 같은 키", () => {
  assert.equal(key("https://youtube.com/shorts/abcdefghijk?si=x"), "youtube:abcdefghijk");
  assert.equal(key("https://youtu.be/abcdefghijk"), "youtube:abcdefghijk");
  assert.equal(key("https://m.youtube.com/watch?v=abcdefghijk&t=3"), "youtube:abcdefghijk");
  assert.equal(key("https://www.instagram.com/reel/Cxyz_1/?igsh=1"), "instagram:Cxyz_1");
  assert.equal(key("https://www.instagram.com/p/Cxyz_1/?img_index=2"), "instagram:Cxyz_1");
  assert.equal(key("https://www.tiktok.com/@a/video/7300000000000000000?lang=ko"), "tiktok:7300000000000000000");
});

test("cacheKey: ID 없는 단축·공유 링크는 정규화 URL (쿼리 제거)", () => {
  assert.equal(key("https://vm.tiktok.com/ZMabc/?x=1"), "tiktok:url:https://vm.tiktok.com/ZMabc/");
  assert.equal(key("https://www.instagram.com/share/reel/TOKEN1/?igsh=2"), "instagram:url:https://www.instagram.com/share/reel/TOKEN1/");
});

test("CACHE_VERSION에 모델 ID가 들어간다 (모델 바꾸면 캐시 무효)", () => {
  assert.ok(CACHE_VERSION.includes(CLAUDE_MODEL));
});

test("clientIp: cf-connecting-ip → x-real-ip → x-forwarded-for 첫 항목", () => {
  assert.deepEqual(clientIp(req({ "cf-connecting-ip": "1.1.1.1", "x-real-ip": "2.2.2.2", "x-forwarded-for": "3.3.3.3" })), { ip: "1.1.1.1", source: "cf-connecting-ip" });
  assert.deepEqual(clientIp(req({ "x-real-ip": " 2.2.2.2 ", "x-forwarded-for": "3.3.3.3" })), { ip: "2.2.2.2", source: "x-real-ip" });
  assert.deepEqual(clientIp(req({ "x-forwarded-for": "3.3.3.3, 10.0.0.1" })), { ip: "3.3.3.3", source: "x-forwarded-for" });
  assert.deepEqual(clientIp(req({ "x-forwarded-for": " , " })), { ip: null, source: "none" });
  assert.deepEqual(clientIp(req()), { ip: null, source: "none" });
});

test("ipBucket: IPv4는 그대로(포트 제거), IPv6는 /64", () => {
  assert.equal(ipBucket("203.0.113.7"), "203.0.113.7");
  assert.equal(ipBucket("203.0.113.7:5555"), "203.0.113.7");
  assert.equal(ipBucket("::ffff:203.0.113.7"), "203.0.113.7");
  assert.equal(ipBucket("2001:db8:aa:bb:1:2:3:4"), "2001:db8:aa:bb::/64");
  assert.equal(ipBucket("2001:DB8:aa:bb::99"), "2001:db8:aa:bb::/64");
  assert.equal(ipBucket("2001:0db8::1"), "2001:db8:0:0::/64");
  assert.equal(ipBucket("[2001:db8:1:2::5]:443"), "2001:db8:1:2::/64");
  assert.equal(ipBucket("fe80::1%eth0"), "fe80:0:0:0::/64");
  assert.equal(ipBucket(null), "unknown");
  assert.equal(ipBucket("not an ip"), "raw:not an ip");
});

test("hashBucket: 결정적, 32자 hex, IP 원문 미포함", async () => {
  const a = await hashBucket("203.0.113.7");
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.equal(a, await hashBucket("203.0.113.7"));
  assert.notEqual(a, await hashBucket("203.0.113.8"));
});

test("quotaPlan: KST 창 키와 다음 창까지 남은 초", () => {
  // 2026-12-01T14:59:30Z = KST 2026-12-01 23:59:30
  const plan = quotaPlan({ kind: "ip", id: "ip:h" }, { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 10, ipPerDay: 30, globalPerDay: 150, userPerHour: 10, userPerDay: 30 }, new Date("2026-12-01T14:59:30Z"));
  assert.deepEqual(
    plan.map((p) => [p.kind, p.key, p.limit, p.retryAfterSeconds]),
    [
      ["global_day", "global:d:2026-12-01", 150, 30],
      ["anon_global_day", "anon-global:d:2026-12-01", 100, 30],
      ["ip_day", "ip:h:d:2026-12-01", 30, 30],
      ["ip_hour", "ip:h:h:2026-12-01T23", 10, 30],
    ],
  );
  // KST 자정 직후 → 다음 날 키
  const next = quotaPlan({ kind: "ip", id: "ip:h" }, DEFAULT_RATE_LIMITS, new Date("2026-12-01T15:00:00Z"));
  assert.equal(next[0].key, "global:d:2026-12-02");
  assert.equal(next[3].key, "ip:h:h:2026-12-02T00");
  assert.equal(next[3].retryAfterSeconds, 3600);
  assert.equal(next[0].retryAfterSeconds, 86400);
  assert.ok(plan.every((p) => p.ttlSeconds > 3600));
});

test("quotaPlan: 한도 0 이하는 제한 없음으로 뺀다", () => {
  const plan = quotaPlan({ kind: "ip", id: "ip:h" }, { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 0, ipPerHour: 0, ipPerDay: -1, globalPerDay: 5, userPerHour: 0, userPerDay: -1 }, new Date());
  assert.deepEqual(plan.map((p) => p.kind), ["global_day"]);
});

test("rateLimitsFromEnv: 정수만 덮어쓴다", () => {
  const env: Record<string, string> = { ANALYZE_LIMIT_IP_HOUR: "3", ANALYZE_LIMIT_IP_DAY: "abc", ANALYZE_LIMIT_GLOBAL_DAY: "0" };
  assert.deepEqual(rateLimitsFromEnv((n) => env[n]), { ...DEFAULT_RATE_LIMITS, ipPerHour: 3, ipPerDay: DEFAULT_RATE_LIMITS.ipPerDay, globalPerDay: 0 });
  assert.deepEqual(rateLimitsFromEnv(() => undefined), DEFAULT_RATE_LIMITS);
});

test("limitMessage: 시간 한도는 분 단위 안내", () => {
  assert.match(limitMessage("ip_hour", 61), /2분 뒤/);
  assert.match(limitMessage("ip_hour", 5), /1분 뒤/);
  assert.match(limitMessage("ip_day", 100), /내일/);
  assert.match(limitMessage("global_day", 100), /서비스 전체/);
});

test("parseCachedAnalysis: 형식 검증·정리", () => {
  const ok = parseCachedAnalysis({
    caption: "c",
    thumbnailUrl: "http://insecure/x.jpg",
    places: [{ place_name: "A", address: 1, category: "카페", recommended_menu: ["라떼", 3], mood: null, lat: 37.5, lng: null }],
  });
  assert.deepEqual(ok, {
    caption: "c",
    thumbnailUrl: null,
    places: [{ place_name: "A", address: null, category: "카페", recommended_menu: ["라떼"], mood: null, lat: null, lng: null }],
  });
  assert.equal(parseCachedAnalysis(null), null);
  assert.equal(parseCachedAnalysis({ caption: "c" }), null);
  assert.equal(parseCachedAnalysis({ caption: "c", places: [{ place_name: "" }] }), null);
  assert.equal(parseCachedAnalysis({ caption: "c", places: Array(11).fill({ place_name: "x" }) }), null);
  assert.deepEqual(parseCachedAnalysis({ caption: "", thumbnailUrl: null, places: [] }), { caption: "", thumbnailUrl: null, places: [] });
});

test("readCache/writeCache: 저장 후 읽기, 만료·버전 불일치는 미스", async () => {
  const s = fakeStore();
  const logs: string[] = [];
  const now = new Date("2026-12-01T00:00:00Z");
  const payload = { caption: "c", thumbnailUrl: null, places: [] };
  await writeCache(s, "youtube:x", "youtube", payload, now, (l) => logs.push(l));
  const entry = s.cache.get("youtube:x")!;
  assert.equal(entry.version, CACHE_VERSION);
  assert.equal(entry.expiresAt.getTime() - now.getTime(), CACHE_TTL_SECONDS * 1000);
  assert.deepEqual(await readCache(s, "youtube:x", now, (l) => logs.push(l)), payload);
  assert.equal(await readCache(s, "youtube:x", new Date(now.getTime() + CACHE_TTL_SECONDS * 1000), (l) => logs.push(l)), null);
  entry.version = "old";
  assert.equal(await readCache(s, "youtube:x", now, (l) => logs.push(l)), null);
  assert.deepEqual(logs, []);
});

test("readCache: 깨진 payload는 미스 + 로그", async () => {
  const s = fakeStore();
  s.cache.set("k", { platform: "youtube", version: CACHE_VERSION, payload: { bogus: 1 } as never, expiresAt: new Date(Date.now() + 1e6) });
  const logs: string[] = [];
  assert.equal(await readCache(s, "k", new Date(), (l) => logs.push(l)), null);
  assert.deepEqual(logs, ["[analyze] cache=invalid key=k"]);
});

test("readCache/writeCache: 저장소 오류는 삼키고 로그 (키 노출 없음)", async () => {
  const s = fakeStore();
  s.failWith = new Error("connect failed https://x.supabase.co/rest/v1?apikey=secret");
  const logs: string[] = [];
  assert.equal(await readCache(s, "k", new Date(), (l) => logs.push(l)), null);
  await writeCache(s, "k", "youtube", { caption: "", thumbnailUrl: null, places: [] }, new Date(), (l) => logs.push(l));
  assert.equal(logs.length, 2);
  assert.match(logs[0], /^\[analyze\] cache=error op=read detail=/);
  assert.match(logs[1], /^\[analyze\] cache=error op=write detail=/);
  assert.ok(logs.every((l) => !l.includes("secret") && !l.includes("supabase.co")));
});

test("consumeQuota: 한도까지 허용, 넘으면 종류·메시지·Retry-After", async () => {
  const s = fakeStore();
  const limits = { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 2, ipPerDay: 10, globalPerDay: 100, userPerHour: 2, userPerDay: 10 };
  const now = new Date("2026-12-01T01:10:00Z"); // KST 10:10
  const r = req({ "x-forwarded-for": "203.0.113.7" });
  const logs: string[] = [];
  assert.deepEqual(await consumeQuota(s, () => rateLimitSubject(r), limits, now, (l) => logs.push(l)), { ok: true });
  assert.deepEqual(await consumeQuota(s, () => rateLimitSubject(r), limits, now, (l) => logs.push(l)), { ok: true });
  const third = await consumeQuota(s, () => rateLimitSubject(r), limits, now, (l) => logs.push(l));
  assert.deepEqual(third, { ok: false, kind: "ip_hour", message: "요청이 너무 많아요. 50분 뒤에 다시 시도해 주세요", retryAfterSeconds: 3000 });
  assert.equal(logs.at(-1), "[analyze] quota=exceeded limit=ip_hour ip_source=x-forwarded-for");
  // 다른 IP는 영향 없음
  assert.deepEqual(await consumeQuota(s, () => rateLimitSubject(req({ "x-forwarded-for": "198.51.100.1" })), limits, now, () => {}), { ok: true });
  // 저장소에 IP 원문이 남지 않는다
  assert.ok([...s.counters.keys()].every((k) => !k.includes("203.0.113.7")));
});

test("consumeQuota: 전체 일일 한도", async () => {
  const s = fakeStore();
  const limits = { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 100, ipPerDay: 100, globalPerDay: 2, userPerHour: 100, userPerDay: 100 };
  const now = new Date();
  for (const ip of ["1.1.1.1", "2.2.2.2"]) assert.equal((await consumeQuota(s, () => rateLimitSubject(req({ "x-forwarded-for": ip })), limits, now, () => {})).ok, true);
  const res = await consumeQuota(s, () => rateLimitSubject(req({ "x-forwarded-for": "3.3.3.3" })), limits, now, () => {});
  assert.equal(res.ok, false);
  assert.equal(res.ok === false && res.kind, "global_day");
});

test("consumeQuota: 저장소 오류면 허용(fail-open) + 로그", async () => {
  const s = fakeStore();
  s.failWith = new Error("timeout");
  const logs: string[] = [];
  assert.deepEqual(await consumeQuota(s, () => rateLimitSubject(req()), DEFAULT_RATE_LIMITS, new Date(), (l) => logs.push(l)), { ok: true });
  assert.match(logs[0], /^\[analyze\] quota=error ip_source=none detail=/);
});

test("rateLimitSubject: ip:<해시> (IPv6는 /64가 같으면 같은 주체), 출처 헤더 보고", async () => {
  const a = await rateLimitSubject(req({ "cf-connecting-ip": "2001:db8:1:2::5" }));
  const b = await rateLimitSubject(req({ "cf-connecting-ip": "2001:db8:1:2:ffff::9" }));
  assert.match(a.id, /^ip:[0-9a-f]{32}$/);
  assert.equal(a.id, b.id);
  assert.equal(a.source, "cf-connecting-ip");
  assert.deepEqual(quotaPlan(a, DEFAULT_RATE_LIMITS, new Date()).filter((p) => p.key.startsWith(`${a.id}:`)).map((p) => p.kind), ["ip_day", "ip_hour"]);
  const u = await rateLimitSubject(req({ "cf-connecting-ip": "203.0.113.7" }), "salt", "ABCDEF01-2222-4333-8444-555555555555");
  assert.deepEqual(u, { kind: "user", id: "user:abcdef01-2222-4333-8444-555555555555", source: "user" });
  assert.deepEqual(quotaPlan(u, DEFAULT_RATE_LIMITS, new Date()).map((p) => [p.kind, p.limit]), [["global_day", 150], ["user_day", 50], ["user_hour", 20]]);
});

test("hashBucket: salt가 있으면 HMAC (salt마다 다르고, salt 없는 SHA-256과도 다름)", async () => {
  const plain = await hashBucket("203.0.113.7");
  const a = await hashBucket("203.0.113.7", "salt-a");
  const b = await hashBucket("203.0.113.7", "salt-b");
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.equal(a, await hashBucket("203.0.113.7", "salt-a"));
  assert.notEqual(a, b);
  assert.notEqual(a, plain);
  const subj = await rateLimitSubject(req({ "x-forwarded-for": "203.0.113.7" }), "salt-a");
  assert.equal(subj.id, `ip:${a}`);
});

test("consumeQuota: 주체 계산이 예외를 내도 허용(fail-open) + quota=error", async () => {
  const s = fakeStore();
  const logs: string[] = [];
  const res = await consumeQuota(s, async () => { throw new Error("auth lookup failed"); }, DEFAULT_RATE_LIMITS, new Date(), (l) => logs.push(l));
  assert.deepEqual(res, { ok: true });
  assert.match(logs[0], /^\[analyze\] quota=error ip_source=unknown detail=/);
  assert.deepEqual(s.calls, []);
});

test("defaultBackground: EdgeRuntime.waitUntil이 있으면 넘기고, 없으면 기다리지 않음 + 예외는 로그", async () => {
  const g = globalThis as { EdgeRuntime?: unknown };
  const handed: Promise<unknown>[] = [];
  g.EdgeRuntime = { waitUntil: (p: Promise<unknown>) => handed.push(p) };
  try {
    const logs: string[] = [];
    defaultBackground((l) => logs.push(l))(Promise.reject(new Error("boom")));
    assert.equal(handed.length, 1);
    await handed[0];
    assert.match(logs[0], /^\[analyze\] background=error detail=.*boom/);
  } finally {
    delete g.EdgeRuntime;
  }
  const logs: string[] = [];
  defaultBackground((l) => logs.push(l))(Promise.reject(new Error("later")));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(logs.length, 1);
});
