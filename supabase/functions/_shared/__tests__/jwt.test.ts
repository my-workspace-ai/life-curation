// 사용자 토큰 서명 검증: 위조·alg 혼동·만료·iss·kid 회전·JWKS 장애, analyze·places 연결, 회원별 한도 우회 방지
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { userTokenCandidate, verifyUser } from "../auth.ts";
import { CachedJwks, JWKS_STALE_MAX_MS, JWKS_TTL_MS, JWKS_MAX_BYTES, JWKS_UNKNOWN_KID_INTERVAL_MS, importJwks } from "../jwt.ts";
import { DEFAULT_RATE_LIMITS, limitMessage } from "../guard.ts";
import type { AnalyzeDeps } from "../../analyze/handler.ts";
import { handleAnalyze } from "../../analyze/handler.ts";
import { handlePlaces } from "../../places/handler.ts";
import { describeFailure } from "../../../../app/src/lib/analyzeClient.ts";
import { analyzeWithAuth } from "../../../../app/src/lib/analyzeWithAuth.ts";
import { claudeResponse, fakeFetch, jsonResponse } from "./fake-fetch.ts";
import type { Route } from "./fake-fetch.ts";
import { fakeStore } from "./fake-store.ts";
import { b64url, claims, signJwt, testKey } from "./jwt-helpers.ts";

const URL_ = "https://proj.supabase.co";
const ANON = "sb_publishable_ANON";
const UID = "11111111-2222-4333-8444-555555555555";
const UID2 = "99999999-2222-4333-8444-555555555555";
const NOW = Date.UTC(2026, 11, 2, 1, 10); // KST 10:10
const KEY = testKey("kid-1");
const EVIL = testKey("kid-1"); // kid만 같은 다른 키

const JWKS_RE = /\/auth\/v1\/\.well-known\/jwks\.json$/;
const USER_RE = /\/auth\/v1\/user$/;
const badJwt: Route[1] = () => jsonResponse({ code: 403, error_code: "bad_jwt", msg: "invalid" }, 403);

function setup(opts: { keys?: () => unknown; user?: Route[1]; jwks?: Route[1] } = {}) {
  const t = { ms: NOW };
  const f = fakeFetch([
    [JWKS_RE, opts.jwks ?? (() => jsonResponse(opts.keys ? opts.keys() : { keys: [KEY.jwk] }))],
    [USER_RE, opts.user ?? badJwt],
  ]);
  const jwks = new CachedJwks(URL_, f.fetch, () => t.ms);
  const verify = (token: string) => {
    const c = userTokenCandidate(`Bearer ${token}`);
    assert.ok(c, "후보 토큰이어야 함");
    return verifyUser(c, { supabaseUrl: URL_, anonKey: ANON, fetch: f.fetch, jwks, nowMs: () => t.ms });
  };
  const count = (re: RegExp) => f.calls.filter((c) => re.test(c.url)).length;
  return { t, f, jwks, verify, jwksCalls: () => count(JWKS_RE), userCalls: () => count(USER_RE) };
}
const token = (over: Record<string, unknown> = {}, header: Record<string, unknown> = {}, key = KEY) =>
  signJwt(key, claims(URL_, UID, NOW, over), header);

test("ES256 정상 토큰: /auth/v1/user 없이 통과하고 JWKS는 한 번만 받는다", async () => {
  const s = setup();
  for (let i = 0; i < 40; i++) assert.deepEqual(await s.verify(token()), { status: "ok", userId: UID, isAnonymous: false });
  assert.equal(s.jwksCalls(), 1);
  assert.equal(s.userCalls(), 0);
  const init = s.f.calls[0].init!;
  assert.equal(init.redirect, "error");
  assert.ok(init.signal instanceof AbortSignal);
  assert.ok(!JSON.stringify(init.headers).includes("Bearer"), "사용자 토큰을 JWKS 요청에 싣지 않는다");
});

test("동시 요청은 JWKS를 한 번만 받는다", async () => {
  const s = setup();
  const r = await Promise.all(Array.from({ length: 10 }, () => s.verify(token())));
  assert.ok(r.every((x) => x.status === "ok"));
  assert.equal(s.jwksCalls(), 1);
});

