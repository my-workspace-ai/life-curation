// 독립 재검증 지적(날짜·제목 지역·준비 상태·동점 지역)을 재현하는 테스트
import { test } from "node:test";
import assert from "node:assert/strict";
import { handlePolls } from "../../polls/handler.ts";
import type { PollsDeps } from "../../polls/handler.ts";
import * as prompt from "../pollPrompt.ts";
import * as reco from "../pollRecommend.ts";
import type { Center, SavedRow } from "../pollRecommend.ts";
import { fakeFetch, claudeResponse, jsonResponse } from "./fake-fetch.ts";
import type { Route } from "./fake-fetch.ts";
import { fakeStore } from "./fake-store.ts";

const { mentionsDate, resolveDay } = prompt;
const NOW = new Date("2026-12-02T01:00:00Z"); // 수요일
const UID = "11111111-2222-4333-8444-555555555555";
const PID = "aaaaaaaa-2222-4333-8444-555555555555";
const RID = "cccccccc-2222-4333-8444-555555555555";
const VOTER = "bbbbbbbb-2222-4333-8444-555555555555";
const TOK = "0123456789abcdef0123456789abcdef";
const b64 = (s: string) => Buffer.from(s).toString("base64url");
const jwt = (sub: string) => `${b64('{"alg":"HS256"}')}.${b64(JSON.stringify({ sub, role: "authenticated" }))}.c2ln`;
const READY: Route = [/rpc\/polls_ready/, () => jsonResponse(true)];

function setup(routes: Route[], over: Partial<PollsDeps> = {}, uid = UID) {
  const f = fakeFetch([[/\/auth\/v1\/user$/, () => jsonResponse({ id: uid })], ...routes, READY]);
  const store = fakeStore();
  const deps: PollsDeps = {
    fetch: f.fetch, supabaseUrl: "https://proj.supabase.co", supabaseAnonKey: "ANON", serviceRoleKey: "sb_secret_x", kakaoRestApiKey: "KAKAO",
    anthropicApiKey: "CLAUDE", webBaseUrl: "https://poll.example.dev/", ipSalt: "salt", store, now: () => NOW, log: () => {}, ...over,
  };
  const call = (body: unknown, token: string | null = jwt(uid)) =>
    handlePolls(new Request("http://x/polls", { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }), deps);
  return { call, f, store, deps };
}
const row = (o: Partial<SavedRow> = {}): SavedRow => ({
  id: "p1", place_name: "파스타집", address: "서울 성동구 성수동1가 1", category: "양식", recommended_menu: [], lat: null, lng: null,
  created_at: "2026-11-10T00:00:00Z", ends_on: null, origin: "ai", ...o,
});

// ---- 날짜
test("지난 표현은 앞으로의 날짜로 잡지 않고, 함께 적힌 앞으로의 날짜는 쓴다", () => {
  const cases: Array<[string, string, string | null]> = [
    ["weekend", "지난 주말에 갔던 성수", null],
    ["weekend", "저번 주말 성수", null],
    ["sat", "지난 주말에 못 가서 이번 토요일", "2026-12-05"],
    ["sat", "지난주에 못 가서 이번 토요일", "2026-12-05"],
    ["sat", "지난 토요일", null],
    ["sat", "지난주 토요일에 갔던 데", null],
    ["sat", "지난 토요일 말고 이번 일요일", null],
    ["sun", "지난 토요일 말고 이번 일요일", "2026-12-06"],
    ["weekend", "작년에 못 간 성수 이번 주말", "2026-12-05"],
    ["12-25", "작년 크리스마스", null],
    ["12-25", "재작년 크리스마스에 갔던 카페", null],
    ["2026-12-25", "지난해 크리스마스", null],
    ["12-25", "크리스마스", "2026-12-25"],
    ["12-24", "크리스마스 이브에", "2026-12-24"],
    ["12-25", "크리스마스 이브에", null],
    ["12-24", "작년 12월 24일", null],
    ["12-24", "지난 12월 24일", null],
    ["tomorrow", "어제 못 가서 내일", "2026-12-03"],
  ];
  for (const [code, text, want] of cases) assert.equal(resolveDay(code, NOW, text), want, `${text} / ${code}`);
});

