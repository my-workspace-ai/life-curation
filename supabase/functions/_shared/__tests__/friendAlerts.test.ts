import assert from "node:assert/strict";
import { test } from "node:test";
import { EXPO_PROJECT, EXPO_RECEIPTS_ENDPOINT, EXPO_SEND_ENDPOINT, foreignTokens, handleFriendAlerts, MAX_PREPARE, MAX_SEND_REQUESTS, pushMessage } from "../../friend-alerts/handler.ts";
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
    friend_alert_prepare: () => j(null),
    friend_alert_ran: () => j(undefined, 204),
    friend_alert_compare: () => j(true),
    friend_alert_finish: () => j(undefined, 204),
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
      supabaseUrl: BASE, serviceRoleKey: "service-key", secret: SECRET, log: (l) => logs.push(l), sleep: async () => {}, ...deps,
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
  // 같은 묶음에서 다른 메시지가 통과했으므로 잘못된 토큰으로 판정해 지운다
  assert.deepEqual(byId, { i0: "sent", i1: "sent", i2: "sent", i3: "gone", i4: "sent" });
});

test("거절 응답의 프로젝트별 토큰으로 한 번에 나누고 다른 프로젝트의 토큰을 지운다", async () => {
  const bad = (m: any) => Number(/device(\d+)x/.exec(m.to)![1]) % 3 === 0;
  const s = setup({
    friend_alert_claim: once(items(100)),
    send: (body: any[]) => body.some(bad)
      ? new Response(JSON.stringify({ errors: [{ code: "PUSH_TOO_MANY_EXPERIENCE_IDS", details: {
          [EXPO_PROJECT]: body.filter((m) => !bad(m)).map((m) => m.to), "@other/a": body.filter(bad).slice(0, 5).map((m) => m.to), "@other/b": body.filter(bad).slice(5).map((m) => m.to),
        } }] }), { status: 400 })
      : new Response(JSON.stringify({ data: body.map((_, i) => ({ status: "ok", id: `t${i}` })) })),
  });
  await s.run();
  assert.equal(s.calls.filter((c) => c.url === EXPO_SEND_ENDPOINT).length, 2);
  const status = s.results().map((r: any) => r.status);
  assert.deepEqual([status.filter((x) => x === "gone").length, status.filter((x) => x === "sent").length, status.length], [34, 66, 100]);
});

test("프로젝트별 토큰을 확인할 수 없으면 지우지 않고 나눠 보낸다", () => {
  const err = (details: unknown, code = "PUSH_TOO_MANY_EXPERIENCE_IDS") => ({ errors: [{ code, details }] });
  assert.deepEqual([...foreignTokens(err({ [EXPO_PROJECT]: ["a", "b"], "@x/y": ["c", "a"] }), EXPO_PROJECT)], ["c"]);
  assert.deepEqual([...foreignTokens(err({ [EXPO_PROJECT]: "a", "@x/y": "c" }), EXPO_PROJECT)], ["c"]);
  for (const body of [null, "x", [], {}, { errors: {} }, { errors: [null] }, err(null), err(["a"]), err({ "@x/y": ["a"] }), err({ [EXPO_PROJECT]: [1], "@x/y": ["a"] }),
    err({ [EXPO_PROJECT]: [], "@x/y": ["a"] }), err({ [EXPO_PROJECT]: ["a"], "@x/y": { c: 1 } }), err({ [EXPO_PROJECT]: ["a"], "@x/y": ["c"] }, "OTHER")]) {
    assert.equal(foreignTokens(body, EXPO_PROJECT).size, 0);
  }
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
  const s = setup({ friend_alert_prepare: () => { n += 1; return new Response('"u"'); }, friend_alert_claim: () => new Response("[]") });
  await s.run();
  // 동시에 실행하는 만큼 조금 넘을 수 있다
  assert.ok(n >= MAX_PREPARE && n < MAX_PREPARE + 4);
  let clock = 0;
  n = 0;
  const slow = setup({ friend_alert_prepare: () => { n += 1; clock += 15_000; return new Response('"u"'); }, friend_alert_claim: () => new Response("[]") }, { nowMs: () => clock });
  await slow.run();
  assert.ok(n >= 3 && n <= 4);
});

