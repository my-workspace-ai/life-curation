// 밤사이 변경 독립 검증 (QA, 2026-12-02)
// 단축어 딥링크 → 분석 / 온보딩 판정 / 가 봤어요 오류 분류·대체 조회 / nearby 보안·제외 규칙.
// 실패하는 기대값은 todo 로 남긴다 (고쳐지면 todo 를 뗀다).
import { test } from "node:test";
import assert from "node:assert/strict";

import { analyzeDeepLinkTarget, analyzeUrlFromDeepLink, isAnalyzeDeepLink } from "../../app/src/lib/analyzeDeepLink.ts";
import { isAuthCallbackPath } from "../../app/src/lib/authCallback.ts";
import { classifyClipboardText, linkKey } from "../../app/src/lib/clipboardLink.ts";
import { isTaskLaunchLink, shouldShowOnboarding } from "../../app/src/lib/onboarding.ts";
import { POSTS_SELECT, POSTS_SELECT_LEGACY, POSTS_SELECT_NO_DEADLINE, POSTS_SELECT_NO_DRAWER, POSTS_SELECT_NO_VISITS, selectPostsWithFallback } from "../../app/src/lib/myPosts.ts";
import { classifyVisitError, setPlaceVisit, visitFromRow } from "../../app/src/lib/placeVisit.ts";
import { parseNearbyBody } from "../../app/src/lib/placesClient.ts";
import { handlePlaces } from "../../supabase/functions/places/handler.ts";
import type { PlacesDeps } from "../../supabase/functions/places/handler.ts";
import type { FetchLike } from "../../supabase/functions/_shared/types.ts";
import { analyzeRequest, outboundHosts, upstreamFetch, ANTHROPIC_KEY, HIKERAPI_KEY, YOUTUBE_KEY } from "./helpers.ts";
import { handleAnalyze } from "../../supabase/functions/analyze/handler.ts";

/** +native-intent.ts redirectSystemPath 와 같은 판정 순서 (그 파일은 '@/' 별칭이라 Node 에서 직접 못 불러온다) */
function route(path: string): string {
  if (isAuthCallbackPath(path)) return "/my";
  const t = analyzeDeepLinkTarget(path);
  if (t) return t;
  try {
    if (new URL(path).hostname === "expo-sharing") return "/handle-share?shareAt=X";
    return path;
  } catch {
    return "/";
  }
}

// ---- 딥링크 라우팅 ----

test("라우팅: 공유·카카오 콜백·단축어 딥링크가 각자 맞는 화면으로", () => {
  assert.equal(route("lifecuration://expo-sharing?x=1"), "/handle-share?shareAt=X");
  assert.equal(route("lifecuration://auth-callback?code=abc"), "/my");
  // 단축어 딥링크는 확인 카드를 띄우도록 source=link 를 붙인다
  assert.equal(route("lifecuration://analyze?url=https%3A%2F%2Fyoutu.be%2FAbCdEfGhIj1%3Fsi%3Dx"), `/handle-share?url=${encodeURIComponent("https://youtu.be/AbCdEfGhIj1?si=x")}&source=link`);
  // 인코딩을 빼먹은 단축어: & 뒤 추적 파라미터까지 링크로
  assert.equal(analyzeUrlFromDeepLink("lifecuration://analyze?url=https://www.youtube.com/watch?v=AbCdEfGhIj1&si=zz"), "https://www.youtube.com/watch?v=AbCdEfGhIj1&si=zz");
  // 콜백 안에 analyze 문자열이 있어도 콜백이 먼저
  assert.equal(route("lifecuration://auth-callback?next=analyze%3Furl%3Dhttps%3A%2F%2Fyoutu.be%2Fx"), "/my");
  // analyze 의 url 값에 콜백 링크를 넣어도 콜백으로 취급하지 않는다 (code 교환은 auth.ts 한 곳)
  assert.equal(isAuthCallbackPath("lifecuration://analyze?url=lifecuration%3A%2F%2Fauth-callback%3Fcode%3Dx"), false);
  // 다른 화면 딥링크는 그대로 (redirectSystemPath 는 scheme 포함 전체 URL 을 받는다)
  for (const p of ["my", "settings", "post/abc", "admin", "onboarding", "handle-share?url=x"]) {
    assert.equal(route(`lifecuration://${p}`), `lifecuration://${p}`);
  }
});

