// 요청 본문을 상한까지만 읽는 함수와 friend-invite·polls 적용 (API 문서 "문장 추천과 투표", "초대 페이지 조회")
import assert from "node:assert/strict";
import { test } from "node:test";
import { handleFriendInvite, BODY_MAX_BYTES as INVITE_MAX } from "../../friend-invite/handler.ts";
import { handlePolls, BODY_MAX_BYTES as POLLS_MAX } from "../../polls/handler.ts";
import { ADMIN_BODY_MAX_BYTES, handleAdmin } from "../../admin/handler.ts";
import { ANALYZE_BODY_MAX_BYTES, handleAnalyze } from "../../analyze/handler.ts";
import { SAVE_LIMITS } from "../posts.ts";
import { PLACES_BODY_MAX_BYTES, handlePlaces } from "../../places/handler.ts";
import { readBodyText } from "../body.ts";
import { fakeFetch, jsonResponse } from "./fake-fetch.ts";

/** content-length 없이 조각으로 보내는 요청. pulled는 실제로 꺼낸 조각 수 */
function streamed(chunks: Uint8Array[] | (() => Uint8Array), headers: Record<string, string> = {}) {
  const state = { pulled: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      const next = typeof chunks === "function" ? chunks() : chunks[state.pulled];
      if (next === undefined) return c.close();
      state.pulled++;
      c.enqueue(next);
    },
    cancel() { state.cancelled = true; },
  }, { highWaterMark: 0 });
  const req = new Request("http://x/f", { method: "POST", headers, body, duplex: "half" } as RequestInit);
  assert.equal(req.headers.get("content-length"), headers["content-length"] ?? null);
  return { req, state };
}
const bytes = (s: string) => new TextEncoder().encode(s);

test("readBodyText: 상한까지 읽고 한 바이트라도 넘으면 null", async () => {
  assert.equal(await readBodyText(streamed([bytes("a".repeat(8)), bytes("b".repeat(8))]).req, 16), "a".repeat(8) + "b".repeat(8));
  assert.equal(await readBodyText(streamed([bytes("a".repeat(17))]).req, 16), null);
  assert.equal(await readBodyText(new Request("http://x", { method: "POST" }), 16), "");
  // 글자 수가 아니라 바이트 수로 센다
  assert.equal(await readBodyText(streamed([bytes("가나다라마")]).req, 15), "가나다라마");
  assert.equal(await readBodyText(streamed([bytes("가나다라마")]).req, 14), null);
});

test("readBodyText: 조각 경계에서 나뉜 글자를 그대로 읽는다", async () => {
  const all = bytes('{"t":"성수동 🍜 카페"}');
  for (let size = 1; size <= 4; size++) {
    const parts: Uint8Array[] = [];
    for (let i = 0; i < all.length; i += size) parts.push(all.slice(i, i + size));
    assert.equal(await readBodyText(streamed(parts).req, all.length), '{"t":"성수동 🍜 카페"}');
  }
});

test("readBodyText: 끝나지 않는 본문은 상한을 넘자마자 중단하고 content-length만 커도 읽지 않는다", async () => {
  const endless = streamed(() => new Uint8Array(1024));
  assert.equal(await readBodyText(endless.req, 4096), null);
  assert.equal(endless.state.pulled, 5);
  assert.equal(endless.state.cancelled, true);
  const declared = streamed(() => new Uint8Array(1), { "content-length": "999999" });
  assert.equal(await readBodyText(declared.req, 4096), null);
  assert.equal(declared.state.pulled, 0);
  // 작다고 적어도 실제로 읽은 바이트로 판단한다
  assert.equal(await readBodyText(streamed(() => new Uint8Array(1024), { "content-length": "1" }).req, 4096), null);
});

for (const [name, max, call] of [
  ["friend-invite", INVITE_MAX, (req: Request) => handleFriendInvite(req, { fetch: async () => { throw new Error("부르지 않음"); }, supabaseUrl: "https://x.supabase.co", serviceRoleKey: "k", webBaseUrl: "https://poll.example.dev", ipSalt: "s", log: () => {} })],
  ["polls", POLLS_MAX, (req: Request) => handlePolls(req, { fetch: async () => { throw new Error("부르지 않음"); }, supabaseUrl: "https://x.supabase.co", log: () => {} })],
] as const) {
  test(`${name}: content-length 없이 끝나지 않는 본문은 상한까지만 읽고 400`, async () => {
    const { req, state } = streamed(() => { if (state.pulled > 1000) throw new Error("너무 많이 읽음"); return new Uint8Array(512).fill(97); });
    const res = await call(req);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.message, "요청이 너무 큽니다");
    assert.ok(state.pulled <= max / 512 + 1, `${state.pulled}조각`);
    assert.equal(state.cancelled, true);
  });
  test(`${name}: 읽다가 끊긴 본문은 400`, async () => {
    const { req } = streamed(() => { throw new Error("끊김"); });
    assert.equal((await call(req)).status, 400);
  });
}