test("한 회원의 비교가 멈추거나 실패해도 다음 회원을 비교하고 발송한다", async () => {
  const users = ["u1", "u2", "u3"];
  const compared: string[] = [];
  const s = setup({
    friend_alert_prepare: () => new Response(JSON.stringify(users.shift() ?? null)),
    friend_alert_compare: (b) => { compared.push(b.p_user); return b.p_user === "u1" ? new Response("{}", { status: 500 }) : new Response("true"); },
  });
  assert.deepEqual(await (await s.run()).json(), { ok: false });
  assert.deepEqual(compared.sort(), ["u1", "u2", "u3"]);
  assert.deepEqual(s.calls.filter((c) => c.url.endsWith("friend_alert_finish")).map((c) => c.body), [{ p_user: "u1", p_ok: false }]);
  assert.equal(s.results()[0].status, "sent");
});

test("나눠 보내는 조각마다 결과를 남기고 요청 수와 전체 마감을 지킨다", async () => {
  const bad = (m: any) => Number(/device(\d+)x/.exec(m.to)![1]) % 2 === 1;
  const route = (body: any[]) => body.length > 1 && body.some(bad) ? new Response("{}", { status: 400 }) : body.some(bad) ? new Response("{}", { status: 400 }) : new Response(JSON.stringify({ data: body.map(() => ({ status: "ok", id: "t" })) }));
  const s = setup({ friend_alert_claim: once(items(100)), send: route });
  await s.run();
  const sends = s.calls.filter((c) => c.url === EXPO_SEND_ENDPOINT).length;
  assert.equal(sends, MAX_SEND_REQUESTS);
  const status = s.results().map((r: any) => r.status);
  assert.equal(status.length, 100);
  assert.ok(status.includes("sent") && status.includes("gone") && status.includes("retry"));
  // 첫 결과는 마지막 발송보다 먼저 기록한다
  const first = s.calls.findIndex((c) => c.url.endsWith("friend_alert_result"));
  assert.ok(first < s.calls.map((c) => c.url).lastIndexOf(EXPO_SEND_ENDPOINT));

  let clock = 0;
  const late = setup({ friend_alert_claim: once(items(100)), send: (b) => { clock += 14_000; return route(b); } }, { nowMs: () => clock });
  await late.run();
  assert.ok(clock <= 100_000);
  assert.equal(late.results().length, 100);
});

test("모든 발송이 거절되면 토큰을 지우지 않는다", async () => {
  const s = setup({ friend_alert_claim: once(items(3)), send: () => new Response("{}", { status: 400 }) });
  await s.run();
  assert.deepEqual(s.results().map((r: any) => r.status), ["failed", "failed", "failed"]);
});

test("결과 기록은 다시 시도하고 끝내 실패하면 더 가져가지 않는다", async () => {
  let n = 0;
  const flaky = setup({ friend_alert_result: () => { n += 1; return new Response("", { status: n < 3 ? 500 : 200 }); } });
  assert.deepEqual(await (await flaky.run()).json(), { ok: true });
  assert.equal(n, 3);
  let claims = 0;
  const dead = setup({ friend_alert_claim: () => { claims += 1; return new Response(JSON.stringify(items(1))); }, friend_alert_result: () => new Response("", { status: 500 }) });
  assert.deepEqual(await (await dead.run()).json(), { ok: false });
  assert.equal(claims, 1);
});

test("깨진 응답의 내용을 로그에 남기지 않는다", async () => {
  const s = setup({ friend_alert_claim: () => new Response('[{"token":"ExponentPushToken[SECRET]" oops') });
  await s.run();
  assert.equal(s.logs.join().includes("SECRET"), false);
  assert.equal(s.logs.join().includes("Token"), false);
});