test("서명 위조·payload 변조·서명 잘림은 invalid (auth 서버에 묻지 않음)", async () => {
  const s = setup({ user: () => jsonResponse({ id: UID2 }) });
  const good = token().split(".");
  const tampered = `${good[0]}.${b64url(JSON.stringify(claims(URL_, UID2, NOW)))}.${good[2]}`;
  for (const bad of [token({}, {}, EVIL), tampered, `${good[0]}.${good[1]}.AAAA`, `${good[0]}.${good[1]}.${b64url(new Uint8Array(64))}`]) {
    assert.equal((await s.verify(bad)).status, "invalid");
  }
  assert.equal(s.userCalls(), 0);
});

test("alg 혼동: none·공개키 HMAC(HS256)·crit·깨진 헤더는 invalid, ES256 키의 kid로 다른 alg를 주장해도 invalid", async () => {
  const s = setup({ user: () => jsonResponse({ id: UID }) });
  const body = b64url(JSON.stringify(claims(URL_, UID, NOW)));
  const hs = (kid: string) => {
    const d = `${b64url(JSON.stringify({ alg: "HS256", kid }))}.${body}`;
    return `${d}.${createHmac("sha256", JSON.stringify(KEY.jwk)).update(d).digest("base64url")}`;
  };
  const none = `${b64url('{"alg":"none","kid":"kid-1"}')}.${body}.${b64url("x")}`;
  const None = `${b64url('{"alg":"NoNe"}')}.${body}.${b64url("x")}`;
  for (const bad of [none, None, hs("kid-1"), token({}, { alg: "RS256" }), token({}, { crit: ["b64"] }), `${b64url("[]")}.${body}.AAAA`]) {
    assert.equal((await s.verify(bad)).status, "invalid", bad.slice(0, 40));
  }
  assert.equal(s.userCalls(), 0);
});

test("기존 HS256 토큰(kid 없음·다른 kid)은 /auth/v1/user 가 정한다: 유효하면 ok, 위조면 invalid, 429면 unavailable", async () => {
  const d = `${b64url('{"alg":"HS256","kid":"legacy"}')}.${b64url(JSON.stringify(claims(URL_, UID, NOW)))}.c2ln`;
  assert.deepEqual(await setup({ user: () => jsonResponse({ id: UID, is_anonymous: true }) }).verify(d), { status: "ok", userId: UID, isAnonymous: true });
  assert.equal((await setup().verify(d)).status, "invalid");
  assert.equal((await setup({ user: () => jsonResponse({}, 429) }).verify(d)).status, "unavailable");
});

test("만료: 시계 오차 30초까지 허용, 넘으면 invalid. exp가 없거나 숫자가 아니면 invalid", async () => {
  const s = setup();
  const now = NOW / 1000;
  assert.equal((await s.verify(token({ exp: now - 29 }))).status, "ok");
  assert.equal((await s.verify(token({ exp: now - 30 }))).status, "invalid");
  assert.equal((await s.verify(token({ exp: undefined }))).status, "invalid");
  assert.equal((await s.verify(token({ exp: String(now + 99) }))).status, "invalid");
  assert.equal(s.userCalls(), 0);
});

test("aud가 다르면 로컬에서 통과시키지 않고 auth 서버가 정한다, 배열 aud에 authenticated가 있으면 ok, role이 다르면 후보가 아님(비로그인)", async () => {
  const s = setup();
  for (const aud of ["other", undefined, ["other"]]) {
    const down = setup({ user: () => jsonResponse({}, 503) });
    assert.equal((await down.verify(token({ aud }))).status, "unavailable", "로컬에서 ok도 invalid도 아님");
    assert.equal((await setup().verify(token({ aud }))).status, "invalid");
    // 프로젝트 aud 설정이 달라도 auth 서버가 받아들이면 로그아웃되지 않는다
    assert.equal((await setup({ user: () => jsonResponse({ id: UID }) }).verify(token({ aud }))).status, "ok");
  }
  assert.equal((await s.verify(token({ aud: ["authenticated"] }))).status, "ok");
  assert.equal(userTokenCandidate(`Bearer ${token({ role: "service_role" })}`), null);
});

