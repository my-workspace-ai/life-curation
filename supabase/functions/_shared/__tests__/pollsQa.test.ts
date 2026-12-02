// 독립 QA 지적(지역·날짜·서명·출처·문자)을 재현하는 테스트
import { test } from "node:test";
import assert from "node:assert/strict";
import { handlePolls, publicIp } from "../../polls/handler.ts";
import type { PollsDeps } from "../../polls/handler.ts";
import { cleanKeyword, cleanRegion, ignoredWords, mentionsDate, parseConditions, resolveDay, toConditions } from "../pollPrompt.ts";
import { addressHas, kindMatches, pickCenter, pickSaved, savedReason } from "../pollRecommend.ts";
import type { Center, SavedRow } from "../pollRecommend.ts";
import { cleanText, isUnsafeText } from "../pollText.ts";
import { fakeFetch, claudeResponse, jsonResponse } from "./fake-fetch.ts";
import type { Route } from "./fake-fetch.ts";
import { fakeStore } from "./fake-store.ts";

const NOW = new Date("2026-12-02T01:00:00Z");
const UID = "11111111-2222-4333-8444-555555555555";
const PID = "aaaaaaaa-2222-4333-8444-555555555555";
const RID = "cccccccc-2222-4333-8444-555555555555";
const VOTER = "bbbbbbbb-2222-4333-8444-555555555555";
const TOK = "0123456789abcdef0123456789abcdef";
const b64 = (s: string) => Buffer.from(s).toString("base64url");
const jwt = (sub: string) => `${b64('{"alg":"HS256"}')}.${b64(JSON.stringify({ sub, role: "authenticated" }))}.c2ln`;

function setup(routes: Route[], over: Partial<PollsDeps> = {}, uid = UID) {
  const f = fakeFetch([[/\/auth\/v1\/user$/, () => jsonResponse({ id: uid })], ...routes, [/rpc\/polls_ready/, () => jsonResponse(true)]]);
  const store = fakeStore();
  const deps: PollsDeps = {
    fetch: f.fetch, supabaseUrl: "https://proj.supabase.co", supabaseAnonKey: "ANON", serviceRoleKey: "sb_secret_x", kakaoRestApiKey: "KAKAO",
    anthropicApiKey: "CLAUDE", webBaseUrl: "https://poll.example.dev/", ipSalt: "salt", store, now: () => NOW, log: () => {}, ...over,
  };
  const call = (body: unknown, headers: Record<string, string> = {}, token: string | null = jwt(uid)) =>
    handlePolls(new Request("http://x/polls", { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify(body) }), deps);
  return { call, f, store, deps };
}
const row = (o: Partial<SavedRow> = {}): SavedRow => ({
  id: "p1", place_name: "파스타집", address: "서울 성동구 연무장길 1", category: "양식", recommended_menu: [], lat: null, lng: null,
  created_at: "2026-11-10T00:00:00Z", ends_on: null, origin: "ai", ...o,
});
const COND = { region: "성수", date: null, kind: null, keyword: null };
const ids = (rows: SavedRow[], region: string, center: Center | null = null) => pickSaved(rows, { ...COND, region }, center, NOW).map((r) => r.id);

