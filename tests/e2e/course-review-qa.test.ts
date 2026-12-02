// QA (독립 검증): 코스 자동 추천 1~3차 (course action, 취향 문장 한도, 방문 감지, 앱 설정).
// 계약: docs/api-contract.md "코스 만들기 — course action", "코스 활성화". 찾은 문제는 올바른 기대값의 todo 로 남겼고, 고친 뒤 실제 테스트로 바꿨다.
// DB(RLS·요금제 잠금·익명화)는 로컬 Postgres 16 컨테이너에 전체 마이그레이션을 적용해 따로 확인했다 (이 파일 범위 밖).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handlePlaces } from "../../supabase/functions/places/handler.ts";
import type { PlacesDeps } from "../../supabase/functions/places/handler.ts";
import { fakeFetch, jsonResponse, claudeResponse } from "../../supabase/functions/_shared/__tests__/fake-fetch.ts";
import type { Route } from "../../supabase/functions/_shared/__tests__/fake-fetch.ts";
import { fakeStore } from "../../supabase/functions/_shared/__tests__/fake-store.ts";
import type { FetchLike } from "../../supabase/functions/_shared/types.ts";
import {
  buildWatch, courseWatchSupported, decideGeofenceEvent, describeWatchStart, recordGeofenceEvent, regionIdentifier, courseNotificationRouteOf,
} from "../../app/src/lib/courseVisit.ts";
import { notificationRouteOf } from "../../app/src/lib/backgroundShare.ts";

const UID = "11111111-2222-4333-8444-555555555555";
const P1 = "aaaaaaaa-0000-4000-8000-000000000001";
const POST = "bbbbbbbb-0000-4000-8000-000000000001";
const SUPABASE_URL = "https://proj.supabase.co";
const ANON = "sb_publishable_ANON_QA";
const KAKAO_KEY = "kakao-QA-SECRET-course";
const CLAUDE_KEY = "sk-ant-QA-SECRET-course";

function b64url(s: string): string {
  return Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const TOKEN = `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ sub: UID, role: "authenticated" }))}.QA-sig`;

function req(body: unknown): Request {
  return new Request("http://localhost/functions/v1/places", {
    method: "POST",
    headers: { "content-type": "application/json", apikey: ANON, authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  });
}

/** 카테고리 없는 저장 장소 1곳 (배치 불가) → 4칸 모두 카카오로 채워야 하는 최악의 경우 */
function routes(kakao: () => Response, claude?: () => Response): Route[] {
  const r: Route[] = [
    [/\/auth\/v1\/user$/, () => jsonResponse({ id: UID })],
    [/\/rest\/v1\/places\?/, () => jsonResponse([{ id: P1, post_id: POST, place_name: "QA 장소", address: null, category: "한식", lat: 37.54, lng: 127.05 }])],
    [/dapi\.kakao\.com/, kakao],
  ];
  if (claude) r.push([/api\.anthropic\.com/, claude]);
  return r;
}

function deps(fetch: FetchLike, o: Partial<PlacesDeps> = {}) {
  const lines: string[] = [];
  const d: PlacesDeps = {
    fetch, supabaseUrl: SUPABASE_URL, supabaseAnonKey: ANON, kakaoRestApiKey: KAKAO_KEY,
    log: (l) => lines.push(l), now: () => new Date("2026-12-02T03:00:00Z"), ...o,
  };
  return { d, lines };
}

const body = (o: Record<string, unknown> = {}) => ({ action: "course", placeIds: [P1], slots: ["sight", "cafe"], transport: "walk", ...o });

// ---------------------------------------------------------------- 서버: 비용·한도·키 노출

test("course: 카카오가 키를 담은 오류를 돌려줘도 응답·로그에 카카오·Claude 키와 사용자 토큰이 없다", async () => {
  const { fetch } = fakeFetch(routes(
    () => new Response(`bad key ${KAKAO_KEY}`, { status: 401 }),
    () => new Response(`invalid x-api-key ${CLAUDE_KEY}`, { status: 401 }),
  ));
  const { d, lines } = deps(fetch, { anthropicApiKey: CLAUDE_KEY, store: fakeStore() });
  const res = await handlePlaces(req(body({ taste: "조용한 곳" })), d);
  assert.equal(res.status, 200);
  const text = await res.text();
  for (const secret of [KAKAO_KEY, CLAUDE_KEY, TOKEN]) {
    assert.ok(!text.includes(secret), "응답에 비밀값");
    assert.ok(lines.every((l) => !l.includes(secret)), `로그에 비밀값: ${secret.slice(0, 8)}`);
  }
});

test("course: 빈 칸 카카오 호출은 계약대로 최대 5번(볼거리 2번)이고 course 전용·search 공통 한도를 1씩 쓴다", async () => {
  const { fetch, calls } = fakeFetch(routes(() => jsonResponse({ documents: [] })));
  const store = fakeStore();
  const { d } = deps(fetch, { store });
  // 저장 장소는 한식 1곳 → lunch 만 채우고 sight·cafe·dinner 가 빈다 → AT4+CT1+CE7+FD6 = 4번
  const res = await handlePlaces(req(body({ slots: ["lunch", "sight", "cafe", "dinner"] })), d);
  assert.equal(res.status, 200);
  const kakaoCalls = calls.filter((c) => c.url.includes("dapi.kakao.com")).length;
  assert.ok(kakaoCalls <= 5, `kakao calls=${kakaoCalls}`);
  assert.equal([...store.counters.values()].reduce((a, b) => a + b, 0), 4, "course·search 의 시간·하루 카운터 각 1");
  assert.equal([...store.counters.keys()].filter((k) => k.startsWith("places-course:")).length, 2);
});

test("course: search·nearby와 같은 버킷 시간 60회를 넘으면 429 RATE_LIMITED + Retry-After, 외부 호출 없음", async () => {
  const { fetch, calls } = fakeFetch(routes(() => jsonResponse({ documents: [] })));
  const store = fakeStore();
  const { d } = deps(fetch, { store, searchLimits: { perHour: 2, perDay: 300 } });
  for (let i = 0; i < 2; i++) assert.equal((await handlePlaces(req(body()), d)).status, 200);
  const before = calls.length;
  const res = await handlePlaces(req(body()), d);
  assert.equal(res.status, 429);
  assert.equal((await res.json()).error.code, "RATE_LIMITED");
  assert.ok(res.headers.get("Retry-After"));
  // auth 확인 1번만 (장소 조회·카카오 없음)
  assert.equal(calls.length - before, 1);
});

test("course + taste: 사용자당 하루 한도를 다 쓰면 Claude를 부르지 않는다 (호출 수로 확인)", async () => {
  const { fetch, calls } = fakeFetch(routes(() => jsonResponse({ documents: [] }), () => claudeResponse('{"preferred":[],"avoid":[],"summary":"s"}')));
  const store = fakeStore();
  const { d } = deps(fetch, { store, anthropicApiKey: CLAUDE_KEY, tasteLimits: { perUserDay: 3, globalDay: 300 } });
  for (let i = 0; i < 6; i++) await handlePlaces(req(body({ taste: `취향 ${i}` })), d);
  assert.equal(calls.filter((c) => c.url.includes("anthropic")).length, 3);
});

test("course + taste: 한도 저장소가 장애면 Claude 를 부르지 않고 취향 없이 코스를 짠다 (fail-closed)", async () => {
  const { fetch, calls } = fakeFetch(routes(() => jsonResponse({ documents: [] }), () => claudeResponse('{"preferred":[],"avoid":[],"summary":"s"}')));
  const store = fakeStore();
  store.failWith = new Error("db down");
  const { d } = deps(fetch, { store, anthropicApiKey: CLAUDE_KEY, tasteLimits: { perUserDay: 1, globalDay: 1 } });
  for (let i = 0; i < 4; i++) {
    const res = await handlePlaces(req(body({ taste: "아무거나" })), d);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).course.taste.reason, "failed");
  }
  assert.equal(calls.filter((c) => c.url.includes("anthropic")).length, 0);
});

