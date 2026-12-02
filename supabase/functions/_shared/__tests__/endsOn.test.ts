import { test } from "node:test";
import assert from "node:assert/strict";
import {
  captionDates,
  isRealDate,
  kstToday,
  normalizeEndsReason,
  readDeadline,
  readStoredDeadline,
  resolveEndsOn,
} from "../endsOn.ts";
import { buildUserContent, extractPlaces, normalizePlaces, SYSTEM_PROMPT } from "../claude.ts";
import { parseCachedAnalysis } from "../guard.ts";
import { rowToPlace, saveAnalysisBody } from "../posts.ts";
import { withMapLinks } from "../maps.ts";
import { claudeResponse, fakeFetch } from "./fake-fetch.ts";

// 2026-12-02 10:00 KST
const NOW = new Date("2026-12-02T01:00:00Z");

test("kstToday: UTC 15시 이후는 한국 날짜로 다음 날", () => {
  assert.deepEqual(kstToday(new Date("2026-12-31T15:30:00Z")), { year: 2027, month: 1, day: 1 });
  assert.deepEqual(kstToday(NOW), { year: 2026, month: 12, day: 2 });
});

test("isRealDate: 없는 날짜를 거른다", () => {
  assert.equal(isRealDate({ year: 2026, month: 2, day: 30 }), false);
  assert.equal(isRealDate({ year: 2028, month: 2, day: 29 }), true);
  assert.equal(isRealDate({ year: 2026, month: 13, day: 1 }), false);
});

test("captionDates: 여러 표기와 연도를 읽고 전화번호·시간은 무시", () => {
  assert.deepEqual(captionDates("12월 31일까지 팝업"), [{ year: null, month: 12, day: 31 }]);
  assert.deepEqual(captionDates("기간 12/1~12/31"), [
    { year: null, month: 12, day: 1 },
    { year: null, month: 12, day: 31 },
  ]);
  assert.deepEqual(captionDates("~2027.1.15 까지"), [{ year: 2027, month: 1, day: 15 }]);
  assert.deepEqual(captionDates("26.12.31 종료"), [{ year: 2026, month: 12, day: 31 }]);
  assert.deepEqual(captionDates("2026년 12월 24일"), [{ year: 2026, month: 12, day: 24 }]);
  assert.deepEqual(captionDates("문의 010-1234-5678, 영업 11:30~21:00"), []);
  assert.deepEqual(captionDates("13월 40일"), []);
});

test("resolveEndsOn: 캡션에 같은 월·일이 있을 때만 받는다", () => {
  const caption = "성수 크리스마스 팝업 12월 31일까지!";
  assert.equal(resolveEndsOn("2026-12-31", caption, NOW), "2026-12-31");
  // 캡션에 없는 날짜 = 지어낸 것
  assert.equal(resolveEndsOn("2026-12-25", caption, NOW), null);
  // 날짜 숫자가 없는 표현
  assert.equal(resolveEndsOn("2026-12-06", "이번 주말까지만 운영해요", NOW), null);
  assert.equal(resolveEndsOn("2027-01-31", "1월 말까지", NOW), null);
  // 형식이 아니면 버림
  assert.equal(resolveEndsOn("12월 31일", caption, NOW), null);
  assert.equal(resolveEndsOn(null, caption, NOW), null);
  assert.equal(resolveEndsOn(20261231, caption, NOW), null);
});

test("resolveEndsOn: 연도가 캡션에 없으면 서버가 정한다 (작년·올해·내년 중 분석일에 가장 가까운 날짜)", () => {
  // 모델이 연도를 틀려도 서버 규칙으로 바로잡는다
  assert.equal(resolveEndsOn("2025-12-31", "12.31까지", NOW), "2026-12-31");
  // 1월 10일은 오늘(12/2)보다 이미 지났으므로 다음 해
  assert.equal(resolveEndsOn("2026-01-10", "~1/10 까지 한정", NOW), "2027-01-10");
  // 11월 20일은 30일 안으로 지난 날짜 → 올해 (이미 끝난 마감)
  assert.equal(resolveEndsOn("2026-11-20", "11/20 종료", NOW), "2026-11-20");
});

test("resolveEndsOn: 캡션에 연도가 있으면 그 연도, ±366일 밖은 버림", () => {
  assert.equal(resolveEndsOn("2026-01-15", "2027.1.15까지", NOW), "2027-01-15");
  assert.equal(resolveEndsOn("2024-12-31", "2024.12.31 종료", NOW), null);
  // 같은 월·일이 연도 다르게 두 번 나오면 모델 연도와 맞는 쪽
  assert.equal(resolveEndsOn("2027-01-15", "작년 2026.1.15 첫 오픈, 올해는 2027.1.15까지", NOW), "2027-01-15");
});