test("딥링크: http(s) 가 아닌 스킴·빈 값은 분석하지 않고 홈으로", () => {
  for (const bad of [
    "lifecuration://analyze?url=javascript%3Aalert(1)",
    "lifecuration://analyze?url=file%3A%2F%2F%2Fetc%2Fpasswd",
    "lifecuration://analyze?url=intent%3A%2F%2Fx%23Intent%3Bend",
    "lifecuration://analyze?url=lifecuration%3A%2F%2Fadmin",
    "lifecuration://analyze?url=",
    "lifecuration://analyze",
  ]) {
    assert.equal(analyzeDeepLinkTarget(bad), "/", bad);
  }
  assert.equal(isAnalyzeDeepLink("lifecuration://analyzer?url=x"), false);
});

test("딥링크로 들어온 지원하지 않는 링크는 앱이 홈으로 보내고, 그래도 요청이 오면 백엔드가 외부 호출 없이 UNSUPPORTED_URL 422", async () => {
  assert.equal(analyzeDeepLinkTarget("lifecuration://analyze?url=https%3A%2F%2F169.254.169.254%2Flatest%2Fmeta-data"), "/");
  const url = analyzeUrlFromDeepLink("lifecuration://analyze?url=https%3A%2F%2F169.254.169.254%2Flatest%2Fmeta-data")!;
  assert.equal(url, "https://169.254.169.254/latest/meta-data");
  const { fetch, calls } = upstreamFetch();
  const res = await handleAnalyze(analyzeRequest({ url }), {
    fetch, anthropicApiKey: ANTHROPIC_KEY, youtubeApiKey: YOUTUBE_KEY, hikerapiKey: HIKERAPI_KEY, log: () => {},
  });
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "UNSUPPORTED_URL");
  assert.deepEqual(outboundHosts(calls), []);
});

test("딥링크: 지원 플랫폼이 아닌 링크는 앱에서 먼저 거른다 (클립보드 카드와 같은 supportedPlatformOf 기준)", () => {
  assert.equal(analyzeDeepLinkTarget("lifecuration://analyze?url=https%3A%2F%2Fevil.example%2Fx"), "/");
  assert.equal(classifyClipboardText("https://evil.example/x").kind, "unsupported");
});

test("클립보드: 지원 링크 판정은 호스트 기준, 비슷한 호스트는 거절", () => {
  assert.equal(classifyClipboardText("보세요 https://youtube.com.evil.example/shorts/x").kind, "unsupported");
  assert.equal(classifyClipboardText("https://www.instagram.com/reel/Des4beYB3_V/?igsh=a").kind, "supported");
  assert.equal(linkKey("https://www.youtube.com/watch?v=A&si=1"), linkKey("https://youtube.com/watch?si=2&v=A"));
});

// ---- 온보딩 ----

test("온보딩: 공유·단축어·콜백으로 처음 열리면 띄우지 않고, 아이콘 실행이면 홈에서만", () => {
  for (const u of ["lifecuration://expo-sharing?x", "lifecuration://analyze?url=https%3A%2F%2Fyoutu.be%2Fx", "lifecuration://auth-callback?code=1", "lifecuration://handle-share?url=x"]) {
    assert.equal(shouldShowOnboarding({ state: "pending", initialUrl: u, pathname: "/" }), false, u);
  }
  assert.equal(shouldShowOnboarding({ state: "pending", initialUrl: null, pathname: "/" }), true);
  assert.equal(shouldShowOnboarding({ state: "pending", initialUrl: null, pathname: "/handle-share" }), false);
  assert.equal(shouldShowOnboarding({ state: "unknown", initialUrl: null, pathname: "/" }), false);
  assert.equal(isTaskLaunchLink("exp+life-curation://expo-development-client/?url=x"), false);
});