// ---- 지역
test("주소는 덩어리가 정확히 같을 때만 같은 지역이다", () => {
  const yes: Array<[string, string]> = [
    ["서울 성동구 성수동1가 1", "성수동"], ["서울 성동구 성수동1가 1", "성수"], ["서울 성동구 성수동1가 1", "서울 성수동"], ["서울특별시 강남구 역삼1동", "역삼동"],
    ["부산광역시 해운대구 우동", "해운대"], ["부산 동구", "부산"], ["경기 성남시 분당구 1", "경기도 분당"], ["경기 광주시 오포읍", "경기 광주"], ["경기 광주시 오포읍", "광주시"],
    ["광주광역시 북구 용봉동", "광주"], ["광주 북구", "광주광역시"], ["강원특별자치도 강릉시 교동", "강릉"], ["서울 중구 을지로3가", "을지로"],
  ];
  const no: Array<[string, string]> = [
    ["서울 강동구 천호동", "동구"], ["서울 성동구 성수동", "동구"], ["서울 성동구", "대전 동구"], ["서울 강남구", "남구"], ["서울 강서구", "서구"], ["서울 강북구", "북구"],
    ["경기 광주시 오포읍", "광주"], ["경기 광주시 오포읍", "광주광역시"], ["광주 북구", "광주시"], ["경기 남양주시 화도읍", "양주"], ["경기 남양주시 화도읍", "양주시"],
    ["부산 중구 남포동", "서울 중구"], ["서울 중구", "부산 중구"], ["부산 성수로 1", "성수"], ["서울 남대문로", "대문"],
  ];
  for (const [a, r] of yes) assert.equal(addressHas(a, r), true, `${a} ⊃ ${r}`);
  for (const [a, r] of no) assert.equal(addressHas(a, r), false, `${a} ⊅ ${r}`);
  // macOS 입력(NFD) 주소도 같게 본다
  assert.equal(addressHas("서울 성동구 성수동1가".normalize("NFD"), "성수동"), true);
});

test("좌표가 있으면 반경이 먼저이고, 넓은 지역도 시·도와 거리 상한을 지킨다", () => {
  const daejeon: Center = { lat: 36.3, lng: 127.45, radiusM: 10_000, sido: "대전" };
  const rows = [
    row({ id: "in", address: "대전 동구 1", lat: 36.31, lng: 127.45 }),
    row({ id: "gangdong", address: "서울 강동구 1", lat: 37.53, lng: 127.12 }),
    row({ id: "busan", address: "부산 동구 1", lat: 35.13, lng: 129.04 }),
    row({ id: "busanNoCoord", address: "부산 동구 2" }),
    row({ id: "wrongCoord", address: "대전 동구 3", lat: 35.1, lng: 129 }),
    row({ id: "noCoord", address: "대전 동구 4" }),
  ].map((r, i) => ({ ...r, place_name: `집${i}` }));
  assert.deepEqual(ids(rows, "동구", daejeon).sort(), ["in", "noCoord"]);
  assert.deepEqual(ids(rows, "대전 동구", daejeon).sort(), ["in", "noCoord"]);
  // 중심을 못 찾았고 시·도를 안 적었으면 여러 도시를 섞지 않는다
  const mixed = [row({ id: "a", place_name: "a", address: "서울 중구 1" }), row({ id: "b", place_name: "b", address: "부산 중구 1" }), row({ id: "c", place_name: "c", address: "부산 중구 2" })];
  assert.deepEqual(ids(mixed, "중구").sort(), ["b", "c"]);
});

test("지역 중심: 광주·양주·중구를 이름이 비슷한 다른 곳으로 잡지 않는다", () => {
  const ar = (address_name: string, x = "128") => ({ address_name, x, y: "36" });
  const st = (place_name: string, address_name = "서울 성동구") => ({ place_name, address_name, category_group_code: "SW8", x: "127", y: "37" });
  assert.equal(pickCenter("광주", [], [ar("경기 광주시"), ar("광주")])?.radiusM, 20_000);
  assert.equal(pickCenter("광주", [], [ar("경기 광주시")]), null);
  assert.equal(pickCenter("광주시", [], [ar("경기 광주시")])?.radiusM, 10_000);
  assert.equal(pickCenter("양주", [], [ar("경기 남양주시")]), null);
  assert.equal(pickCenter("부산 중구", [], [ar("서울 중구"), ar("부산 중구", "129")])?.lng, 129);
  assert.equal(pickCenter("성동구", [st("성동구청역 2호선")], []), null);
  assert.equal(pickCenter("홍대", [st("홍대입구역 2호선", "서울 마포구 동교동")], [])?.label, "서울 마포구 홍대입구역");
  const c = pickCenter("성수", [st("성수역 2호선", "서울 성동구 성수동2가 300")], []);
  assert.equal(c?.sido, "서울");
  assert.equal(c?.label, "서울 성동구 성수역");
});