test("resolveEndsOn 회귀: 연도 없는 날짜를 작년으로도 돌린다 (QA P1-1)", () => {
  // KST 2027-01-01에 분석한 "12월 31일까지" = 어제 끝난 행사
  assert.equal(resolveEndsOn("2026-12-31", "12월 31일까지", new Date("2026-12-31T15:00:00Z")), "2026-12-31");
});

test("resolveEndsOn 회귀: 범위 끝 날짜는 앞 날짜의 연도를 물려받는다 (QA P1-2)", () => {
  assert.equal(resolveEndsOn("2026-02-28", "2025.12.1~2.28 겨울 시즌 메뉴", NOW), "2026-02-28");
  // 모델이 연도를 다르게 내도 캡션 기준
  assert.equal(resolveEndsOn("2027-02-28", "2025.12.1~2.28 겨울 시즌 메뉴", NOW), "2026-02-28");
});

test("resolveEndsOn 회귀: 이미 끝난 월·일을 내년으로 밀지 않는다 (QA P2-1)", () => {
  assert.equal(resolveEndsOn("2026-10-31", "10월 31일까지 팝업", NOW), "2026-10-31");
});

test("captionDates: 범위의 끝 날짜 연도 상속", () => {
  assert.deepEqual(captionDates("2025.12.1~2.28"), [
    { year: 2025, month: 12, day: 1 },
    { year: 2026, month: 2, day: 28 },
  ]);
  assert.deepEqual(captionDates("2026년 12월 1일부터 12월 24일까지"), [
    { year: 2026, month: 12, day: 1 },
    { year: 2026, month: 12, day: 24 },
  ]);
  // 두 자리 숫자로 시작하는 범위를 연도로 잘못 읽지 않는다
  assert.deepEqual(captionDates("12/1-12/31"), [
    { year: null, month: 12, day: 1 },
    { year: null, month: 12, day: 31 },
  ]);
  // 범위가 아니면 물려받지 않는다
  assert.deepEqual(captionDates("2025.12.1 오픈, 2.28까지"), [
    { year: 2025, month: 12, day: 1 },
    { year: null, month: 2, day: 28 },
  ]);
});

test("resolveEndsOn: 그해에 없는 2월 29일은 버림", () => {
  assert.equal(resolveEndsOn("2027-02-29", "2/29까지", NOW), null);
});

test("normalizeEndsReason: 별칭·대소문자·공백", () => {
  assert.equal(normalizeEndsReason("popup"), "popup");
  assert.equal(normalizeEndsReason("팝업 스토어"), "popup");
  assert.equal(normalizeEndsReason("Limited"), "limited");
  assert.equal(normalizeEndsReason("기간 한정"), "limited");
  assert.equal(normalizeEndsReason("시즌 메뉴"), "seasonal");
  assert.equal(normalizeEndsReason("forever"), null);
  assert.equal(normalizeEndsReason(null), null);
});

test("readDeadline: 날짜가 검증되지 않으면 필드를 붙이지 않는다", () => {
  assert.deepEqual(readDeadline({ ends_on: null, ends_reason: "popup" }, "12/31", NOW), {});
  assert.deepEqual(readDeadline({ ends_on: "2026-12-31", ends_reason: "popup" }, "12/31", NOW), {
    ends_on: "2026-12-31",
    ends_reason: "popup",
  });
  assert.deepEqual(readDeadline({ ends_on: "2026-12-31" }, "12/31", NOW), { ends_on: "2026-12-31", ends_reason: null });
});

test("normalizePlaces: ctx가 있으면 장소별 마감을 검증해 붙이고, 없으면 예전 모양 그대로", () => {
  const caption = "1. 팝업 A (12/31까지) 2. 국밥집 B";
  const raw = {
    places: [
      { place_name: "팝업 A", ends_on: "2026-12-31", ends_reason: "popup" },
      { place_name: "국밥집 B", ends_on: "2026-12-25", ends_reason: "limited" },
    ],
  };
  const withCtx = normalizePlaces(raw, { caption, now: NOW });
  assert.equal(withCtx[0].ends_on, "2026-12-31");
  assert.equal(withCtx[0].ends_reason, "popup");
  assert.equal("ends_on" in withCtx[1], false);
  assert.equal("ends_reason" in withCtx[1], false);
  const legacy = normalizePlaces(raw);
  assert.equal("ends_on" in legacy[0], false);
});