test("내후년·다다음 주·N주 뒤·다음 달이 코드와 다르면 비운다", () => {
  const cases: Array<[string, string, string | null]> = [
    ["01-03", "내후년 1월 3일", null],
    ["2028-01-03", "내후년 1월 3일", null],
    ["01-03", "2년 뒤 1월 3일", null],
    ["01-03", "내년 1월 3일", "2027-01-03"],
    ["next_sat", "다다음주 토요일", null],
    ["sat", "다다음 주 토요일", null],
    ["next_sat", "다음 주 토요일", "2026-12-12"],
    ["sat", "다음 주 토요일", null],
    ["next_sat", "이번 주 토요일", null],
    ["sat", "2주 뒤 토요일", null],
    ["12-05", "3일 뒤", null],
    ["day_after_tomorrow", "사흘 뒤", null],
    ["12-05", "다음 달 5일", null],
    ["01-05", "다음 달 5일", "2027-01-05"],
    ["12-31", "월말에 성수", null],
    ["12-31", "연말에 성수", null],
    ["01-01", "새해에 성수", null],
    ["02-17", "설날에 성수", null],
    ["03-01", "삼일절", "2027-03-01"],
    ["05-05", "어린이날", null],
    ["fri", "불금 성수", "2026-12-04"],
    ["04-05", "평점 4.5 이상", null],
  ];
  for (const [code, text, want] of cases) assert.equal(resolveDay(code, NOW, text), want, `${text} / ${code}`);
});

test("읽지 못하는 날짜 표현도 알리고, 점수·층·금액은 날짜로 보지 않는다", () => {
  for (const t of ["3일 뒤 성수", "사흘 뒤 성수", "2주 뒤", "월말 성수", "새해 성수", "설 성수", "설에 성수", "삼일절", "어린이날", "광복절 성수", "한글날", "이브에", "크리스마스이브", "불금 성수", "지난 주말 성수", "작년 크리스마스", "내후년 1월 3일", "다다음주 토요일", "12.5-12.7", "토~일", "12월 5~7일", "12월 중순", "12/5 점심", "12/5 명동", "12.5 인천", "예약 12/5", "12/5에"]) {
    assert.equal(mentionsDate(t), true, t);
  }
  for (const t of ["평점 4.5 이상", "별점 4.5", "지하 1.5층", "2/3만 먹을래", "1.5만원", "2.5km", "설렁탕", "성수 설빙", "1박 2일 여행", "3일 동안", "이브이 카페", "오늘의집", "전일 영업"]) {
    assert.equal(mentionsDate(t), false, t);
  }
});

test("여러 날을 적으면 첫날을 쓰고 알린다", async () => {
  const cases: Array<[string, string, string]> = [
    ["sat", "토~일 성수", "2026-12-05"], ["sun", "토~일 성수", "2026-12-05"], ["weekend", "토~일", "2026-12-05"], ["next_sun", "다음 주 토~일", "2026-12-12"],
    ["fri", "금토일 성수", "2026-12-04"], ["sun", "토요일이나 일요일", "2026-12-05"],
    ["12-05", "12월 5~7일", "2026-12-05"], ["12-07", "12월 5~7일", "2026-12-05"], ["12-05", "12.5-12.7 성수", "2026-12-05"], ["12-07", "12월 5일부터 7일까지", "2026-12-05"],
    ["12-06", "12.5(토)~12.6(일)", "2026-12-05"], ["12-07", "12/5~7", "2026-12-05"],
  ];
  for (const [code, text, want] of cases) {
    assert.equal(resolveDay(code, NOW, text), want, `${text} / ${code}`);
    assert.equal(prompt.mentionsDateRange(text), true, text);
  }
  for (const t of ["토요일", "12월 5일", "2-3명", "수원-서울", "토요일 2~3명", "12월 5일 2~3시"]) assert.equal(prompt.mentionsDateRange(t), false, t);
  const s = setup([[/anthropic/, () => claudeResponse('{"region":"성수","day":"sun","kind":null,"keyword":null}')]]);
  const b = await (await s.call({ action: "parse", text: "성수 토~일" })).json();
  assert.deepEqual([b.conditions.date, b.dateRange, b.dateMissed], ["2026-12-05", true, false]);
  const c = await (await s.call({ action: "parse", text: "성수 일요일" })).json();
  assert.equal(c.dateRange, false);
});

