// handleAnalyze + 좌표 보강 (계약 "좌표 보강"): Claude 추출 뒤 카카오 검색 → 좌표·지도 링크, 캐시·저장 전에, 응답 형식 그대로
import { DEFAULT_RATE_LIMITS } from "../guard.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleAnalyze } from "../../analyze/handler.ts";
import type { AnalyzeDeps } from "../../analyze/handler.ts";
import { claudeResponse, fakeFetch, jsonResponse } from "./fake-fetch.ts";
import type { Route } from "./fake-fetch.ts";
import { fakeStore } from "./fake-store.ts";

const KAKAO_KEY = "kakao-SECRET-key";
const PLACES_JSON =
  '{"places":[{"place_name":"성수 파스타집","address":"서울 성동구","category":"양식","recommended_menu":["파스타"],"mood":null},' +
  '{"place_name":"망원 카페","address":null,"category":"카페","recommended_menu":[],"mood":null}]}';

const KAKAO_DOC = {
  place_name: "성수 파스타집",
  category_name: "음식점 > 양식",
  address_name: "서울 성동구 성수동2가 1",
  road_address_name: "서울 성동구 연무장길 1",
  x: "127.056",
  y: "37.544",
};

function setup(kakao: Route[1], overrides: Partial<AnalyzeDeps> = {}, extraRoutes: Route[] = []) {
  const f = fakeFetch([
    ...extraRoutes,
    [/tiktok\.com\/oembed/, () => jsonResponse({ title: "성수 파스타집, 망원 카페 #맛집" })],
    [/api\.hikerapi\.com/, () => jsonResponse({ caption_text: "성수 파스타집, 망원 카페", location: { name: "망원 카페", address: "서울 마포구 망원로 9", city: "Seoul", lat: 37.55, lng: 126.9 } })],
    [/anthropic\.com/, () => claudeResponse(PLACES_JSON)],
    [/dapi\.kakao\.com/, kakao],
  ]);
  const store = fakeStore();
  const lines: string[] = [];
  const pending: Promise<unknown>[] = [];
  const d: AnalyzeDeps = {
    fetch: f.fetch,
    anthropicApiKey: "sk-ant-test",
    youtubeApiKey: "yt-test",
    hikerapiKey: "hk-test",
    kakaoRestApiKey: KAKAO_KEY,
    log: (l) => lines.push(l),
    store,
    limits: { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 100, ipPerDay: 100, globalPerDay: 100, userPerHour: 100, userPerDay: 100 },
    now: () => new Date("2026-12-01T01:10:00Z"),
    background: (p) => void pending.push(p),
    ...overrides,
  };
  const call = async (r: Request) => {
    const res = await handleAnalyze(r, d);
    await Promise.all(pending.splice(0));
    return res;
  };
  return { d, store, calls: f.calls, lines, call };
}

function post(url: string, token?: string): Request {
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": "203.0.113.7" };
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request("http://localhost/functions/v1/analyze", { method: "POST", headers, body: JSON.stringify({ url }) });
}

const TIKTOK = "https://www.tiktok.com/@foodie/video/7300000000000000000";
const kakaoByQuery: Route[1] = (url) => {
  const q = new URL(url).searchParams.get("query") ?? "";
  return jsonResponse({ documents: q.startsWith("성수 파스타집") ? [KAKAO_DOC] : [] });
};