test("온보딩: 게시물·내 장소 같은 다른 딥링크로 처음 열려도 그 화면을 가리지 않는다 (판정 시점 pathname 이 아직 '/' 일 수 있음)", () => {
  // pathname 은 라우터가 딥링크를 반영하기 전이면 '/' 일 수 있다. initialUrl 이 앱 화면 경로면 띄우지 않는 편이 안전하다
  assert.equal(shouldShowOnboarding({ state: "pending", initialUrl: "lifecuration://post/abc", pathname: "/" }), false);
  assert.equal(shouldShowOnboarding({ state: "pending", initialUrl: "lifecuration://my", pathname: "/" }), false);
});

// ---- 가 봤어요 ----

test("가 봤어요 RPC 오류 분류: supabase-js 오류 모양 그대로", async () => {
  assert.equal(classifyVisitError({ code: "P0002", message: "NOT_FOUND", details: null, hint: null }), "not_found");
  assert.equal(classifyVisitError({ code: "22023", message: "BAD_REQUEST" }), "bad_request");
  assert.equal(classifyVisitError({ code: "PGRST202", message: "Could not find the function public.set_place_visit(p_note, p_place_id, p_visited) in the schema cache" }), "unavailable");
  assert.equal(classifyVisitError({ code: "42883", message: "function public.set_place_visit does not exist" }), "unavailable");
  assert.equal(classifyVisitError(new TypeError("Network request failed")), "retry");
  // 인자 이름이 함수 정의와 같아야 PGRST202 가 안 난다
  const seen: Array<Record<string, unknown>> = [];
  await setPlaceVisit(async (_fn, args) => (seen.push(args), { data: [{ visited_at: "2026-12-02T00:00:00Z", visit_note: null }], error: null }), "pid", true, "메모");
  assert.deepEqual(Object.keys(seen[0]).sort(), ["p_note", "p_place_id", "p_visited"]);
  assert.deepEqual(visitFromRow({ visited_at: "2026-12-02T00:00:00Z", visit_note: "\n\t" }), { visitedAt: "2026-12-02T00:00:00Z", visitNote: null });
});

test("가 봤어요: 세션 만료(401 PGRST301·42501)는 '잠시 뒤 다시'가 아니라 다시 로그인 안내로", () => {
  assert.notEqual(classifyVisitError({ code: "PGRST301", message: "JWT expired" }), "retry");
  assert.notEqual(classifyVisitError({ code: "42501", message: "set_place_visit: 로그인 필요" }), "retry");
  assert.equal(classifyVisitError({ code: "PGRST301", message: "JWT expired" }), "auth");
});

test("내 장소 대체 조회: 가 봤어요 컬럼만 없으면 NO_VISITS, 편집 컬럼까지 없으면 LEGACY", async () => {
  const run = (missing: string[]) => {
    const asked: string[] = [];
    const exec = async (select: string) => {
      asked.push(select);
      const miss = missing.find((c) => select.includes(c));
      return miss ? { data: null, error: { code: "42703", message: `column places_1.${miss} does not exist` } } : { data: [], error: null };
    };
    return { asked, exec };
  };
  const a = run(["visited_at"]);
  assert.equal((await selectPostsWithFallback(a.exec)).error, null);
  assert.deepEqual(a.asked, [POSTS_SELECT, POSTS_SELECT_NO_VISITS]);
  const b = run(["origin", "visited_at"]);
  assert.equal((await selectPostsWithFallback(b.exec)).error, null);
  assert.deepEqual(b.asked, [POSTS_SELECT, POSTS_SELECT_LEGACY]);
  // 메시지에 컬럼 이름이 없어도 42703 이면 단계별로
  const c: string[] = [];
  const r = await selectPostsWithFallback(async (s) => (c.push(s), s === POSTS_SELECT_LEGACY ? { data: [], error: null } : { data: null, error: { code: "42703", message: "undefined column" } }));
  assert.equal(r.error, null);
  assert.deepEqual(c, [POSTS_SELECT, POSTS_SELECT_NO_DRAWER, POSTS_SELECT_NO_DEADLINE, POSTS_SELECT_NO_VISITS, POSTS_SELECT_LEGACY]);
});

