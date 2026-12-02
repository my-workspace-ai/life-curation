import assert from "node:assert/strict";
import { test } from "node:test";
import { EXPO_RECEIPTS_ENDPOINT, EXPO_SEND_ENDPOINT, handleFriendAlerts, MAX_PREPARE, pushMessage } from "../../friend-alerts/handler.ts";
import type { FriendAlertDeps } from "../../friend-alerts/handler.ts";

const SECRET = "s".repeat(40);
const BASE = "https://proj.supabase.co";
type Call = { url: string; body: any; headers: Record<string, string> };

function setup(over: Partial<Record<string, (body: any) => Response | Promise<Response>>> = {}, deps: Partial<FriendAlertDeps> = {}) {
  const calls: Call[] = [];
  const logs: string[] = [];
  const j = (v: unknown, status = 200) => new Response(v === undefined ? null : JSON.stringify(v), { status });
  const queue = [[{ id: "i1", token: "ExponentPushToken[aaaaaaaaaa]", count: 2, pair_id: "p1" }]];
  const routes: Record<string, (body: any) => Response | Promise<Response>> = {
    friend_alert_prepare: () => j(false),
    friend_alert_claim: () => j(queue.shift() ?? []),
    friend_alert_tickets: () => j([]),
    friend_alert_result: () => j(undefined, 204),
    send: (body) => j({ data: body.map((_: unknown, i: number) => ({ status: "ok", id: `t${i}` })) }),
    receipts: () => j({ data: {} }),
    ...over,
  };
  const run = (headers: Record<string, string> = { "x-friend-alert-secret": SECRET }, method = "POST") =>
    handleFriendAlerts(new Request("https://x.test/", { method, headers }), {
      fetch: async (url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        calls.push({ url, body, headers: init?.headers as Record<string, string> });
        const key = url === EXPO_SEND_ENDPOINT ? "send" : url === EXPO_RECEIPTS_ENDPOINT ? "receipts" : url.split("/rpc/")[1];
        return await routes[key](body);
      },
      supabaseUrl: BASE, serviceRoleKey: "service-key", secret: SECRET, log: (l) => logs.push(l), ...deps,
    });
  const results = () => calls.filter((c) => c.url.endsWith("friend_alert_result")).flatMap((c) => c.body.p_results);
  return { run, calls, logs, results, j };
}
const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `i${i}`, token: `ExponentPushToken[device${i}xxxxx]`, count: 1, pair_id: null }));
const once = (v: unknown[]) => {
  let done = false;
  return () => {
    const out = done ? [] : v;
    done = true;
    return new Response(JSON.stringify(out));
  };
};

test("시크릿이 없거나 짧거나 다르면 404, 외부 호출 없음", async () => {
  for (const [deps, headers, method] of [
    [{ secret: undefined }, undefined, "POST"],
    [{ secret: "short" }, { "x-friend-alert-secret": "short" }, "POST"],
    [{}, {}, "POST"],
    [{}, { "x-friend-alert-secret": SECRET + "x" }, "POST"],
    [{}, { Authorization: `Bearer ${SECRET}` }, "POST"],
    [{ serviceRoleKey: undefined }, undefined, "POST"],
    [{ supabaseUrl: undefined }, undefined, "POST"],
    [{}, undefined, "GET"],
  ] as Array<[Partial<FriendAlertDeps>, Record<string, string> | undefined, string]>) {
    const s = setup({}, deps);
    const res = await s.run(headers, method);
    assert.equal(res.status, 404);
    assert.equal(s.calls.length, 0);
  }
});

test("보내고 티켓을 기록한다. Expo에는 service_role 키를 보내지 않는다", async () => {
  const s = setup({}, { expoAccessToken: "expo-token" });
  assert.deepEqual(await (await s.run()).json(), { ok: true });
  assert.deepEqual(s.results(), [{ id: "i1", status: "sent", ticket: "t0" }]);
  const send = s.calls.find((c) => c.url === EXPO_SEND_ENDPOINT)!;
  assert.equal(send.headers.Authorization, "Bearer expo-token");
  assert.equal(JSON.stringify(send).includes("service-key"), false);
  assert.equal(s.logs.join().includes("PushToken"), false);
});

test("문구는 수만, 링크는 친구 화면만", () => {
  const m = pushMessage({ id: "i", token: "t", count: 3, pairId: "p" });
  assert.match(String(m.body), /3곳/);
  assert.deepEqual(m.data, { url: "lifecuration://friends/p" });
  assert.deepEqual(pushMessage({ id: "i", token: "t", count: 3, pairId: null }).data, { url: "lifecuration://friends" });
  assert.deepEqual(Object.keys(m).sort(), ["body", "collapseId", "data", "title", "to", "ttl"]);
});