// ---- 제목 지역
const station = { place_name: "성수역 2호선", address_name: "서울 성동구 성수동2가", category_group_code: "SW8", x: "127.056", y: "37.5446" };
const kakao = (docs: unknown[], areas: unknown[] = []): Route[] => [
  [/keyword\.json\?query=[^&]*&size=15$/, () => jsonResponse({ documents: docs })],
  [/address\.json/, () => jsonResponse({ documents: areas })],
  [/keyword\.json/, () => jsonResponse({ documents: [1, 2, 3].map((i) => ({ place_name: `새 가게${i}`, x: "127.05", y: "37.54", road_address_name: `서울 성동구 ${i}`, category_name: "음식점 > 한식" })) })],
];
const owner = { id: PID, token: TOK, region: "성수", date: null, kind: null, options: [], closed: false };

test("제목 지역은 서버가 서명한 값만 쓴다 (저장 장소만 넣어도 같다)", async () => {
  let sent: Record<string, unknown> | null = null;
  const create: Route = [/rpc\/create_poll/, (_u, init) => { sent = JSON.parse(String(init?.body)); return jsonResponse(owner); }];
  const places: Route = [/rest\/v1\/places\?/, () => jsonResponse([])];
  const s = setup([...kakao([station]), places, create]);
  const rec = await (await s.call({ action: "recommend", conditions: { region: "성수" } })).json();
  assert.equal(rec.region.label, "성수");
  const opt = rec.candidates.map((c: Record<string, unknown>) => ({ place_name: c.place_name, address: c.address, category: c.category, lat: c.lat, lng: c.lng, sig: c.sig }));
  const saved = [{ place_id: PID }, { place_id: VOTER }];
  const body = (region: unknown, options: unknown, conditions: unknown = {}) => ({ action: "create", region, conditions, options, requestId: RID });
  assert.equal((await s.call(body(rec.region, opt))).status, 200);
  assert.equal(sent!.p_region, "성수");
  // 조건에 적은 지역 글자는 쓰지 않는다
  assert.equal((await s.call(body(rec.region, saved, { region: "김철수 바람났대" }))).status, 200);
  assert.equal(sent!.p_region, "성수");
  sent = null;
  for (const bad of [undefined, null, "성수", { label: "성수" }, { ...rec.region, label: "김철수 바람났대" }, { ...rec.region, sig: "x" }, { label: ["성수"], sig: rec.region.sig }]) {
    for (const options of [saved, opt]) assert.equal((await s.call(body(bad, options, { region: "성수" }))).status, 400, JSON.stringify(bad));
  }
  // 다른 지역에서 받은 후보, 다른 회원, 하루 지난 서명
  const other = await (await setup([...kakao([{ ...station, place_name: "뚝섬역 2호선" }]), places]).call({ action: "recommend", conditions: { region: "뚝섬" } })).json();
  assert.equal(other.region.label, "뚝섬");
  assert.equal((await s.call(body(other.region, opt))).status, 400);
  assert.equal((await setup([create], {}, VOTER).call(body(rec.region, saved))).status, 400);
  assert.equal((await setup([create], { now: () => new Date(NOW.getTime() + 25 * 3600_000) }).call(body(rec.region, saved))).status, 400);
  assert.equal(sent, null);
});

test("임의 문장을 지역으로 넣어 추천받아도 제목에는 확인한 이름만 들어간다", async () => {
  const label = async (region: string, routes: Route[], rows: SavedRow[] = []) => {
    const s = setup([...routes, [/rest\/v1\/places\?/, () => jsonResponse(rows.map((r) => ({ ...r, visited_at: null })))]]);
    return (await (await s.call({ action: "recommend", conditions: { region } })).json()).region?.label;
  };
  assert.equal(await label("김철수 바람났대", kakao([])), "우리 동네");
  // 저장 장소 주소는 회원이 고칠 수 있어 그 글자를 제목으로 쓰지 않는다
  assert.equal(await label("바람났대", kakao([]), [row({ address: "서울 성동구 바람났대", origin: "user" })]), "서울");
  assert.equal(await label("바람났대", kakao([]), [row({ address: "바람났대", origin: "user" })]), "우리 동네");
  // 동 이름 뒤 숫자로 전화번호를 넣지 못한다
  assert.equal(await label("역삼01012345678동", kakao([], [{ address_name: "서울 강남구 역삼동", x: "127.03", y: "37.5" }])), "서울 강남구 역삼동");
  const area = { address_name: "서울 성동구 성수동1가", x: "127.05", y: "37.54" };
  assert.equal(await label("서울 성수동", kakao([], [area])), "서울 성수동");
});