test("지역 문자열: NFC, 꼬리말, 문장에 있는 덩어리만", () => {
  assert.equal(cleanRegion("성수".normalize("NFD")), "성수");
  assert.equal(cleanRegion("서면 쪽"), "서면");
  assert.equal(cleanRegion("강남역 근처"), "강남역");
  const r = (region: string, text: string) => toConditions({ region }, text, NOW).region;
  assert.equal(r("부산 서면", "부산에서 만날건데 서면 쪽"), "부산 서면");
  assert.equal(r("성수동", "성수 토요일 맛집"), "성수");
  assert.equal(r("성수역", "성수 토요일 맛집"), "성수");
  assert.equal(r("서울 성수동", "성수동 맛집"), "성수동");
  assert.equal(r("성수", "성수 맛집".normalize("NFD")), "성수");
  assert.equal(r("강남", "성수 맛집"), null);
  assert.equal(r("부산 강남", "성수 맛집"), null);
});

// ---- 날짜
test("날짜: M-D와 YYYY-MM-DD를 받고 지난 월·일은 90일 안일 때만 내년으로 본다", () => {
  assert.equal(resolveDay("12-5", NOW), "2026-12-05");
  assert.equal(resolveDay("2026-12-24", NOW), "2026-12-24");
  assert.equal(resolveDay("2027-01-03", NOW, "2027년 1월 3일"), "2027-01-03");
  assert.equal(resolveDay("2027-01-03", NOW, "내년 1월 3일"), "2027-01-03");
  // 연도를 적지 않았으면 모델이 붙인 연도를 믿지 않는다
  assert.equal(resolveDay("2027-11-20", NOW, "11월 20일에 갔던"), null);
  assert.equal(resolveDay("2024-12-24", NOW, "12월 24일"), "2026-12-24");
  assert.equal(resolveDay("11-20", NOW), null);
  assert.equal(resolveDay("01-03", NOW), "2027-01-03");
  assert.equal(resolveDay("12-01", NOW), null);
  assert.equal(resolveDay("02-31", NOW), null);
  assert.equal(resolveDay("2025-12-24", NOW), null);
  assert.equal(resolveDay("sat", NOW, "지난 토요일"), null);
});

test("연도 없는 날짜: 내년 날짜가 오늘(KST)부터 90일 이내일 때만 내년", () => {
  assert.equal(resolveDay("01-03", NOW, "1월 3일 성수"), "2027-01-03");
  assert.equal(resolveDay("12-01", NOW, "12월 1일 성수"), null);
  assert.equal(resolveDay("12-02", NOW, "12월 2일"), "2026-12-02");
  // 12-02부터 90일째는 03-02
  assert.equal(resolveDay("03-02", NOW, "3월 2일"), "2027-03-02");
  assert.equal(resolveDay("03-03", NOW, "3월 3일"), null);
  // 모델이 지어낸 연도는 없는 것으로 본다
  assert.equal(resolveDay("2026-01-03", NOW, "1월 3일"), "2027-01-03");
});

test("연도 없는 날짜: KST 자정과 연말", () => {
  const before = new Date("2026-12-02T14:59:59Z"); // KST 12-02 23:59:59
  const after = new Date("2026-12-02T15:00:00Z"); // KST 12-03 00:00
  assert.equal(resolveDay("12-02", before), "2026-12-02");
  assert.equal(resolveDay("12-02", after), null);
  assert.equal(resolveDay("03-03", before), null);
  assert.equal(resolveDay("03-03", after), "2027-03-03");
  const eve = new Date("2026-12-31T14:59:59Z"), newYear = new Date("2026-12-31T15:00:00Z");
  assert.equal(resolveDay("01-01", eve), "2027-01-01");
  assert.equal(resolveDay("12-31", eve), "2026-12-31");
  assert.equal(resolveDay("12-30", eve), null);
  assert.equal(resolveDay("01-01", newYear), "2027-01-01");
  assert.equal(resolveDay("12-31", newYear), "2027-12-31");
});