test("다른 iss·nbf 전·uuid가 아닌 sub는 로컬에서 통과시키지 않고 auth 서버가 정한다", async () => {
  for (const over of [{ iss: "https://evil.supabase.co/auth/v1" }, { iss: undefined }, { nbf: NOW / 1000 + 600 }, { sub: "../etc" }]) {
    const s = setup();
    assert.equal((await s.verify(token(over))).status, "invalid", JSON.stringify(over));
    assert.equal(s.userCalls(), 1);
  }
  // 다른 프로젝트 키로 서명한 토큰 (kid 다름)
  const s = setup();
  assert.equal((await s.verify(signJwt(testKey("other-project"), claims("https://evil.supabase.co", UID, NOW)))).status, "invalid");
  // 설정 차이(커스텀 도메인)면 auth 서버가 받아들인다 → 전원 로그아웃 방지
  assert.equal((await setup({ user: () => jsonResponse({ id: UID }) }).verify(token({ iss: "https://custom.example/auth/v1" }))).status, "ok");
});

test("kid 회전: 모르는 kid면 한 번 다시 받아 새 키로 확인한다", async () => {
  const next = testKey("kid-2");
  let keys = [KEY.jwk];
  const s = setup({ keys: () => ({ keys }) });
  assert.equal((await s.verify(token())).status, "ok");
  keys = [KEY.jwk, next.jwk];
  s.t.ms += JWKS_UNKNOWN_KID_INTERVAL_MS;
  assert.equal((await s.verify(token({}, {}, next))).status, "ok");
  assert.equal((await s.verify(token())).status, "ok", "이전 키도 계속 통과");
  assert.equal(s.jwksCalls(), 2);
  // 폐기된 키는 다음 갱신 뒤 로컬에서 통과하지 못한다
  keys = [next.jwk];
  s.t.ms += JWKS_TTL_MS;
  assert.equal((await s.verify(token())).status, "invalid");
  assert.equal(s.userCalls(), 1);
});

test("위조 kid를 많이 보내도 JWKS는 1분에 한 번만 다시 받는다", async () => {
  const s = setup();
  await s.verify(token());
  for (let i = 0; i < 50; i++) await s.verify(token({}, { kid: `forged-${i}` }, EVIL));
  assert.equal(s.jwksCalls(), 1);
  s.t.ms += JWKS_UNKNOWN_KID_INTERVAL_MS;
  for (let i = 0; i < 50; i++) await s.verify(token({}, { kid: `forged-${i}` }, EVIL));
  assert.equal(s.jwksCalls(), 2);
});

test("JWKS 장애: 처음이면 /auth/v1/user 로 확인, 15초 동안 다시 받지 않음. 둘 다 장애면 unavailable(무효 아님)", async () => {
  const bodies: Route[1][] = [
    () => jsonResponse({}, 500),
    () => Promise.reject(new TypeError("network")),
    () => new Response("not json"),
    () => jsonResponse({ keys: "x" }),
  ];
  for (const jwks of bodies) {
    const s = setup({ jwks, user: () => jsonResponse({ id: UID }) });
    assert.equal((await s.verify(token())).status, "ok");
    assert.equal((await s.verify(token())).status, "ok");
    assert.equal(s.jwksCalls(), 1);
    assert.equal(s.userCalls(), 2);
    const down = setup({ jwks, user: () => jsonResponse({}, 503) });
    assert.equal((await down.verify(token())).status, "unavailable");
  }
});

test("JWKS를 다시 받지 못하면 마지막 키를 1시간까지만 쓴다", async () => {
  let fail = false;
  const s = setup({ jwks: () => (fail ? jsonResponse({}, 503) : jsonResponse({ keys: [KEY.jwk] })), user: () => jsonResponse({}, 503) });
  assert.equal((await s.verify(token())).status, "ok");
  fail = true;
  s.t.ms += JWKS_STALE_MAX_MS - 1;
  assert.equal((await s.verify(token())).status, "ok");
  s.t.ms += 1;
  assert.equal((await s.verify(token({ exp: s.t.ms / 1000 + 60 }))).status, "unavailable");
});