// ---- nearby ----

const UID = "11111111-2222-4333-8444-555555555555";
const OTHER_UID = "99999999-2222-4333-8444-555555555555";
const POST_ID = "aaaaaaaa-2222-4333-8444-555555555555";
const PLACE_ID = "bbbbbbbb-2222-4333-8444-555555555555";
const SB = "https://proj.supabase.co";
const ANON = "sb_publishable_ANON";
const KAKAO_KEY = "kakao-SECRET-key-qa";
const LAT = 37.5445;
const LNG = 127.0557;
const north = (m: number) => LAT + (m / 6_371_008.8) * (180 / Math.PI);
const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const TOKEN = `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ sub: UID, role: "authenticated" }))}.c2ln`;

function jres(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** PostgREST 를 흉내 낸다: RLS(토큰 주인 행만) + 쿼리의 user_id·id·post_id 필터 */
function fakeSupabase(rows: Array<Record<string, unknown>>, kakao: (url: URL) => Response) {
  const calls: string[] = [];
  const fetch: FetchLike = async (input, init) => {
    const url = new URL(String(input));
    calls.push(url.toString());
    if (url.pathname === "/auth/v1/user") return jres({ id: UID });
    if (url.hostname === "dapi.kakao.com") {
      const auth = new Headers(init?.headers).get("authorization");
      assert.equal(auth, `KakaoAK ${KAKAO_KEY}`);
      return kakao(url);
    }
    if (url.pathname === "/rest/v1/places") {
      const p = url.searchParams;
      let out = rows.filter((r) => r.user_id === UID); // RLS
      for (const [k, v] of p) {
        if (k === "select" || k === "limit") continue;
        const [op, val] = [v.slice(0, v.indexOf(".")), v.slice(v.indexOf(".") + 1)];
        out = out.filter((r) => {
          const x = r[k];
          if (op === "eq") return String(x) === val;
          if (op === "neq") return String(x) !== val;
          if (op === "gte") return typeof x === "number" && x >= Number(val);
          if (op === "lte") return typeof x === "number" && x <= Number(val);
          throw new Error(`unexpected op ${k}=${v}`);
        });
      }
      return jres(out);
    }
    throw new Error(`unexpected ${url}`);
  };
  return { fetch, calls };
}

const row = (id: string, post: string, name: string, m: number, user = UID) => ({
  id, post_id: post, user_id: user, place_name: name, address: null, category: null, lat: north(m), lng: LNG,
});
const kdoc = (name: string, m: number) => ({
  place_name: name, category_name: "음식점 > 한식", road_address_name: "서울 성동구 1", x: String(LNG), y: String(north(m)), distance: String(m),
});

function nearbyDeps(fetch: FetchLike): PlacesDeps {
  const lines: string[] = [];
  return { fetch, supabaseUrl: SB, supabaseAnonKey: ANON, kakaoRestApiKey: KAKAO_KEY, log: (l) => lines.push(l) };
}

function nearbyReq(placeId: unknown): Request {
  return new Request("http://localhost/functions/v1/places", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, apikey: ANON },
    body: JSON.stringify({ action: "nearby", placeId }),
  });
}