test("연도 없는 날짜: 윤년 경계", () => {
  const y27 = new Date("2027-12-02T03:00:00Z"); // 90일째는 2028-03-01
  assert.equal(resolveDay("02-29", y27), "2028-02-29");
  assert.equal(resolveDay("03-01", y27), "2028-03-01");
  assert.equal(resolveDay("03-02", y27), null);
  assert.equal(resolveDay("02-29", new Date("2027-02-10T03:00:00Z")), null);
  assert.equal(resolveDay("02-29", new Date("2028-02-10T03:00:00Z")), "2028-02-29");
  assert.equal(resolveDay("02-29", new Date("2028-12-02T03:00:00Z")), null);
});

test("적힌 연도는 그대로 믿고 지난 날짜는 비운다", () => {
  assert.equal(resolveDay("2026-01-03", NOW, "2026년 1월 3일"), null);
  assert.equal(resolveDay("2027-01-03", NOW, "2027.1.3"), "2027-01-03");
  // 모델이 연도를 빠뜨리거나 다른 연도를 내도 문장의 연도를 쓴다
  for (const t of ["2026년 1월 3일", "26년 1월 3일", "2026-01-03", "올해 1월 3일", "작년 1월 3일", "지난 1월 3일"]) {
    assert.equal(resolveDay("01-03", NOW, t), null, t);
    assert.equal(resolveDay("2027-01-03", NOW, t), null, t);
  }
  assert.equal(resolveDay("2027-01-03", NOW), "2027-01-03");
  assert.equal(resolveDay("06-03", NOW, "2027년 6월 3일"), "2027-06-03");
  assert.equal(resolveDay("06-03", NOW, "내년 6월 3일"), "2027-06-03");
  assert.equal(resolveDay("12-01", NOW, "내년 12월 1일"), "2027-12-01");
  assert.equal(resolveDay("01-03", NOW, "10년 만에 1월 3일"), "2027-01-03");
  assert.equal(resolveDay("01-03", NOW, "1월 3일 2000원 커피"), "2027-01-03");
  for (const t of ["12월 1일", "2026년 1월 3일", "2026-01-03"]) assert.equal(mentionsDate(t), true, t);
});

test("날짜 표현이 있는데 찾지 못하면 알린다", async () => {
  for (const t of ["11월 20일 성수", "12/3에", "담주 금욜", "설날에 성수", "토요일", "3일 저녁", "크리스마스"]) assert.equal(mentionsDate(t), true, t);
  for (const t of ["성수 맛집", "강남역 카페 2명", "일식 추천", "오늘의집 쇼룸"]) assert.equal(mentionsDate(t), false, t);
  const s = setup([[/anthropic/, () => claudeResponse('{"region":"성수","day":"11-20","kind":null,"keyword":null}')]]);
  const b = await (await s.call({ action: "parse", text: "성수 11월 20일 조용한 데 4명" })).json();
  assert.equal(b.conditions.date, null);
  assert.equal(b.dateMissed, true);
  assert.deepEqual(b.ignored, ["조용한", "4명"]);
});

// ---- 키워드
test("키워드에서 꾸미는 말을 빼고 오뎅바·포장마차는 술집으로 본다", () => {
  assert.equal(cleanKeyword("조용한 파스타"), "파스타");
  assert.equal(cleanKeyword("분위기 좋은 와인바"), "와인바");
  assert.equal(cleanKeyword("조용한"), null);
  assert.deepEqual(parseConditions({ region: "성수", keyword: "조용한" }, NOW), { ok: true, conditions: { region: "성수", date: null, kind: null, keyword: null } });
  assert.equal(toConditions({ kind: "meal", keyword: "오뎅바" }, "오뎅바", NOW).kind, "bar");
  assert.equal(toConditions({ kind: null, keyword: "포장마차" }, "포장마차", NOW).kind, "bar");
  for (const c of ["오뎅바", "실내포장마차", "요리주점"]) {
    assert.equal(kindMatches(c, "bar"), true, c);
    assert.equal(kindMatches(c, "meal"), false, c);
  }
  assert.equal(kindMatches("샐러드바", "bar"), false);
  assert.deepEqual(ignoredWords("가성비 좋은 성수 맛집 둘이서"), ["가성비", "둘이"]);
  assert.deepEqual(ignoredWords("성수 맛집"), []);
});