test("titleRegion: 확인된 이름 → 중심 이름 → 시·도 → 우리 동네", () => {
  const c = (o: Partial<Center>): Center => ({ lat: 37, lng: 127, radiusM: 1500, sido: null, label: null, ...o });
  assert.equal(reco.titleRegion("성수", c({ label: "서울 성동구 성수역", sido: "서울" }), []), "성수");
  assert.equal(reco.titleRegion("가게 1234", c({ label: "가게 1234", sido: "부산" }), []), "부산");
  assert.equal(reco.titleRegion("성수", null, [row()]), "서울");
  assert.equal(reco.titleRegion("성수", null, [row({ address: null })]), "우리 동네");
});

// ---- 준비 상태
test("status는 DB 준비까지 확인하고 결과를 잠시 기억한다", async () => {
  const missing: Route = [/rpc\/polls_ready/, () => jsonResponse({ code: "PGRST202", message: "no function" }, 404)];
  const s = setup([missing], { readyCache: { at: 0, ready: false } });
  assert.deepEqual(await (await s.call({ action: "status" }, null)).json(), { ok: true, ready: false });
  await s.call({ action: "status" }, null);
  assert.equal(s.f.calls.filter((c) => c.url.includes("polls_ready")).length, 1, "짧게 기억한다");
  // Claude·카카오를 부르기 전에 막는다
  for (const action of ["parse", "recommend", "create"]) {
    assert.equal((await (await s.call({ action, text: "성수", conditions: { region: "성수" } })).json()).error.code, "CONFIG_MISSING", action);
  }
  assert.ok(!s.f.calls.some((c) => /anthropic|kakao/.test(c.url)));
  assert.equal(s.store.counters.size, 0);
  // 잠시 뒤 다시 확인한다
  let now = NOW;
  const later = setup([missing], { readyCache: { at: 0, ready: false }, now: () => now });
  await later.call({ action: "status" }, null);
  now = new Date(NOW.getTime() + 31_000);
  await later.call({ action: "status" }, null);
  assert.equal(later.f.calls.length, 2);
  const ok = setup([], { readyCache: { at: 0, ready: false } });
  for (let i = 0; i < 5; i++) assert.equal((await (await ok.call({ action: "status" }, null)).json()).ready, true);
  assert.equal(ok.f.calls.length, 1);
});

test("DB가 잠깐 답하지 않으면 준비 안 됨으로 단정하지 않고, 환경변수가 없으면 DB를 부르지 않는다", async () => {
  const down = setup([[/rpc\/polls_ready/, () => new Response("x", { status: 503 })]], { readyCache: { at: 0, ready: false } });
  assert.equal((await down.call({ action: "status" }, null)).status, 503);
  const off = setup([], { webBaseUrl: undefined });
  assert.equal((await (await off.call({ action: "status" }, null)).json()).ready, false);
  assert.equal(off.f.calls.length, 0);
});

// ---- 동점 지역
test("중심을 모르고 시·도별 저장 수가 같으면 가장 최근에 저장한 시·도를 고른다", () => {
  const a = row({ id: "a", place_name: "a", address: "서울 중구 1", created_at: "2026-11-01T00:00:00Z" });
  const b = row({ id: "b", place_name: "b", address: "부산 중구 1", created_at: "2026-11-20T00:00:00Z" });
  const c = row({ id: "c", place_name: "c", address: "대구 중구 1", created_at: "2026-11-20T00:00:00Z" });
  const pick = (rows: SavedRow[]) => reco.pickSaved(rows, { region: "중구", date: null, kind: null, keyword: null }, null, NOW).map((r) => r.id);
  assert.deepEqual(pick([a, b]), ["b"]);
  assert.deepEqual(pick([b, a]), ["b"]);
  assert.deepEqual(pick([a, b, c]), pick([c, b, a]));
});