test("nearby 보안: 남의 장소를 기준으로 하면 404, 남의 근처 장소는 saved·제외 목록 어디에도 안 섞인다", async () => {
  const rows = [
    row(PLACE_ID, POST_ID, "내 기준", 0),
    row("cccccccc-2222-4333-8444-555555555555", "dddddddd-2222-4333-8444-555555555555", "남의 근처 가게", 50, OTHER_UID),
    row("eeeeeeee-2222-4333-8444-555555555555", "ffffffff-2222-4333-8444-555555555555", "남의 기준", 0, OTHER_UID),
  ];
  const { fetch } = fakeSupabase(rows, () => jres({ documents: [kdoc("남의 근처 가게", 50)] }));
  const ok = await handlePlaces(nearbyReq(PLACE_ID), nearbyDeps(fetch));
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.deepEqual(body.saved, []);
  assert.equal(body.suggestions[0].place_name, "남의 근처 가게"); // 남의 저장 여부가 추천 결과로 새지 않는다
  const parsed = parseNearbyBody(body)!;
  assert.equal(parsed.suggestions.length, 1);

  const other = await handlePlaces(nearbyReq("eeeeeeee-2222-4333-8444-555555555555"), nearbyDeps(fetch));
  assert.equal(other.status, 404);
  assert.equal((await other.json()).error.code, "NOT_FOUND");
});

test("nearby 입력: placeId 에 PostgREST 필터 문자열을 넣으면 외부 호출 없이 400", async () => {
  for (const bad of [`${PLACE_ID},user_id.neq.x`, `${PLACE_ID}&user_id=neq.x`, "eq.1", 42, null, `${PLACE_ID})`]) {
    const { fetch, calls } = fakeSupabase([], () => jres({ documents: [] }));
    const res = await handlePlaces(nearbyReq(bad), nearbyDeps(fetch));
    assert.equal(res.status, 400, String(bad));
    assert.ok(calls.every((u) => !u.includes("/rest/v1/") && !u.includes("kakao")), String(bad));
  }
});

test("nearby: 카카오 키는 URL·응답·로그에 없다", async () => {
  const lines: string[] = [];
  const { fetch, calls } = fakeSupabase([row(PLACE_ID, POST_ID, "내 기준", 0)], () => jres({ message: `denied ${KAKAO_KEY}` }, 401));
  const res = await handlePlaces(nearbyReq(PLACE_ID), { ...nearbyDeps(fetch), log: (l) => lines.push(l) });
  const raw = await res.text();
  assert.equal(res.status, 200);
  assert.ok(!raw.includes(KAKAO_KEY));
  assert.ok(calls.every((u) => !u.includes(KAKAO_KEY)));
  assert.ok(lines.every((l) => !l.includes(KAKAO_KEY) && !l.includes(TOKEN)), lines.join("\n"));
});

test("nearby: 이미 저장한 근처 장소는 saved 상위 5곳 밖이어도 추천에서 뺀다", async () => {
  // 1km 안에 저장한 장소가 6곳 이상이어도 6번째부터가 '담기' 추천으로 다시 나오지 않는다 (사각형 조회 행 전체를 제외)
  const rows = [row(PLACE_ID, POST_ID, "내 기준", 0)];
  for (let i = 1; i <= 6; i++) rows.push(row(`0000000${i}-2222-4333-8444-555555555555`, `0000000${i}-aaaa-4333-8444-555555555555`, `저장 ${i}`, i * 100));
  const { fetch } = fakeSupabase(rows, (u) =>
    jres({ documents: u.searchParams.get("category_group_code") === "FD6" ? [kdoc("저장 6", 600), kdoc("새 가게", 700)] : [] }),
  );
  const body = await (await handlePlaces(nearbyReq(PLACE_ID), nearbyDeps(fetch))).json();
  assert.equal(body.saved.length, 5);
  assert.deepEqual(body.suggestions.map((s: { place_name: string }) => s.place_name), ["새 가게"]);
});
