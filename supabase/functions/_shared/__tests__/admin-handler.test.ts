// admin 함수 (계약 "관리자 함수 admin"): 권한 확인 → HikerAPI 잔액. 키가 응답·로그에 새지 않는지
import { test } from "node:test";
import assert from "node:assert/strict";
import { HIKERAPI_BALANCE_ENDPOINT, handleAdmin, parseHikerBalance } from "../../admin/handler.ts";
import type { AdminDeps } from "../../admin/handler.ts";
import { fakeFetch, jsonResponse } from "./fake-fetch.ts";
import type { Route } from "./fake-fetch.ts";

const HIKER_KEY = "hiker-SECRET-key";
const TOKEN = "user.jwt.token";

function setup(routes: Route[], o: Partial<AdminDeps> = {}) {
  const f = fakeFetch(routes);
  const lines: string[] = [];
  const d: AdminDeps = {
    fetch: f.fetch,
    supabaseUrl: "https://proj.supabase.co/",
    supabaseAnonKey: "sb_publishable_ANON",
    hikerapiKey: HIKER_KEY,
    log: (l) => lines.push(l),
    ...o,
  };
  return { d, calls: f.calls, lines };
}

function req(body: unknown = { action: "hikerapi_balance" }, token: string | null = TOKEN): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request("http://localhost/functions/v1/admin", { method: "POST", headers, body: JSON.stringify(body) });
}

const isAdmin = (v: unknown, status = 200): Route => [/\/rest\/v1\/rpc\/is_super_admin$/, () => jsonResponse(v, status)];
const balance = (body: unknown, status = 200): Route => [/api\.hikerapi\.com\/sys\/balance$/, () => jsonResponse(body, status)];

async function errorCode(res: Response): Promise<string> {
  return (await res.json()).error.code;
}

test("관리자면 HikerAPI 잔액(requests·amount·currency)을 돌려준다, 키는 헤더로만", async () => {
  const { d, calls, lines } = setup([isAdmin(true), balance({ requests: 87, rate: 11, currency: "USD", amount: 0.5 })]);
  const res = await handleAdmin(req(), d);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.deepEqual(JSON.parse(text), { ok: true, hikerapi: { requests: 87, amount: 0.5, currency: "USD" } });
  // 권한 확인은 사용자 토큰 + anon 키로
  assert.equal(calls[0].url, "https://proj.supabase.co/rest/v1/rpc/is_super_admin");
  const h0 = calls[0].init?.headers as Record<string, string>;
  assert.equal(h0.Authorization, `Bearer ${TOKEN}`);
  assert.equal(h0.apikey, "sb_publishable_ANON");
  assert.equal(calls[1].url, HIKERAPI_BALANCE_ENDPOINT);
  assert.equal((calls[1].init?.headers as Record<string, string>)["x-access-key"], HIKER_KEY);
  assert.ok(!text.includes(HIKER_KEY));
  assert.ok(lines.every((l) => !l.includes(HIKER_KEY) && !l.includes(TOKEN)));
});

test("토큰 없음 401 AUTH_REQUIRED, 잘못된 토큰(PostgREST 401)도 401, 관리자 아님 403, 세 경우 모두 HikerAPI 호출 없음", async () => {
  const a = setup([isAdmin(true)]);
  const r1 = await handleAdmin(req(undefined, null), a.d);
  assert.equal(r1.status, 401);
  assert.equal(await errorCode(r1), "AUTH_REQUIRED");
  assert.equal(a.calls.length, 0);

  const b = setup([isAdmin({ message: "JWT expired" }, 401)]);
  assert.equal((await handleAdmin(req(), b.d)).status, 401);

  const c = setup([isAdmin(false)]);
  const r3 = await handleAdmin(req(), c.d);
  assert.equal(r3.status, 403);
  assert.equal(await errorCode(r3), "FORBIDDEN");
  assert.equal(c.calls.filter((x) => x.url.includes("hikerapi")).length, 0);
});

test("잘못된 action·본문·메서드는 400, OPTIONS는 CORS", async () => {
  const { d } = setup([]);
  assert.equal((await handleAdmin(req({ action: "drop_tables" }), d)).status, 400);
  assert.equal((await handleAdmin(new Request("http://x/admin", { method: "POST", body: "{" }), d)).status, 400);
  assert.equal((await handleAdmin(new Request("http://x/admin", { method: "GET" }), d)).status, 400);
  const opt = await handleAdmin(new Request("http://x/admin", { method: "OPTIONS" }), d);
  assert.equal(opt.status, 200);
  assert.match(opt.headers.get("access-control-allow-headers") ?? "", /authorization/);
});

test("키 없음 500 CONFIG_MISSING, HikerAPI 오류·모양 이상·네트워크 실패는 502 (키·토큰은 로그에 없음)", async () => {
  const noKey = setup([isAdmin(true)], { hikerapiKey: undefined });
  const r0 = await handleAdmin(req(), noKey.d);
  assert.equal(r0.status, 500);
  assert.equal(await errorCode(r0), "CONFIG_MISSING");

  const down = setup([isAdmin(true), balance({ detail: "x" }, 503)]);
  assert.equal((await handleAdmin(req(), down.d)).status, 502);

  // 리다이렉트는 따라가지 않고 실패로 처리한다
  const redirect = setup([isAdmin(true), [/hikerapi/, () => new Response(null, { status: 302, headers: { location: "https://evil.example/" } })]]);
  assert.equal((await handleAdmin(req(), redirect.d)).status, 502);
  assert.equal(redirect.calls.at(-1)?.init?.redirect, "manual");
  assert.equal(redirect.calls.length, 2);

  const shape = setup([isAdmin(true), balance({ requests: -1 })]);
  assert.equal((await handleAdmin(req(), shape.d)).status, 502);

  const net = setup([isAdmin(true), [/hikerapi/, () => Promise.reject(new Error(`connect failed key=${HIKER_KEY}`))]]);
  assert.equal((await handleAdmin(req(), net.d)).status, 502);
  assert.ok(net.lines.some((l) => l.startsWith("[admin] hikerapi_balance=error")));
  assert.ok(net.lines.every((l) => !l.includes(HIKER_KEY)));

  const roleDown = setup([isAdmin({}, 500)]);
  assert.equal((await handleAdmin(req(), roleDown.d)).status, 502);
});

test("parseHikerBalance: requests는 0 이상 정수, amount·currency는 없으면 null", () => {
  assert.deepEqual(parseHikerBalance({ requests: 0, amount: 0, currency: "USD", rate: 1 }), { requests: 0, amount: 0, currency: "USD" });
  assert.deepEqual(parseHikerBalance({ requests: 5 }), { requests: 5, amount: null, currency: null });
  assert.equal(parseHikerBalance({ requests: 1.5 }), null);
  assert.equal(parseHikerBalance(null), null);
  assert.equal(parseHikerBalance({ requests: 3, currency: "<script>" })?.currency, null);
});