test("이유 문구: 올해가 아니면 연도를 붙인다", () => {
  assert.match(savedReason(row({ ends_on: "2027-01-03" }), NOW), /^2027년 1월 3일에/);
  assert.match(savedReason(row({ ends_on: "2026-12-06" }), NOW), /^12월 6일에/);
});

// ---- 글자
test("보이지 않는 글자와 과한 결합 문자를 거부하고, 지울 때는 공백으로 바꾼다", () => {
  for (const cp of [0x3164, 0xad, 0x2028, 0x2029, 0x61c, 0x2800, 0xe0041, 0x115f, 0xffa0, 0x200b, 0x202e, 0x85, 0xfeff, 0x3000, 0xa0]) assert.equal(isUnsafeText(`가${String.fromCodePoint(cp)}나`), true, cp.toString(16));
  assert.equal(isUnsafeText("가" + "́".repeat(3)), true);
  for (const ok of ["카페 온화", "Café Crème", "카페☕️", "을지로3가·2호점 (본점)"]) assert.equal(isUnsafeText(ok), false, ok);
  assert.equal(cleanText("가ㅤ나"), "가 나");
  assert.equal(cleanText("⠀ㅤ"), null);
  assert.equal(isUnsafeText(cleanText("가" + "́".repeat(9)) ?? ""), false);
});

// ---- 서명·멱등·준비 상태
const kakao: Route[] = [
  [/keyword\.json\?query=%EC%84%B1%EC%88%98&size=15$/, () => jsonResponse({ documents: [{ place_name: "성수역 2호선", address_name: "서울 성동구 성수동2가", category_group_code: "SW8", x: "127.056", y: "37.5446" }] })],
  [/address\.json/, () => jsonResponse({ documents: [] })],
  [/keyword\.json/, () => jsonResponse({ documents: [1, 2].map((i) => ({ place_name: `새ㅤ가게${i}`, x: "127.05", y: "37.54", road_address_name: `서울 성동구 ${i}`, category_name: "음식점 > 한식" })) })],
  [/rest\/v1\/places\?/, () => jsonResponse([])],
];
const owner = { id: PID, token: TOK, region: "성수", date: null, kind: null, options: [], closed: false };

test("추천 후보는 서명한 값 그대로일 때만 투표에 넣는다", async () => {
  let sent: Record<string, unknown> | null = null;
  const create: Route = [/rpc\/create_poll/, (_u, init) => { sent = { ...JSON.parse(String(init?.body)), headers: init?.headers }; return jsonResponse(owner); }];
  const s = setup([...kakao, create]);
  const rec = await (await s.call({ action: "recommend", conditions: { region: "성수" } })).json();
  assert.equal(rec.area, "서울 성동구 성수역");
  assert.equal(rec.candidates[0].place_name, "새 가게1");
  const opt = rec.candidates.map((c: Record<string, unknown>) => ({ place_name: c.place_name, address: c.address, category: c.category, lat: c.lat, lng: c.lng, sig: c.sig }));
  const body = (options: unknown, requestId: unknown = RID) => ({ action: "create", region: rec.region, conditions: { region: "성수" }, options, requestId });
  assert.equal((await s.call(body(opt))).status, 200);
  assert.equal(sent!.p_user_id, UID);
  assert.equal(sent!.p_request_id, RID);
  assert.equal((sent!.headers as Record<string, string>).apikey, "sb_secret_x");
  assert.ok(!JSON.stringify(sent!.p_options).includes("sig"));
  sent = null;
  for (const bad of [
    { ...opt[0], place_name: "입금하세요 010" }, { ...opt[0], address: "우리 집" }, { ...opt[0], lat: 1 }, { ...opt[0], sig: undefined }, { ...opt[0], sig: "x" },
    { ...opt[0], category: "가짜" }, { ...opt[0], sig: opt[1].sig },
  ]) assert.equal((await s.call(body([bad, opt[1]]))).status, 400);
  assert.equal((await s.call(body(opt, "x"))).status, 400);
  // 다른 회원이 받은 서명, 하루 지난 서명
  const other = setup([create], {}, VOTER);
  assert.equal((await other.call(body(opt))).status, 400);
  const late = setup([create], { now: () => new Date(NOW.getTime() + 25 * 3600_000) });
  assert.equal((await late.call(body(opt))).status, 400);
  assert.equal(sent, null);
});