test("부분 실패: 기기별로 결과가 다르다", async () => {
  const s = setup({
    friend_alert_claim: once(items(4)),
    send: () => new Response(JSON.stringify({ data: [
      { status: "ok", id: "t" },
      { status: "error", details: { error: "DeviceNotRegistered" } },
      { status: "error", details: { error: "MessageRateExceeded" } },
      { status: "error", details: { error: "InvalidCredentials" } },
    ] })),
  });
  await s.run();
  assert.deepEqual(s.results().map((r: any) => r.status), ["sent", "gone", "retry", "failed"]);
});

test("429·5xx·네트워크 오류는 다시 보낼 것으로 남기고 이번 실행을 끝낸다", async () => {
  for (const send of [() => new Response("", { status: 429 }), () => new Response("", { status: 503 }), () => { throw new Error("net"); }]) {
    let claims = 0;
    const s = setup({ friend_alert_claim: () => { claims += 1; return new Response(JSON.stringify(items(2))); }, send });
    await s.run();
    assert.deepEqual(s.results().map((r: any) => r.status), ["retry", "retry"]);
    assert.equal(claims, 1);
  }
});

test("다른 프로젝트의 토큰이 섞여 거절되면 나눠 보내 나머지를 살린다", async () => {
  const s = setup({
    friend_alert_claim: once(items(5)),
    send: (body: any[]) => body.some((m) => m.to.includes("device3"))
      ? new Response(JSON.stringify({ errors: [{ code: "PUSH_TOO_MANY_EXPERIENCE_IDS" }] }), { status: 400 })
      : new Response(JSON.stringify({ data: body.map(() => ({ status: "ok", id: "t" })) })),
  });
  await s.run();
  const byId = Object.fromEntries(s.results().map((r: any) => [r.id, r.status]));
  assert.deepEqual(byId, { i0: "sent", i1: "sent", i2: "sent", i3: "failed", i4: "sent" });
});

test("인증 거절과 티켓 수가 다른 응답은 다시 보내지 않는다", async () => {
  for (const send of [() => new Response("", { status: 401 }), () => new Response(JSON.stringify({ data: [] })), () => new Response("<html>")]) {
    const s = setup({ friend_alert_claim: once(items(3)), send });
    await s.run();
    assert.deepEqual(s.results().map((r: any) => r.status), ["failed", "failed", "failed"]);
    assert.equal(s.calls.filter((c) => c.url === EXPO_SEND_ENDPOINT).length, 1);
  }
});

test("100개를 넘으면 나눠 보낸다", async () => {
  const s = setup({ friend_alert_claim: once(items(104)) });
  await s.run();
  assert.deepEqual(s.calls.filter((c) => c.url === EXPO_SEND_ENDPOINT).map((c) => c.body.length), [100, 4]);
});

test("영수증: 전달·토큰 정리·실패, 아직 없으면 그대로", async () => {
  const s = setup({
    friend_alert_claim: () => new Response("[]"),
    friend_alert_tickets: () => new Response(JSON.stringify(["a", "b", "c", "d"].map((t) => ({ id: `i${t}`, ticket: t })))),
    receipts: () => new Response(JSON.stringify({ data: { a: { status: "ok" }, b: { status: "error", details: { error: "DeviceNotRegistered" } }, c: { status: "error", details: { error: "MessageRateExceeded" } } } })),
  });
  await s.run();
  assert.deepEqual(s.results(), [{ id: "ia", status: "done" }, { id: "ib", status: "gone" }, { id: "ic", status: "failed" }]);
});

test("영수증·비교가 실패해도 발송한다", async () => {
  const s = setup({ friend_alert_tickets: () => new Response("", { status: 500 }), friend_alert_prepare: () => new Response("", { status: 500 }) });
  assert.deepEqual(await (await s.run()).json(), { ok: false });
  assert.equal(s.results()[0].status, "sent");
});

test("마이그레이션 전이면 보내지 않고 조용히 끝난다", async () => {
  const s = setup({ friend_alert_tickets: () => new Response("", { status: 404 }), friend_alert_prepare: () => new Response("", { status: 404 }), friend_alert_claim: () => new Response("", { status: 404 }) });
  assert.equal((await s.run()).status, 200);
  assert.equal(s.calls.some((c) => c.url.startsWith("https://exp.host")), false);
});

test("비교는 회원마다 한 번씩, 상한과 시간 안에서", async () => {
  let n = 0;
  const s = setup({ friend_alert_prepare: () => { n += 1; return new Response("true"); }, friend_alert_claim: () => new Response("[]") });
  await s.run();
  assert.equal(n, MAX_PREPARE);
  let clock = 0;
  n = 0;
  const slow = setup({ friend_alert_prepare: () => { n += 1; clock += 15_000; return new Response("true"); }, friend_alert_claim: () => new Response("[]") }, { nowMs: () => clock });
  await slow.run();
  assert.equal(n, 3);
});