test("course + taste: 취향 문장 Claude 토큰이 관리자 비용 화면(analyze_events)에 기록된다", async () => {
  const { fetch } = fakeFetch(routes(() => jsonResponse({ documents: [] }), () => claudeResponse('{"preferred":[],"avoid":[],"summary":"s"}')));
  const store = fakeStore();
  const { d } = deps(fetch, { store, anthropicApiKey: CLAUDE_KEY });
  await handlePlaces(req(body({ taste: "조용한 곳" })), d);
  assert.equal(store.events.length, 1, "taste Claude 사용량이 어디에도 집계되지 않는다");
  const ev = store.events[0];
  assert.equal(ev.outcome, "course_taste");
  assert.equal(ev.user_id, UID);
  assert.equal(ev.platform, null);
  assert.ok(ev.claude_input_tokens > 0 || ev.claude_output_tokens > 0);
});

// ---------------------------------------------------------------- 앱: 방문 감지·알림

const COURSE = "cccccccc-0000-4000-8000-000000000001";
const STOP = "dddddddd-0000-4000-8000-000000000001";
const watch = () => buildWatch(
  { id: COURSE, title: "성수 코스", stops: [{ id: STOP, place_name: "성수 카페", lat: 37.54, lng: 127.05, review: null }] },
  "2026-12-02T01:00:00.000Z",
);

test("코스 도착 알림 data.url 은 기존 공유 알림 라우터에 걸리지 않고 코스 라우터로만 간다", () => {
  const w = watch();
  const a = decideGeofenceEvent(w, { kind: "enter", identifier: regionIdentifier(COURSE, STOP) }, new Date("2026-12-02T02:00:00Z"));
  assert.equal(a.kind, "schedule");
  if (a.kind !== "schedule") return;
  assert.equal(notificationRouteOf(a.content.data), null);
  assert.equal(courseNotificationRouteOf(a.content.data), `/course/${COURSE}?review=${STOP}`);
});

