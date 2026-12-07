// 운영 설정(app_settings) 읽기: 키·범위 일치(SQL·서버·앱), 해석, 캐시·fail-safe, analyze·places 한도 반영
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  CachedSettings,
  SETTING_SPECS,
  applyAnalyzeSettings,
  applySearchSettings,
  applyTasteSettings,
  naverListEnabled,
  parseSettingRows,
  readSettings,
  settingsFromStore,
} from "../settings.ts";
import { SETTING_SPECS as APP_SPECS } from "../../../../app/src/lib/adminSettings.ts";
import { DEFAULT_RATE_LIMITS } from "../guard.ts";
import { DEFAULT_TASTE_LIMITS } from "../courseTaste.ts";
import { DEFAULT_COURSE_LIMITS, DEFAULT_SEARCH_LIMITS, handlePlaces } from "../../places/handler.ts";
import { handleAnalyze } from "../../analyze/handler.ts";
import { PostgrestStore } from "../store.ts";
import { claudeResponse, fakeFetch, jsonResponse } from "./fake-fetch.ts";
import { fakeStore } from "./fake-store.ts";

// app_setting_specs()를 마지막으로 정의한 마이그레이션
const DIR = new URL("../../../migrations/", import.meta.url);
const MIGRATION = readdirSync(DIR).sort().map((f) => new URL(f, DIR))
  .findLast((u) => readFileSync(u, "utf8").includes("create or replace function public.app_setting_specs()"))!;

test("키·기본값·범위가 SQL app_setting_specs()·서버·앱에서 같다", () => {
  const sql = readFileSync(MIGRATION, "utf8");
  const body = sql.slice(sql.indexOf("create or replace function public.app_setting_specs()"));
  const block = body.slice(0, body.indexOf("$$;", body.indexOf("values")));
  const fromSql = Object.fromEntries(
    [...block.matchAll(/\('([a-z_.]+)',\s*(\d+),\s*(\d+),\s*(\d+)\)/g)].map((m) => [m[1], { defaultValue: +m[2], min: +m[3], max: +m[4] }]),
  );
  assert.deepEqual(fromSql, { ...SETTING_SPECS });
  assert.deepEqual({ ...APP_SPECS }, { ...SETTING_SPECS });
});