const ranWith = (s: ReturnType<typeof setup>) => s.calls.filter((c) => c.url.endsWith("friend_alert_ran")).map((c) => c.body.p_accepted);

test("다른 프로젝트 토큰의 자격 증명 오류와 도착은 준비 상태에 영향을 주지 않는다", async () => {
  const one = [{ id: "i1", token: "ExponentPushToken[attackerattacker]", count: 1, pair_id: null }];
  for (const ticket of [{ status: "error", details: { error: "InvalidCredentials" } }, { status: "ok", id: "t" }]) {
    const s = setup({ friend_alert_claim: once(one), send: () => new Response(JSON.stringify({ data: [ticket] })) });
    await s.run();
    assert.deepEqual(ranWith(s), [true]);
    assert.equal(s.results().every((r: any) => !("reason" in r)), true);
  }
  // 이 토큰만 있는 요청이 403으로 거절되거나 영수증이 자격 증명 오류여도 같다
  const refused = setup({ friend_alert_claim: once(one), send: () => new Response("{}", { status: 403 }) });
  await refused.run();
  assert.deepEqual(ranWith(refused), [true]);
  assert.deepEqual(refused.results(), [{ id: "i1", status: "failed" }]);
  const receipt = setup({
    friend_alert_claim: () => new Response("[]"),
    friend_alert_tickets: () => new Response(JSON.stringify([{ id: "i1", ticket: "tk" }])),
    receipts: () => new Response(JSON.stringify({ data: { tk: { status: "error", details: { error: "InvalidCredentials" } } } })),
  });
  await receipt.run();
  assert.deepEqual(ranWith(receipt), [true]);
  assert.deepEqual(receipt.results(), [{ id: "i1", status: "failed" }]);
  assert.match(receipt.logs.join(), /denied=1/);
});

test("인증 확인 요청에는 회원의 티켓과 토큰이 없고 모두 거절될 때만 거절로 기록한다", async () => {
  const deny = (codes: number[]) => {
    let n = 0;
    return () => new Response('{"data":{}}', { status: codes[Math.min(n++, codes.length - 1)] });
  };
  for (const [codes, want] of [[[401], false], [[403], false], [[403, 200], true], [[401, 401, 200], true], [[500], null], [[429], null], [[401, 503], null]] as Array<[number[], boolean | null]>) {
    const s = setup({ receipts: deny(codes) });
    await s.run();
    assert.deepEqual(ranWith(s), [want], codes.join());
    const checks = s.calls.filter((c) => c.url === EXPO_RECEIPTS_ENDPOINT);
    assert.ok(checks.length <= 3 && checks.every((c) => JSON.stringify(c.body) === '{"ids":["00000000-0000-0000-0000-000000000000"]}'));
    // 기록한 뒤에 발송한다
    const order = s.calls.map((c) => c.url);
    assert.ok(order.findIndex((u) => u.endsWith("friend_alert_ran")) < order.indexOf(EXPO_SEND_ENDPOINT));
  }
  const down = setup({ receipts: () => { throw new Error("net"); } });
  await down.run();
  assert.deepEqual(ranWith(down), [null]);
  assert.equal(down.results()[0].status, "sent");
});

test("비교할 회원을 고르지 못하면 실행 기록을 남기지 않고 일부만 실패하면 남긴다", async () => {
  const none = setup({ friend_alert_prepare: () => new Response("", { status: 500 }) });
  await none.run();
  assert.deepEqual(ranWith(none), []);
  let n = 0;
  const some = setup({ friend_alert_prepare: () => (n++ === 0 ? new Response("", { status: 500 }) : new Response("null")) });
  await some.run();
  assert.deepEqual(ranWith(some), [true]);
  // 기록하지 못해도 발송한다
  const lost = setup({ friend_alert_ran: () => new Response("", { status: 500 }) });
  assert.deepEqual(await (await lost.run()).json(), { ok: false });
  assert.equal(lost.results()[0].status, "sent");
});