test("좌표 보강: 이름·지역이 맞는 장소에 좌표 + 핀 링크, 응답 키는 그대로, 캐시에도 보강 결과", async () => {
  const { call, store, calls, lines } = setup(kakaoByQuery);
  const res = await call(post(TIKTOK));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(Object.keys(body).sort(), ["caption", "ok", "places", "platform", "result", "saved", "sourceUrl", "thumbnailUrl"]);
  const [a, b] = body.places;
  assert.deepEqual([a.lat, a.lng], [37.544, 127.056]);
  assert.equal(a.address, "서울 성동구"); // 주소가 있으면 그대로
  assert.equal(a.category, "양식");
  assert.equal(a.kakao_map_url, `https://map.kakao.com/link/map/${encodeURIComponent("성수 파스타집")},37.544,127.056`);
  assert.match(a.naver_map_url, /\?c=127\.056,37\.544,17,0,0,0,dh$/);
  assert.deepEqual([b.lat, b.lng], [null, null]);
  assert.match(b.kakao_map_url, /^https:\/\/map\.kakao\.com\/link\/search\//);
  // deprecated result는 좌표 없는 형식 그대로
  assert.deepEqual(Object.keys(body.result).sort(), ["address", "category", "mood", "place_name", "recommended_menu"]);

  const kakaoCalls = calls.filter((c) => c.url.includes("dapi.kakao.com"));
  assert.equal(kakaoCalls.length, 2);
  assert.ok(kakaoCalls.every((c) => !c.url.includes(KAKAO_KEY)));
  assert.ok(lines.includes("[analyze] geocode=1/2"));
  assert.ok(!lines.join("\n").includes(KAKAO_KEY));
  // geocode 로그는 places 로그보다 먼저 (places 로그에 보강 결과가 찍힘)
  assert.ok(lines.indexOf("[analyze] geocode=1/2") < lines.findIndex((l) => l.startsWith("[analyze] places=")));

  const cached = [...store.cache.values()][0].payload.places;
  assert.deepEqual([cached[0].lat, cached[0].lng], [37.544, 127.056]);
});

test("좌표 보강: 위치 태그로 좌표가 있는 장소는 검색하지 않음", async () => {
  const { call, calls, lines } = setup(kakaoByQuery);
  const body = await (await call(post("https://www.instagram.com/reel/ABC123/"))).json();
  const kakaoCalls = calls.filter((c) => c.url.includes("dapi.kakao.com"));
  assert.equal(kakaoCalls.length, 1);
  assert.match(new URL(kakaoCalls[0].url).searchParams.get("query") ?? "", /^성수 파스타집/);
  assert.deepEqual([body.places[1].lat, body.places[1].lng], [37.55, 126.9]);
  assert.ok(lines.includes("[analyze] geocode=1/1"));
});

test("좌표 보강: 카카오 실패 → 분석은 성공, 좌표 없음, 실패 로그 (키 없음)", async () => {
  const { call, lines } = setup(() => jsonResponse({ message: `bad ${KAKAO_KEY}` }, 401));
  const res = await call(post(TIKTOK));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.places.every((p: { lat: unknown }) => p.lat === null));
  const g = lines.find((l) => l.startsWith("[analyze] geocode="))!;
  assert.match(g, /^\[analyze\] geocode=0\/2 failures=2/);
  assert.ok(!lines.join("\n").includes(KAKAO_KEY));
});

test("좌표 보강: 키 없음 → 카카오 호출·geocode 로그 없음", async () => {
  const { call, calls, lines } = setup(kakaoByQuery, { kakaoRestApiKey: undefined });
  assert.equal((await call(post(TIKTOK))).status, 200);
  assert.equal(calls.filter((c) => c.url.includes("kakao")).length, 0);
  assert.ok(!lines.some((l) => l.includes("geocode")));
});

test("좌표 보강: 마감이 가까우면(RPC 몫 3초를 남기지 못하면) 건너뛰고 분석은 성공", async () => {
  // Claude 응답 시점에 시계를 37.8초 앞으로 → 남은 2.2초 - RPC 몫 3초 < 0.5초
  let t = Date.parse("2026-12-01T01:10:00Z");
  const { call, calls, lines } = setup(kakaoByQuery, { now: () => new Date(t) }, [
    [/anthropic\.com/, () => {
      t += 37_800;
      return claudeResponse(PLACES_JSON);
    }],
  ]);
  const res = await call(post(TIKTOK));
  assert.equal(res.status, 200);
  assert.equal(calls.filter((c) => c.url.includes("kakao")).length, 0);
  assert.ok(lines.includes("[analyze] geocode=0/2 skip=deadline"));
});

test("좌표 보강: 응답하지 않는 카카오는 2초 안에 끊고 응답", async () => {
  const hang: Route[1] = (_url, init) =>
    new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
  const { call, lines } = setup(hang);
  const started = Date.now();
  const res = await call(post(TIKTOK));
  const elapsed = Date.now() - started;
  assert.equal(res.status, 200);
  assert.ok(elapsed >= 1900 && elapsed < 3500, `elapsed ${elapsed}`);
  assert.ok(lines.some((l) => /^\[analyze\] geocode=0\/2 .*timeout=true/.test(l)));
});

test("좌표 보강 결과가 자동 저장(rpc/save_analysis)에 들어간다", async () => {
  const UID = "11111111-2222-4333-8444-555555555555";
  const b64 = (s: string) => Buffer.from(s).toString("base64url");
  const token = `${b64('{"alg":"HS256"}')}.${b64(JSON.stringify({ sub: UID, role: "authenticated" }))}.c2ln`;
  const sent: Array<{ lat: number | null; kakao_map_url: string }> = [];
  const routes: Route[] = [
    [/\/auth\/v1\/user$/, () => jsonResponse({ id: UID })],
    [/\/rest\/v1\/posts\?/, () => jsonResponse([])],
    [/\/rpc\/save_analysis$/, (_u, init) => {
      sent.push(...JSON.parse(String(init?.body)).p_places);
      return jsonResponse([{ post_id: "aaaaaaaa-2222-4333-8444-555555555555", existing: false }]);
    }],
  ];
  const { call } = setup(kakaoByQuery, { supabaseUrl: "https://proj.supabase.co", supabaseAnonKey: "sb_publishable_x" }, routes);
  const body = await (await call(post(TIKTOK, token))).json();
  assert.equal(body.saved?.existing, false);
  assert.equal(sent[0].lat, 37.544);
  assert.match(sent[0].kakao_map_url, /link\/map\//);
});