test("analyze: 8KB를 넘으면 나머지를 읽지 않고 400, 나머지 오류 문구는 그대로", async () => {
  const call = async (r: Request) => {
    const f = fakeFetch([]);
    const res = await handleAnalyze(r, { fetch: f.fetch, anthropicApiKey: "a", youtubeApiKey: "y", hikerapiKey: "h", log: () => {} });
    assert.equal(f.calls.length, 0);
    return [res.status, (await res.json()).error] as const;
  };
  const big = streamed(() => new Uint8Array(4096).fill(32));
  assert.deepEqual((await call(big.req))[1].code, "BAD_REQUEST");
  assert.ok(big.state.pulled <= ANALYZE_BODY_MAX_BYTES / 4096 + 1 && big.state.cancelled, String(big.state.pulled));
  assert.equal((await call(streamed([bytes("{}")], { "content-length": "9000000" }).req))[0], 400);
  const exact = bytes(JSON.stringify({ url: "https://example.com/" + "a".repeat(ANALYZE_BODY_MAX_BYTES - 30) }));
  assert.equal(exact.byteLength, ANALYZE_BODY_MAX_BYTES);
  assert.equal((await call(streamed([exact]).req))[1].code, "UNSUPPORTED_URL");
  assert.equal((await call(streamed([exact, bytes(" ")]).req))[1].code, "BAD_REQUEST");
  assert.equal((await call(streamed([bytes("  ")]).req))[1].message, "요청 body가 비어 있습니다");
  assert.equal((await call(streamed([bytes("{bad")]).req))[1].message, "요청 body가 올바른 JSON이 아닙니다");
  assert.equal((await call(streamed([bytes("{}")]).req))[1].message, "url 필드가 필요합니다");
});

test("admin: 1KB를 넘으면 400", async () => {
  const call = async (r: Request) => (await handleAdmin(r, { fetch: fakeFetch([]).fetch, supabaseUrl: "https://x.supabase.co", supabaseAnonKey: "A", hikerapiKey: "h", log: () => {} } as never)).status;
  const big = streamed(() => new Uint8Array(256).fill(32));
  assert.equal(await call(big.req), 400);
  assert.ok(big.state.pulled <= ADMIN_BODY_MAX_BYTES / 256 + 1 && big.state.cancelled);
  assert.equal(await call(streamed([bytes(JSON.stringify({ action: "hikerapi_balance" }).padEnd(ADMIN_BODY_MAX_BYTES))]).req), 401); // 로그인 확인까지 간다
});

test("places: 16KB를 넘으면 400, 가장 큰 정상 본문은 받는다", async () => {
  const uid = "aaaaaaaa-1111-4111-8111-111111111111";
  const call = async (r: Request) => {
    const f = fakeFetch([[/\/auth\/v1\/user/, () => jsonResponse({ id: uid })], [/rpc\/add_place/, () => jsonResponse({ code: "P0002", message: "NOT_FOUND" }, 404)]]);
    const res = await handlePlaces(r, { fetch: f.fetch, supabaseUrl: "https://x.supabase.co", supabaseAnonKey: "A", kakaoRestApiKey: "k", log: () => {} });
    return (await res.json()).error.code as string;
  };
  const b64 = (v: string) => Buffer.from(v).toString("base64url");
  const auth = { authorization: `Bearer ${b64('{"alg":"HS256"}')}.${b64(JSON.stringify({ sub: uid, role: "authenticated" }))}.c2ln` };
  const big = streamed(() => new Uint8Array(4096).fill(32), auth);
  assert.equal(await call(big.req), "BAD_REQUEST");
  assert.ok(big.state.pulled <= PLACES_BODY_MAX_BYTES / 4096 + 1 && big.state.cancelled, String(big.state.pulled));
  // 글자 수 상한을 모두 4바이트 글자로 채운 장소
  const wide = (n: number) => "\u{20000}".repeat(n);
  const body = bytes(JSON.stringify({ action: "add", postId: uid, place: {
    place_name: wide(SAVE_LIMITS.placeName), address: wide(SAVE_LIMITS.address), category: wide(SAVE_LIMITS.category), mood: wide(SAVE_LIMITS.mood),
    recommended_menu: Array(SAVE_LIMITS.menuItems).fill(wide(SAVE_LIMITS.menuItem)), lat: 37.123456789012345, lng: 127.12345678901234 } }));
  assert.ok(body.byteLength > 8 * 1024 && body.byteLength < PLACES_BODY_MAX_BYTES, String(body.byteLength));
  assert.equal(await call(streamed([body], auth).req), "NOT_FOUND"); // 본문을 받고 RPC까지 간다
});