test("마지막으로 정의된 admin_list_settings()의 사용량 패턴 키가 SETTING_SPECS와 같다 (빠지면 한도 탭에서 사라진다)", () => {
  const head = "create or replace function public.admin_list_settings()";
  const sql = readdirSync(DIR).sort().map((f) => readFileSync(new URL(f, DIR), "utf8")).findLast((s) => s.includes(head))!;
  const body = sql.slice(sql.lastIndexOf(head));
  const block = body.slice(body.indexOf("select * from (values"), body.indexOf(") t (key, pattern, scope)"));
  const rows = [...block.matchAll(/\(\s*'([a-z_.]+)',\s*'[^']+'\s*\|\|\s*v_(hour|day),\s*'(global|max_subject)'\s*\)/g)];
  assert.deepEqual(rows.map((m) => m[1]).sort(), Object.keys(SETTING_SPECS).sort());
  for (const [, key, window] of rows) assert.equal(key.endsWith("_per_hour") ? "hour" : "day", window, key);
  assert.equal(block.match(/\('/g)!.length, rows.length, "읽지 못한 행이 없다");
});

test("기본값은 코드 기본 한도와 같다 (설정이 비어도 동작이 바뀌지 않게)", () => {
  assert.equal(SETTING_SPECS["analyze.global_per_day"].defaultValue, DEFAULT_RATE_LIMITS.globalPerDay);
  assert.equal(SETTING_SPECS["analyze.user_per_hour"].defaultValue, DEFAULT_RATE_LIMITS.userPerHour);
  assert.equal(SETTING_SPECS["analyze.user_per_day"].defaultValue, DEFAULT_RATE_LIMITS.userPerDay);
  assert.equal(SETTING_SPECS["analyze.anon_global_per_day"].defaultValue, DEFAULT_RATE_LIMITS.anonGlobalPerDay);
  assert.equal(SETTING_SPECS["analyze.ip_per_hour"].defaultValue, DEFAULT_RATE_LIMITS.ipPerHour);
  assert.equal(SETTING_SPECS["analyze.ip_per_day"].defaultValue, DEFAULT_RATE_LIMITS.ipPerDay);
  assert.equal(SETTING_SPECS["taste.global_per_day"].defaultValue, DEFAULT_TASTE_LIMITS.globalDay);
  assert.equal(SETTING_SPECS["taste.user_per_day"].defaultValue, DEFAULT_TASTE_LIMITS.perUserDay);
  assert.equal(SETTING_SPECS["places.search_per_hour"].defaultValue, DEFAULT_SEARCH_LIMITS.perHour);
  assert.equal(SETTING_SPECS["places.search_per_day"].defaultValue, DEFAULT_SEARCH_LIMITS.perDay);
  assert.equal(SETTING_SPECS["places.course_per_hour"].defaultValue, DEFAULT_COURSE_LIMITS.perHour);
  assert.equal(SETTING_SPECS["places.course_per_day"].defaultValue, DEFAULT_COURSE_LIMITS.perDay);
  // 한도는 1 이상 (0이면 모두 막힌다). 켜고 끄는 값(.enabled)만 0을 받는다
  for (const [key, s] of Object.entries(SETTING_SPECS)) {
    assert.ok(s.min >= (key.endsWith(".enabled") ? 0 : 1) && s.defaultValue >= s.min && s.defaultValue <= s.max, key);
  }
  assert.deepEqual({ ...SETTING_SPECS["naver_list.enabled"] }, { defaultValue: 1, min: 0, max: 1 });
});

test("naverListEnabled: 값이 없으면 켜짐, 0이면 꺼짐", () => {
  assert.equal(naverListEnabled({}), true);
  assert.equal(naverListEnabled({ "naver_list.enabled": 1 }), true);
  assert.equal(naverListEnabled({ "naver_list.enabled": 0 }), false);
  // 범위 밖 값은 parseSettingRows가 버린다 → 기본값(켜짐)
  assert.equal(naverListEnabled(parseSettingRows([{ key: "naver_list.enabled", value: 2 }])), true);
  assert.equal(naverListEnabled(parseSettingRows([{ key: "naver_list.enabled", value: 0 }])), false);
});

test("parseSettingRows: 모르는 키는 버리고 이상한 값은 직전 값(없으면 기본값), 배열이 아니면 예외", () => {
  assert.deepEqual(
    parseSettingRows([
      { key: "analyze.global_per_day", value: 300 },
      { key: "analyze.ip_per_hour", value: 0 },
      { key: "analyze.ip_per_day", value: 12.5 },
      { key: "taste.user_per_day", value: "20" },
      { key: "unknown", value: 5 },
      { key: "places.search_per_day", value: 5001 },
      null,
      { key: "places.course_per_day", value: 1 },
    ]),
    { "analyze.global_per_day": 300, "places.course_per_day": 1 },
  );
  assert.throws(() => parseSettingRows({ message: "relation does not exist" }));
  assert.throws(() => parseSettingRows(null));
  // 직전 값이 있으면 이상한 키만 유지, 행이 없는 키는 기본값으로
  assert.deepEqual(
    parseSettingRows([{ key: "analyze.ip_per_hour", value: 0 }, { key: "analyze.ip_per_day", value: 40 }], {
      "analyze.ip_per_hour": 5, "analyze.ip_per_day": 20, "taste.user_per_day": 3,
    }),
    { "analyze.ip_per_hour": 5, "analyze.ip_per_day": 40 },
  );
});

test("apply*: DB 값이 있으면 우선, 없으면 기존 값(환경변수·기본값)", () => {
  const base = { ...DEFAULT_RATE_LIMITS, anonGlobalPerDay: 100, ipPerHour: 5, ipPerDay: 20, globalPerDay: 99, userPerHour: 5, userPerDay: 20 };
  assert.deepEqual(applyAnalyzeSettings(base, {}), base);
  assert.deepEqual(applyAnalyzeSettings(base, { "analyze.global_per_day": 400 }), { ...base, globalPerDay: 400 });
  assert.deepEqual(applyAnalyzeSettings(base, { "analyze.user_per_hour": 1, "analyze.user_per_day": 2, "analyze.anon_global_per_day": 3 }), { ...base, userPerHour: 1, userPerDay: 2, anonGlobalPerDay: 3 });
  assert.deepEqual(applyTasteSettings(DEFAULT_TASTE_LIMITS, { "taste.global_per_day": 50 }), { globalDay: 50, perUserDay: 10 });
  assert.deepEqual(applySearchSettings(DEFAULT_SEARCH_LIMITS, { "places.search_per_hour": 7, "places.course_per_hour": 3 }, "search"), { perHour: 7, perDay: 300 });
  assert.deepEqual(applySearchSettings(DEFAULT_COURSE_LIMITS, { "places.search_per_hour": 7, "places.course_per_hour": 3 }, "course"), { perHour: 3, perDay: 30 });
});

test("CachedSettings: 60초 캐시, 동시 요청은 한 번만 읽기", async () => {
  let t = 0;
  let reads = 0;
  const c = new CachedSettings(async () => {
    reads++;
    return [{ key: "analyze.global_per_day", value: 200 + reads }];
  }, () => t);
  const [a, b] = await Promise.all([c.get(), c.get()]);
  assert.equal(reads, 1);
  assert.deepEqual(a, { "analyze.global_per_day": 201 });
  assert.deepEqual(b, a);
  t = 59_999;
  assert.deepEqual(await c.get(), { "analyze.global_per_day": 201 });
  t = 60_000;
  assert.deepEqual(await c.get(), { "analyze.global_per_day": 202 });
  assert.equal(reads, 2);
});

test("CachedSettings: 읽기 실패면 마지막 값 유지(없으면 빈 값 = 기본값), 15초 동안 다시 읽지 않음", async () => {
  let t = 0;
  let fail = true;
  let reads = 0;
  const lines: string[] = [];
  const c = new CachedSettings(async () => {
    reads++;
    if (fail) throw new Error("PostgREST HTTP 404 relation app_settings does not exist");
    return [{ key: "taste.global_per_day", value: 30 }];
  }, () => t, (l) => lines.push(l));
  assert.deepEqual(await c.get(), {});
  assert.match(lines[0], /^\[settings\] read=error keep=default/);
  t = 10_000;
  assert.deepEqual(await c.get(), {});
  assert.equal(reads, 1, "백오프 중에는 다시 읽지 않는다");
  fail = false;
  t = 15_001;
  assert.deepEqual(await c.get(), { "taste.global_per_day": 30 });
  fail = true;
  t = 80_000;
  assert.deepEqual(await c.get(), { "taste.global_per_day": 30 }, "실패해도 마지막 값");
  assert.match(lines.at(-1)!, /keep=last/);
});

test("CachedSettings: 200이지만 배열이 아니면 실패로 보고 마지막 값 유지, 값 하나만 이상하면 그 키만 직전 값", async () => {
  let t = 0;
  let body: unknown = [{ key: "analyze.ip_per_hour", value: 5 }, { key: "taste.user_per_day", value: 3 }];
  const lines: string[] = [];
  const c = new CachedSettings(async () => body, () => t, (l) => lines.push(l));
  const first = await c.get();
  body = { message: "unexpected" };
  t = 60_000;
  assert.deepEqual(await c.get(), first);
  assert.match(lines.at(-1)!, /keep=last/);
  body = [{ key: "analyze.ip_per_hour", value: null }, { key: "taste.user_per_day", value: 4 }];
  t = 80_000;
  assert.deepEqual(await c.get(), { "analyze.ip_per_hour": 5, "taste.user_per_day": 4 });
  body = [];
  t = 150_000;
  assert.deepEqual(await c.get(), {}, "행이 사라지면 기본값");
});

test("readSettings: 소스가 없거나 예외를 던져도 빈 값", async () => {
  assert.deepEqual(await readSettings(null), {});
  assert.deepEqual(await readSettings({ get: () => Promise.reject(new Error("x")) }), {});
});

test("settingsFromStore + PostgrestStore.readSettings: service_role로 app_settings key,value만 읽는다", async () => {
  const f = fakeFetch([[/\/rest\/v1\/app_settings/, () => jsonResponse([{ key: "analyze.ip_per_day", value: 50 }])]]);
  const store = new PostgrestStore({ supabaseUrl: "https://ref.supabase.co", serviceRoleKey: "sb_secret_X", fetch: f.fetch });
  const src = settingsFromStore(store, () => {});
  assert.ok(src);
  assert.deepEqual(await src.get(), { "analyze.ip_per_day": 50 });
  assert.equal(f.calls[0].url, "https://ref.supabase.co/rest/v1/app_settings?select=key,value");
  assert.equal(f.calls[0].init?.method, "GET");
  assert.equal(settingsFromStore(fakeStore(), () => {}), null, "readSettings가 없는 저장소면 설정 없음");
});

// ---------------------------------------------------------------- 핸들러 반영

function analyzeSetup(settings: { get(): Promise<Record<string, number>> } | null) {
  const f = fakeFetch([
    [/tiktok\.com\/oembed/, () => jsonResponse({ title: "성수 파스타집" })],
    [/anthropic\.com/, () => claudeResponse('{"places":[]}')],
  ]);
  const store = fakeStore();
  return {
    store,
    call: (id: string) =>
      handleAnalyze(
        new Request("http://localhost/functions/v1/analyze", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7" },
          body: JSON.stringify({ url: `https://www.tiktok.com/@a/video/${id}` }),
        }),
        {
          fetch: f.fetch,
          anthropicApiKey: "sk-ant-test",
          youtubeApiKey: undefined,
          hikerapiKey: undefined,
          log: () => {},
          store,
          limits: DEFAULT_RATE_LIMITS,
          settings,
          now: () => new Date("2026-12-01T01:10:00Z"),
          background: () => {},
        },
      ),
  };
}

test("analyze: 관리자가 낮춘 전체 하루 한도가 바로 카운터 limit으로 쓰인다", async () => {
  const { call, store } = analyzeSetup({ get: async () => ({ "analyze.global_per_day": 1 }) });
  assert.equal((await call("7300000000000000001")).status, 200);
  const res = await call("7300000000000000002");
  assert.equal(res.status, 429);
  assert.match((await res.json()).error.message, /서비스 전체/);
  assert.equal(store.counters.get("global:d:2026-12-01"), 1);
});

test("analyze: 설정을 못 읽으면 코드 기본 한도로 계속 동작 (fail-safe)", async () => {
  const { call } = analyzeSetup({ get: () => Promise.reject(new Error("db down")) });
  for (let i = 0; i < 3; i++) assert.equal((await call(`730000000000000001${i}`)).status, 200);
});

test("places search: 관리자 설정의 시간 한도가 사용자 카운터에 반영된다", async () => {
  const UID = "11111111-2222-4333-8444-555555555555";
  const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const token = `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ sub: UID, role: "authenticated" }))}.c2ln`;
  const { fetch } = fakeFetch([
    [/\/auth\/v1\/user$/, () => jsonResponse({ id: UID })],
    [/kakao/, () => jsonResponse({ documents: [] })],
  ]);
  const store = fakeStore();
  const d = {
    fetch,
    supabaseUrl: "https://proj.supabase.co",
    supabaseAnonKey: "sb_publishable_ANON",
    kakaoRestApiKey: "kakao-key",
    store,
    settings: { get: async () => ({ "places.search_per_hour": 1 }) },
    log: () => {},
    now: () => new Date("2026-12-02T01:10:00Z"),
  };
  const req = (q: string) =>
    new Request("http://localhost/functions/v1/places", {
      method: "POST",
      headers: { "content-type": "application/json", apikey: "sb_publishable_ANON", authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: "search", query: q }),
    });
  assert.equal((await handlePlaces(req("a"), d)).status, 200);
  assert.equal((await handlePlaces(req("b"), d)).status, 429);
});