test("프롬프트: 마감일 규칙과 오늘 날짜를 알린다", () => {
  assert.match(SYSTEM_PROMPT, /ends_on/);
  assert.match(SYSTEM_PROMPT, /추측하지 마세요/);
  assert.match(buildUserContent("캡션", "2026-12-02"), /^오늘 날짜\(한국 시간\): 2026-12-02\n/);
  assert.doesNotMatch(buildUserContent("캡션"), /오늘 날짜/);
});

test("extractPlaces: 요청에 KST 오늘 날짜, 응답의 마감일을 캡션으로 검증", async () => {
  const { fetch, calls } = fakeFetch([
    [
      /anthropic/,
      () =>
        claudeResponse(
          '{"places":[{"place_name":"성수 팝업","ends_on":"2026-12-31","ends_reason":"popup"},{"place_name":"지어낸 곳","ends_on":"2026-12-20","ends_reason":"limited"}]}',
        ),
    ],
  ]);
  const caption = "성수 팝업 ~12.31 / 지어낸 곳";
  const places = await extractPlaces(caption, { apiKey: "k", fetch, now: new Date("2026-12-01T16:00:00Z") });
  const body = JSON.parse(calls[0].init!.body as string);
  assert.match(body.messages[0].content, /오늘 날짜\(한국 시간\): 2026-12-02/);
  assert.equal(places[0].ends_on, "2026-12-31");
  assert.equal("ends_on" in places[1], false);
});

test("캐시·저장분: 저장된 마감일을 다시 읽고, 형식이 깨지면 뺀다", () => {
  assert.deepEqual(readStoredDeadline({ ends_on: "2026-12-31", ends_reason: "seasonal" }), {
    ends_on: "2026-12-31",
    ends_reason: "seasonal",
  });
  assert.deepEqual(readStoredDeadline({ ends_on: "2026-12-31T00:00:00", ends_reason: "x" }), {
    ends_on: "2026-12-31",
    ends_reason: null,
  });
  assert.deepEqual(readStoredDeadline({ ends_on: "nope" }), {});

  const cached = parseCachedAnalysis({
    caption: "c",
    thumbnailUrl: null,
    places: [{ place_name: "A", recommended_menu: [], ends_on: "2026-12-31", ends_reason: "popup" }, { place_name: "B" }],
  });
  assert.equal(cached?.places[0].ends_on, "2026-12-31");
  assert.equal(cached && "ends_on" in cached.places[1], false);

  const row = rowToPlace({ place_name: "A", ends_on: "2026-12-31", ends_reason: "limited" });
  assert.equal(row?.ends_on, "2026-12-31");
  assert.equal(row?.ends_reason, "limited");
  assert.equal("ends_on" in (rowToPlace({ place_name: "B", ends_on: null }) ?? {}), false);
});

test("saveAnalysisBody: 마감 필드를 p_places에 그대로 싣는다", () => {
  const places = withMapLinks([
    { place_name: "A", address: null, category: null, recommended_menu: [], mood: null, lat: null, lng: null, ends_on: "2026-12-31", ends_reason: "popup" },
  ]);
  const body = saveAnalysisBody({
    postKey: "youtube:A",
    sourceUrl: "https://www.youtube.com/watch?v=A",
    platform: "youtube",
    caption: "c",
    thumbnailPath: null,
    thumbnailSourceUrl: null,
    places,
  });
  const p = (body.p_places as Array<Record<string, unknown>>)[0];
  assert.equal(p.ends_on, "2026-12-31");
  assert.equal(p.ends_reason, "popup");
});

test("handleAnalyze: 검증한 마감일만 응답 places에 실린다 (그 밖의 장소는 필드 생략)", async () => {
  const { handleAnalyze } = await import("../../analyze/handler.ts");
  const { jsonResponse } = await import("./fake-fetch.ts");
  const { fetch } = fakeFetch([
    [/tiktok\.com\/oembed/, () => jsonResponse({ title: "성수 크리스마스 팝업 12/1~12/31 + 근처 국밥집" })],
    [
      /anthropic\.com/,
      () =>
        claudeResponse(
          '{"places":[{"place_name":"성수 크리스마스 팝업","ends_on":"2026-12-31","ends_reason":"팝업"},{"place_name":"국밥집","ends_on":"2026-12-24","ends_reason":"limited"}]}',
        ),
    ],
  ]);
  const res = await handleAnalyze(
    new Request("http://localhost/functions/v1/analyze", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://www.tiktok.com/@a/video/7300000000000000001" }),
    }),
    { fetch, anthropicApiKey: "k", log: () => {}, now: () => NOW },
  );
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.places[0].ends_on, "2026-12-31");
  assert.equal(body.places[0].ends_reason, "popup");
  assert.equal("ends_on" in body.places[1], false);
  // deprecated result 는 예전 다섯 필드 그대로
  assert.equal("ends_on" in body.result, false);
});
