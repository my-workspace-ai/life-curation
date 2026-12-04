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

// ---- 같은 달의 범위와 먼 미래 ----

test("captionDates: 끝 날짜에 달이 없는 범위", () => {
  const ends = (caption: string) => captionDates(caption).map((d) => [d.year, d.month, d.day].filter((n) => n !== null).join("."));
  for (const c of ["12월 5일~31일 팝업", "12/5~31 운영", "12.5(토)-31(목)", "12월 5일부터 31일까지", "12월 5일(토) ~ 31일(목)", "12.5. ~ 31. 성수", "12/5~31 10:00-20:00", "12/5 – 31 시즌 메뉴", "12월 5일~31일, 무료"]) {
    assert.deepEqual(ends(c), ["12.5", "12.31"], c);
  }
  assert.deepEqual(ends("2026.12.5~31"), ["2026.12.5", "2026.12.31"]);
  assert.deepEqual(ends("12월 5일~25일, 27일~31일"), ["12.5", "12.25"]);
  // 시각, 가격, 인원, 기간, 뒤집힌 날짜는 범위의 끝이 아니다
  for (const c of ["12/1 ~ 21:00", "12/1 ~ 21시", "12월 1일~3만원", "12월 1일~3만 원", "12월 1일 ~ 30명", "12월 1일~20% 할인", "12월 1일부터 3일간", "12월 1일부터 14일 동안", "12/10~5", "12/1~40", "12/1~2층", "12/1~31분"]) {
    assert.ok(!ends(c).some((d) => d !== "12.1" && d !== "12.10"), `${c}: ${ends(c)}`);
  }
  assert.deepEqual(ends("1~3만원"), []);
  assert.deepEqual(ends("3-5-10"), ["3.5"]);
  assert.deepEqual(ends("12/1~12/31"), ["12.1", "12.31"]);
  // 요일이 붙어도 앞 날짜의 연도를 물려받는다
  assert.deepEqual(ends("2025.12.1(월) ~ 2.28(토)"), ["2025.12.1", "2026.2.28"]);
});

test("resolveEndsOn: 같은 달 범위의 끝 날짜를 받는다", () => {
  for (const c of ["12월 5일~31일 팝업", "12/1~31 운영", "12.1(월)-31(수)"]) assert.equal(resolveEndsOn("2026-12-31", c, NOW), "2026-12-31", c);
  assert.equal(resolveEndsOn("2026-12-25", "12월 5일부터 25일까지", NOW), "2026-12-25");
  assert.equal(resolveEndsOn("2026-12-21", "12/1 ~ 21:00", NOW), null);
});

test("resolveEndsOn: 연도 없는 범위는 시작일의 해를 먼저 정한다", () => {
  const at = (raw: string, c: string, day: string) => resolveEndsOn(raw, c, new Date(`${day}T03:00:00Z`));
  for (const [want, c, day] of [
    ["2026-12-31", "6월 1일~12월 31일", "2026-06-01"], ["2026-12-31", "팝업 6/1-12/31", "2026-06-01"], ["2026-10-31", "3월 1일 ~ 10월 31일", "2026-03-02"],
    ["2027-05-31", "12.4~5.31", "2026-12-04"], ["2027-05-31", "전시 12.4(금)~5.31(월)", "2026-12-04"], ["2027-04-30", "12월 1일~4월 30일", "2026-12-04"],
    ["2026-06-30", "3월 1일~6월 30일", "2026-01-10"], ["2026-01-31", "12.25~1.31", "2026-02-03"], ["2027-01-03", "12월 20일~1월 3일", "2026-12-04"],
    ["2026-05-20", "팝업 5/10~5/20", "2026-12-02"], // 지난 5월 글을 12월에 분석
    ["2026-05-20", "팝업 5/10~20", "2026-12-02"],
    // 시작일이 없으면 가장 가까운 해
    ["2026-12-31", "~12월 31일", "2026-07-03"], ["2026-09-30", "전시 ~9월 30일", "2026-05-01"], ["2026-08-31", "여름 한정 8/31까지", "2026-04-20"], ["2027-04-03", "4월 3일까지", "2026-12-04"],
  ]) assert.equal(at(want, c, day), want, c);
  // 오늘을 포함하는 구간, 없으면 가까운 구간
  for (const [want, c, day] of [
    ["2026-04-20", "팝업 4/10~4/20", "2026-12-02"], ["2026-05-20", "팝업 5/10~5/20", "2026-12-04"], ["2026-05-05", "4월 5일~5월 5일", "2026-12-04"],
    ["2026-12-31", "1월 1일~12월 31일", "2026-12-04"], ["2026-12-25", "3/15~12/25", "2026-12-04"], ["2026-11-30", "4월 1일~11월 30일", "2026-12-04"],
    ["2026-10-31", "3/1~10/31", "2026-11-10"], ["2026-12-25", "12월 1일~25일", "2026-07-20"], ["2027-01-30", "1월 15일~30일", "2026-12-04"],
    ["2027-04-30", "5/1~4/30", "2026-12-04"],
  ]) assert.equal(at(want, c, day), want, c);
  assert.equal(at("2028-02-29", "2/29까지", "2027-05-01"), null); // 200일보다 먼 미래
  assert.equal(resolveEndsOn("2027-05-20", "2027.5.10~5.20", NOW), "2027-05-20"); // 연도가 적혀 있으면 그대로
});

test("captionDates: 시각, 개수, 가격을 범위의 끝으로 읽지 않는다", () => {
  for (const c of ["12/5 ~ 11 pm", "12/5 ~ 11PM", "12/5 ~ 11 a.m.", "12월 5일 - 20여개", "12월 5일 ~ 20 여개", "4.5~10달러", "4.5~10 달러", "4.5~10유로", "12월 5일 ~ 20kg"]) {
    assert.equal(captionDates(c).length, 1, c);
  }
  assert.equal(captionDates("12/5~11 popup").length, 2);
});

test("captionDates: 가격, 주차, 단위가 붙은 점 표기 범위는 날짜가 아니다", () => {
  for (const c of ["주차 3.5-20m", "가격 1.2~15", "가격: 2.5~3.5", "커피 2.5~3.5만원", "높이 3.5~4.5 m"]) assert.deepEqual(captionDates(c), [], c);
  for (const c of ["12.5~25", "12.5~12.31", "2026.12.5~31", "12.5~25 만나요", "12.5~25 천호점", "12.5~25 명동", "12.5~12.31 msg", "주차 가능 12.5~25", "12.5(토)~31(목)"]) assert.equal(captionDates(c).length, 2, c);
});
