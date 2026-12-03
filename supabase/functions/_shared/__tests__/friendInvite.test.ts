import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { handleFriendInvite, toPublicInvite, type FriendInviteDeps } from "../../friend-invite/handler.ts";

const WEB = "https://poll.example.dev";
const CODE = "0A1B2C3D4E5F6G7H";
const PLACE = { position: 0, place_name: "어니언", area: "서울 성동구", category: "카페", naver_map_url: "https://map.naver.com/p/search/x", kakao_map_url: "https://map.kakao.com/link/map/x" };
const RAW = { nickname: "성수탐험가", places: [PLACE] };

function setup(over: Partial<FriendInviteDeps> = {}, rpc: () => Response = () => new Response(JSON.stringify(RAW))) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const logs: string[] = [];
  const quota: unknown[] = [];
  const deps: FriendInviteDeps = {
    fetch: async (url, init) => { calls.push({ url, init: init ?? {} }); return rpc(); },
    supabaseUrl: "https://x.supabase.co", serviceRoleKey: "eyJ.secret", webBaseUrl: WEB, ipSalt: "salt",
    store: { consumeQuota: async (r: unknown) => { quota.push(r); return 0; } } as never,
    log: (l) => logs.push(l), ...over,
  };
  const call = (body: unknown, headers: Record<string, string> = { origin: WEB, "cf-connecting-ip": "203.0.113.7" }, method = "POST") =>
    handleFriendInvite(new Request("https://x/functions/v1/friend-invite", { method, headers, ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}) }), deps);
  return { call, calls, logs, quota };
}

test("코드로 이름과 장소를 읽고 정한 값만 응답한다", async () => {
  const s = setup({}, () => new Response(JSON.stringify({ ...RAW, inviter_id: "u", places: [{ ...PLACE, place_id: "p", lat: 1, address: "도로명 1" }, { ...PLACE, naver_map_url: "javascript:1" }] })));
  const res = await s.call({ code: "0a1b-2c3d-4e5f-6g7h" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), WEB);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const { position: _p, ...shown } = PLACE;
  assert.deepEqual(await res.json(), { ok: true, nickname: "성수탐험가", places: [shown] });
  assert.equal(s.calls[0].url, "https://x.supabase.co/rest/v1/rpc/friend_public_invite");
  assert.deepEqual(JSON.parse(String(s.calls[0].init.body)), { p_code: CODE });
  assert.match(JSON.stringify(s.quota), /invite-view:ip:[0-9a-f]{32}:h:/);
  assert.ok(!JSON.stringify(s.quota).includes("203.0.113.7"));
});

test("쓸 수 없는 초대, 장소 없는 초대, 형식이 다른 코드는 응답이 같다", async () => {
  const texts = [];
  for (const [rpc, body] of [["null", { code: CODE }], [JSON.stringify({ nickname: "가", places: [] }), { code: CODE }], ["{}", { code: "x" }], ["{}", {}], ["{}", []], ["{}", { code: `${CODE}'` }]] as const) {
    const res = await setup({}, () => new Response(rpc)).call(body);
    texts.push(`${res.status} ${await res.text()}`);
  }
  assert.equal(new Set(texts).size, 1);
  assert.match(texts[0], /^404 .*NOT_FOUND/);
});

test("호출 제한과 카운터 장애", async () => {
  const limited = setup({ store: { consumeQuota: async () => 1 } as never });
  const res = await limited.call({ code: CODE });
  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get("retry-after")) > 0);
  assert.equal(limited.calls.length, 0);
  const down = setup({ store: { consumeQuota: async () => { throw new Error("eyJ.secret down"); } } as never });
  assert.equal((await down.call({ code: CODE })).status, 200);
  assert.ok(!down.logs.join().includes("eyJ.secret"));
});

test("다른 출처, 잘못된 요청, 설정 없음을 거절한다", async () => {
  const s = setup();
  const evil = await s.call({ code: CODE }, { origin: "https://evil.example" });
  assert.equal(evil.status, 403);
  assert.equal(evil.headers.get("access-control-allow-origin"), null);
  assert.equal((await s.call("", {}, "GET")).status, 400);
  assert.equal((await s.call("{")).status, 400);
  assert.equal((await s.call({ code: "a".repeat(2000) })).status, 400);
  assert.equal((await s.call("", { origin: WEB }, "OPTIONS")).status, 204);
  assert.equal(s.calls.length, 0);
  for (const over of [{ ipSalt: undefined }, { webBaseUrl: undefined }, { serviceRoleKey: undefined }, { supabaseUrl: undefined }]) assert.equal((await setup(over).call({ code: CODE }, {})).status, 500);
});

test("로그에 코드·이름·장소·키가 남지 않는다", async () => {
  for (const rpc of [() => new Response(JSON.stringify({ code: "PGRST202", message: `${CODE} eyJ.secret 성수탐험가` }), { status: 404 }), () => new Response("깨짐"), () => { throw new Error(`${CODE} eyJ.secret`); }, () => new Response(JSON.stringify(RAW))]) {
    const s = setup({}, rpc);
    await s.call({ code: CODE });
    assert.ok(!/0A1B|eyJ|성수|어니언|203\.0/.test(s.logs.join("\n")), s.logs.join("\n"));
  }
  assert.equal((await setup({}, () => new Response("{}", { status: 500 })).call({ code: CODE })).status, 503);
});

test("장소는 다섯 곳까지", () => {
  assert.equal(toPublicInvite({ nickname: "가", places: Array(9).fill(PLACE) })?.places.length, 5);
});

test("배포 설정: 게이트웨이 JWT 검증을 끈다", () => {
  assert.match(readFileSync(new URL("../../../config.toml", import.meta.url), "utf8"), /\[functions\.friend-invite\]\n(#.*\n)*verify_jwt = false/);
});