test("importJwks: ES256 서명 키만, 깨진 항목은 건너뜀", async () => {
  const m = await importJwks({
    keys: [null, KEY.jwk, { ...KEY.jwk, kid: "enc", use: "enc" }, { ...KEY.jwk, kid: "rs", alg: "RS256" }, { kty: "oct", kid: "hs", k: "AAAA" }, { ...KEY.jwk, kid: "bad", x: "AA" }, { ...KEY.jwk, kid: 1 },
      { ...KEY.jwk, kid: "private", d: "AAAA" }, { ...KEY.jwk, kid: "ops-sign", key_ops: ["sign"] }, { ...KEY.jwk, kid: "ops-empty", key_ops: [] },
      { ...KEY.jwk, kid: "ops-str", key_ops: "verify" }, { ...KEY.jwk, kid: "no-ops", key_ops: undefined }],
  });
  assert.deepEqual([...m.keys()], ["kid-1", "no-ops"]);
  await assert.rejects(importJwks(null));
});

test("JWKS 본문이 상한을 넘으면 읽기를 멈추고 실패로 본다 (Content-Length 유무와 관계없이)", async () => {
  const big = JSON.stringify({ keys: [KEY.jwk], pad: "x".repeat(JWKS_MAX_BYTES) });
  let pulled = 0;
  const endless = () =>
    new Response(new ReadableStream<Uint8Array>({ pull: (c) => { pulled++; c.enqueue(new Uint8Array(16 * 1024).fill(32)); } }));
  for (const jwks of [() => new Response(big), () => new Response(big, { headers: { "content-length": String(big.length) } }), endless]) {
    const s = setup({ jwks, user: () => jsonResponse({}, 503) });
    assert.equal((await s.verify(token())).status, "unavailable");
  }
  assert.ok(pulled < 20);
  const fits = JSON.stringify({ keys: [KEY.jwk] });
  assert.equal((await setup({ jwks: () => new Response(fits.padEnd(JWKS_MAX_BYTES)) }).verify(token())).status, "ok");
});

test("정지 회원(user_banned): /auth/v1/user 로 확인한 경우 무효(AUTH_INVALID), 로컬 검증은 만료까지 통과", async () => {
  const banned: Route[1] = () => jsonResponse({ code: 403, error_code: "user_banned", msg: "User is banned" }, 403);
  assert.equal((await setup({ user: banned, jwks: () => jsonResponse({}, 503) }).verify(token())).status, "invalid");
  const local = setup({ user: banned });
  assert.equal((await local.verify(token())).status, "ok");
  assert.equal(local.userCalls(), 0);
});

// ---------------------------------------------------------------- analyze 연결