test("도착 알림은 칸마다 한 번만: 20분 머물러 알림이 나간 뒤 같은 칸에 다시 들어오면 다시 예약하지 않는다", () => {
  const w = watch();
  const id = regionIdentifier(COURSE, STOP);
  const enter = { kind: "enter", identifier: id } as const;
  const exit = { kind: "exit", identifier: id } as const;
  const t = (hm: string) => new Date(`2026-12-02T${hm}:00Z`);
  assert.equal(decideGeofenceEvent(w, enter, t("02:00")).kind, "schedule");
  const w1 = recordGeofenceEvent(w, enter, t("02:00"));
  // 같은 진입이 한 번 더 와도 예약을 다시 걸지 않는다
  assert.equal(decideGeofenceEvent(w1, enter, t("02:05")).kind, "ignore");
  // 30분 뒤 나갔다가(알림은 이미 나감) 다시 들어옴
  const w2 = recordGeofenceEvent(w1, exit, t("02:30"));
  assert.ok(w2.notified?.[STOP]);
  assert.notEqual(decideGeofenceEvent(w2, enter, t("02:40")).kind, "schedule");
  // 이탈 이벤트를 놓친 채 다시 들어와도 20분이 지났으면 알림이 나간 것으로 본다
  const w3 = recordGeofenceEvent(w1, enter, t("03:00"));
  assert.ok(w3.notified?.[STOP]);
  assert.equal(decideGeofenceEvent(w3, enter, t("03:00")).kind, "ignore");
  // 입력 상태는 바꾸지 않는다
  assert.equal(w.entered, undefined);
});

test("도착 알림: 20분 안에 나갔다 다시 들어오면 다시 예약한다 (아직 알림이 나가지 않았으므로)", () => {
  const w = watch();
  const id = regionIdentifier(COURSE, STOP);
  const w1 = recordGeofenceEvent(w, { kind: "enter", identifier: id }, new Date("2026-12-02T02:00:00Z"));
  const w2 = recordGeofenceEvent(w1, { kind: "exit", identifier: id }, new Date("2026-12-02T02:10:00Z"));
  assert.equal(w2.notified?.[STOP], undefined);
  assert.equal(decideGeofenceEvent(w2, { kind: "enter", identifier: id }, new Date("2026-12-02T02:15:00Z")).kind, "schedule");
});

test("도착 알림 시작 실패 안내에 네이티브 영어 오류 원문을 그대로 보여 주지 않는다 (Android 매니페스트 오류 등)", () => {
  const d = describeWatchStart({ ok: false, reason: "error", message: "You need to add `ACCESS_BACKGROUND_LOCATION` to the AndroidManifest" });
  assert.ok(!/[A-Za-z]{4,}/.test(d.message), d.message);
  assert.ok(!/[A-Za-z]{4,}/.test(d.title), d.title);
});

test("Android: 백그라운드 위치를 매니페스트에 넣지 않으므로 Android 에서는 감시를 시도하지 않는다 (수동 후기)", () => {
  // isAndroidBackgroundLocationEnabled=false 면 requestBackgroundPermissionsAsync 가 NoPermissionInManifestException 을 던진다
  // (node_modules/expo-location/android/.../LocationModule.kt). startCourseWatch 는 courseWatchSupported 가 false 면 바로 unavailable.
  const appJson = JSON.parse(readFileSync(new URL("../../app/app.json", import.meta.url), "utf8"));
  const plugin = (appJson.expo.plugins as unknown[]).find((p) => Array.isArray(p) && p[0] === "expo-location") as [string, Record<string, unknown>];
  assert.equal(plugin[1].isAndroidBackgroundLocationEnabled, false);
  assert.equal(courseWatchSupported("android"), false);
  assert.equal(courseWatchSupported("ios"), true);
  assert.equal(courseWatchSupported("web"), false);
  // Android 안내는 권한 이야기 없이 수동 후기로
  assert.equal(describeWatchStart({ ok: false, reason: "unavailable" }).openSettings, undefined);
  const watchSrc = readFileSync(new URL("../../app/src/lib/courseWatch.ts", import.meta.url), "utf8");
  const start = watchSrc.slice(watchSrc.indexOf("export async function startCourseWatch"));
  assert.ok(start.indexOf("courseWatchSupported(Platform.OS)") < start.indexOf("requestBackgroundPermissionsAsync"), "권한 요청보다 먼저 OS 를 확인한다");
});

test("위치 권한 거부 안내는 설정 앱 열기 버튼을 띄운다", () => {
  assert.equal(describeWatchStart({ ok: false, reason: "location_denied" }).openSettings, true);
});

test("12시간 만료 정리: 루트 레이아웃이 앱 시작·active 복귀 정리 훅을 쓰고, 로그아웃하면 감시를 끝낸다", () => {
  const layout = readFileSync(new URL("../../app/src/app/_layout.tsx", import.meta.url), "utf8");
  assert.match(layout, /useCourseWatchHousekeeping\(\)/);
  const watchSrc = readFileSync(new URL("../../app/src/lib/courseWatch.ts", import.meta.url), "utf8");
  assert.match(watchSrc, /AppState\.addEventListener\('change'/);
  assert.match(watchSrc, /currentWatchCourseId\(\)/);
  assert.match(watchSrc, /event === 'SIGNED_OUT'[\s\S]{0,80}stopCourseWatch\(\)/);
});