test("준비가 안 됐으면 status로 알리고 parse·recommend 비용을 쓰지 않는다", async () => {
  const on = setup([]);
  assert.deepEqual(await (await on.call({ action: "status" }, {}, null)).json(), { ok: true, ready: true });
  for (const over of [{ webBaseUrl: undefined }, { ipSalt: undefined }, { serviceRoleKey: undefined }] as Array<Partial<PollsDeps>>) {
    const s = setup([[/anthropic/, () => claudeResponse("{}")]], over);
    assert.equal((await (await s.call({ action: "status" }, {}, null)).json()).ready, false);
    for (const action of ["parse", "recommend"]) {
      const r = await s.call({ action, text: "성수", conditions: { region: "성수" } });
      assert.equal((await r.json()).error.code, "CONFIG_MISSING", action);
    }
    assert.ok(!s.f.calls.some((c) => /anthropic|kakao/.test(c.url)));
    assert.equal(s.store.counters.size, 0);
  }
});

test("만든 사람: 다시 열기·투표 초기화", async () => {
  const s = setup([[/rpc\/(reopen_poll|reset_poll_votes)/, () => jsonResponse({ ...owner, can_reopen: false, removed: 1 })]]);
  const r = await (await s.call({ action: "reopen", pollId: PID })).json();
  assert.equal(r.poll.can_reopen, false);
  assert.equal(r.poll.removed, 1);
  assert.equal((await s.call({ action: "reset", pollId: PID })).status, 200);
  assert.equal((await s.call({ action: "reset", pollId: "x" })).status, 400);
});

// ---- IP·출처
test("공개 액션 IP: cf-connecting-ip가 없으면 위조할 수 있는 XFF 첫 항목 대신 마지막 항목", () => {
  const ip = (headers: Record<string, string>) => publicIp(new Request("http://x", { headers }));
  assert.equal(ip({ "cf-connecting-ip": "1.1.1.1", "x-forwarded-for": "9.9.9.9" }), "1.1.1.1");
  assert.equal(ip({ "x-forwarded-for": "9.9.9.9, 2.2.2.2", "x-real-ip": "8.8.8.8" }), "2.2.2.2");
  assert.equal(ip({}), null);
});

test("공개 액션은 투표 페이지 출처만 받는다", async () => {
  const view: Route = [/poll_public_view/, () => jsonResponse({ region: "성수", options: [], my_votes: [] })];
  const s = setup([view]);
  const body = { action: "view", token: TOK, voterId: VOTER };
  const ok = await s.call(body, { origin: "https://poll.example.dev" }, null);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("access-control-allow-origin"), "https://poll.example.dev");
  assert.match(ok.headers.get("vary") ?? "", /Origin/);
  for (const origin of ["https://evil.example", "http://localhost:3000", "null"]) {
    const r = await s.call(body, { origin }, null);
    assert.equal(r.status, 403, origin);
    assert.equal(r.headers.get("access-control-allow-origin"), null);
  }
  const local = setup([view], { webBaseUrl: "http://localhost:8788" });
  assert.equal((await local.call(body, { origin: "http://127.0.0.1:5000" }, null)).headers.get("access-control-allow-origin"), "http://127.0.0.1:5000");
  assert.equal((await local.call(body, { origin: "https://evil.example" }, null)).status, 403);
  const pre = await handlePolls(new Request("http://x", { method: "OPTIONS", headers: { origin: "https://evil.example" } }), s.deps);
  assert.equal(pre.headers.get("access-control-allow-origin"), null);
});