function analyzeEnv(opts: { user?: Route[1]; jwks?: Route[1]; limits?: Partial<typeof DEFAULT_RATE_LIMITS>; claude?: Route[1] } = {}) {
  const store = fakeStore();
  const lines: string[] = [];
  const f = fakeFetch([
    [JWKS_RE, opts.jwks ?? (() => jsonResponse({ keys: [KEY.jwk] }))],
    [USER_RE, opts.user ?? badJwt],
    [/\/rest\/v1\/posts/, () => jsonResponse([])],
    [/\/rest\/v1\/rpc\/save_analysis/, () => jsonResponse([{ post_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", existing: false }])],
    [/googleapis/, () => jsonResponse({ items: [{ snippet: { title: "성수", description: "파스타" } }] })],
    [/anthropic/, () => claudeResponse('{"places":[{"place_name":"성수 파스타집"}]}')],
  ]);
  const pending: Promise<unknown>[] = [];
  const deps: AnalyzeDeps = {
    fetch: f.fetch, anthropicApiKey: "k", youtubeApiKey: "k", hikerapiKey: "k", supabaseUrl: URL_, supabaseAnonKey: ANON, store,
    jwks: new CachedJwks(URL_, f.fetch, () => NOW),
    limits: { ...DEFAULT_RATE_LIMITS, ...opts.limits },
    now: () => new Date(NOW), log: (l) => lines.push(l), background: (p) => void pending.push(p),
  };
  let n = 0;
  const call = async (authorization: string, ip = "203.0.113.7", id?: string) => {
    const res = await handleAnalyze(
      new Request("http://localhost/analyze", {
        method: "POST",
        headers: { authorization, "cf-connecting-ip": ip },
        body: JSON.stringify({ url: `https://youtu.be/${id ?? `AAAAAAAA${String(n++).padStart(3, "0")}`}` }),
      }),
      deps,
    );
    await Promise.all(pending);
    return { status: res.status, body: await res.json(), headers: res.headers };
  };
  return { store, lines, f, call, external: () => f.calls.filter((c) => /googleapis|anthropic/.test(c.url)).length };
}
const ANON_AUTH = `Bearer ${ANON}`;

test("회원별 한도: 같은 IP의 두 회원은 따로 세고, IP를 바꿔도 같은 회원이면 함께 센다. IP·비로그인 전체 카운터는 쓰지 않는다", async () => {
  const e = analyzeEnv({ limits: { userPerHour: 2, ipPerHour: 1 } });
  const a = `Bearer ${token()}`;
  const b = `Bearer ${signJwt(KEY, claims(URL_, UID2, NOW))}`;
  assert.equal((await e.call(a, "1.1.1.1")).body.saved?.existing, false);
  assert.equal((await e.call(a, "2.2.2.2")).status, 200);
  const over = await e.call(a, "3.3.3.3");
  assert.equal(over.status, 429);
  assert.equal(over.body.error.code, "RATE_LIMITED");
  assert.equal(over.headers.get("retry-after"), "3000");
  assert.match(over.body.error.message, /50분 뒤/);
  assert.equal((await e.call(b, "1.1.1.1")).status, 200, "다른 회원은 영향 없음");
  const keys = [...e.store.counters.keys()].sort();
  assert.deepEqual(keys, [
    "global:d:2026-12-02", `user:${UID}:d:2026-12-02`, `user:${UID}:h:2026-12-02T10`, `user:${UID2}:d:2026-12-02`, `user:${UID2}:h:2026-12-02T10`,
  ].sort());
  assert.equal(e.store.counters.get("global:d:2026-12-02"), 3);
  // 같은 IP의 비로그인은 자기 한도를 그대로 갖는다
  assert.equal((await e.call(ANON_AUTH, "1.1.1.1")).status, 200);
  assert.equal((await e.call(ANON_AUTH, "1.1.1.1")).status, 429);
});

test("비로그인 전체 한도를 다 써도 회원은 분석할 수 있고, 전체 하루 한도는 합산한다", async () => {
  const e = analyzeEnv({ limits: { anonGlobalPerDay: 2, globalPerDay: 4 } });
  assert.equal((await e.call(ANON_AUTH, "1.1.1.1")).status, 200);
  assert.equal((await e.call(ANON_AUTH, "2.2.2.2")).status, 200);
  const anon = await e.call(ANON_AUTH, "3.3.3.3");
  assert.equal(anon.status, 429);
  assert.equal(anon.body.error.message, limitMessage("anon_global_day", 1));
  assert.ok(Number(anon.headers.get("retry-after")) > 3600);
  const me = `Bearer ${token()}`;
  assert.equal((await e.call(me)).status, 200);
  assert.equal((await e.call(me)).status, 200);
  const all = await e.call(me);
  assert.equal(all.status, 429);
  assert.match(all.body.error.message, /서비스 전체/);
});

test("한도 우회: 위조·만료·alg none 토큰은 401, 확인할 수 없는 토큰은 503. 어느 쪽도 카운터·외부 호출이 없다", async () => {
  const forged = [token({}, {}, EVIL), token({ exp: 1 }), `${b64url('{"alg":"none"}')}.${b64url(JSON.stringify(claims(URL_, UID, NOW)))}.eA`];
  const e = analyzeEnv();
  for (const t of forged) {
    const r = await e.call(`Bearer ${t}`);
    assert.equal(r.status, 401);
    assert.equal(r.body.error.code, "AUTH_INVALID");
    assert.equal(e.store.events.length, 0, "위조 토큰은 요청 기록을 남기지 않는다");
  }
  const hs = `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify(claims(URL_, UID, NOW)))}.c2ln`;
  const limited = analyzeEnv({ user: () => jsonResponse({}, 429) });
  for (let i = 0; i < 5; i++) assert.equal((await limited.call(`Bearer ${hs}`)).status, 503);
  for (const x of [e, limited]) {
    assert.equal(x.store.counters.size, 0);
    assert.equal(x.external(), 0);
  }
  // 사용자 토큰 모양이 아닌 값은 비로그인 IP 한도로 센다
  await e.call("Bearer garbage");
  assert.ok([...e.store.counters.keys()].some((k) => k.startsWith("ip:")));
});

test("익명 로그인(is_anonymous) 토큰은 저장은 하되 IP·비로그인 한도로 센다", async () => {
  const e = analyzeEnv({ limits: { ipPerHour: 1 } });
  const anonUser = (sub: string) => `Bearer ${signJwt(KEY, claims(URL_, sub, NOW, { is_anonymous: true }))}`;
  assert.equal((await e.call(anonUser(UID))).body.saved?.existing, false);
  assert.equal((await e.call(anonUser(UID2))).status, 429, "계정을 새로 만들어도 같은 IP");
  assert.ok(![...e.store.counters.keys()].some((k) => k.startsWith("user:")));
});

test("확인 불가: 503 SERVICE_UNAVAILABLE, 캐시가 있어도 저장 없는 성공으로 답하지 않고 요청 기록(분석 실패)에 넣지 않는다", async () => {
  const e = analyzeEnv({ jwks: () => jsonResponse({}, 503), user: () => jsonResponse({}, 429) });
  assert.equal((await e.call(ANON_AUTH, "1.1.1.1", "CCCCCCCCCCC")).status, 200);
  const r = await e.call(`Bearer ${token()}`, "1.1.1.1", "CCCCCCCCCCC");
  assert.equal(r.status, 503);
  assert.deepEqual(Object.keys(r.body), ["ok", "platform", "error"]);
  assert.equal(r.body.error.code, "SERVICE_UNAVAILABLE");
  assert.equal(r.headers.get("retry-after"), "30");
  assert.equal(e.store.events.length, 1, "비로그인 성공 한 건만");
  assert.ok(e.lines.some((l) => l.startsWith("[analyze] save_error=auth")));
  assert.ok(!e.lines.join("\n").includes(token().split(".")[1]), "토큰이 로그에 없다");
});

test("places도 같은 검증: 서명 토큰은 /auth/v1/user 없이 통과, 위조는 401, 확인 불가는 503", async () => {
  const run = async (t: string, user: Route[1] = badJwt) => {
    const f = fakeFetch([[JWKS_RE, () => jsonResponse({ keys: [KEY.jwk] })], [USER_RE, user], [/dapi\.kakao/, () => jsonResponse({ documents: [] })]]);
    const res = await handlePlaces(
      new Request("http://localhost/places", { method: "POST", headers: { authorization: `Bearer ${t}` }, body: JSON.stringify({ action: "search", query: "파스타" }) }),
      { fetch: f.fetch, supabaseUrl: URL_, supabaseAnonKey: ANON, kakaoRestApiKey: "k", jwks: new CachedJwks(URL_, f.fetch, () => NOW), now: () => new Date(NOW), log: () => {} },
    );
    return { status: res.status, userCalls: f.calls.filter((c) => USER_RE.test(c.url)).length };
  };
  assert.deepEqual(await run(token()), { status: 200, userCalls: 0 });
  assert.deepEqual(await run(token({}, {}, EVIL)), { status: 401, userCalls: 0 });
  assert.deepEqual(await run(token({}, { kid: "unknown" }), () => jsonResponse({}, 429)), { status: 503, userCalls: 1 });
});

test("구버전 앱 호환: 모르는 코드 SERVICE_UNAVAILABLE은 서버 문구와 다시 시도 버튼으로 보이고 로그아웃하지 않는다", async () => {
  const failure = { ok: false, platform: "instagram", error: { code: "SERVICE_UNAVAILABLE", message: "잠시 뒤 다시 시도해 주세요." } } as unknown as Parameters<typeof describeFailure>[0];
  const d = describeFailure(failure);
  assert.equal(d.title, "분석하지 못했어요");
  assert.equal(d.hint, "잠시 뒤 다시 시도해 주세요.");
  assert.equal(d.retryable, true);
  let calls = 0;
  const r = await analyzeWithAuth("u", {
    analyze: async () => (calls++, failure as never), getAccessToken: async () => "t",
    refreshAccessToken: async () => assert.fail("갱신하지 않아야 함"), signOut: async () => assert.fail("로그아웃하지 않아야 함"),
  });
  assert.equal(calls, 1);
  assert.deepEqual([r.authed, r.signedOut], [true, false]);
});
