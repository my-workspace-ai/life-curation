// 투표 링크에 붙은 코스: 웹 화면 글자(web/poll/public/course.js)와 안전 규칙
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const webUrl = (f: string) => new URL(`../../web/poll/public/${f}`, import.meta.url);
const web = (f: string) => readFileSync(webUrl(f), "utf8");
const { courseView, dateText, distanceText, planView, timeText, today } = await import(webUrl("course.js").href);

const stop = (o: object = {}) => ({ slot: "lunch", place_name: "파스타집", category: "양식", address: "서울", naver_map_url: "https://map.naver.com/a", kakao_map_url: "https://map.kakao.com/a", leg_distance_m: null, ...o });
const poll = (course: unknown, o: object = {}) => ({ closed: true, decided: 0, course, ...o });

test("코스: 순서대로 칸과 다음 장소까지 거리", () => {
  const v = courseView(poll({ date: "2026-12-05", transport: "walk", total_distance_m: 1640, stops: [stop(), stop({ slot: "cafe", place_name: "카페", category: null, address: null, leg_distance_m: 640 }), stop({ slot: "dinner", leg_distance_m: 1000 })] }));
  assert.equal(v.summary, "3곳 · 걸어서 · 직선거리로 모두 1.6km");
  assert.deepEqual(v.stops.map((s: { slot: string; meta: string; next: string | null }) => [s.slot, s.meta, s.next]), [
    ["점심", "양식 · 서울", "다음 장소까지 직선거리로 640m"], ["카페", "", "다음 장소까지 직선거리로 1.0km"], ["저녁", "양식 · 서울", null],
  ]);
  const one = courseView(poll({ date: null, transport: "car", total_distance_m: 0, stops: [stop()] }));
  assert.deepEqual([one.summary, one.stops[0].next], ["자동차로", null]);
});

test("코스: 정하지 않았거나 모양이 다르거나 예전 서버면 투표 화면 그대로", () => {
  const c = { date: null, transport: "walk", total_distance_m: 0, stops: [stop()] };
  for (const p of [poll(undefined), poll(null), poll(c, { closed: false }), poll(c, { decided: null }), poll({ ...c, stops: [] }), poll({ ...c, stops: "x" }),
    poll({ ...c, stops: [stop(), stop({ slot: "x" })] }), poll({ ...c, stops: [stop({ place_name: "" })] }), poll({ ...c, stops: [null] })]) assert.equal(courseView(p), null);
  assert.deepEqual([dateText("2026-02-31"), dateText(null), dateText("2026-12-05<b>")], [null, null, null]);
  assert.deepEqual([distanceText(0), distanceText(999), distanceText(15400)], ["0m", "999m", "15.4km"]);
});

test("약속: 정한 곳과 날짜, 내일·오늘·지난 약속, 앱에서 열기", () => {
  const opt = { position: 0, place_name: "파스타집" };
  const at = (o: object, on = "2026-12-04") => planView({ closed: true, decided: 0, options: [opt], decided_title: "성수 약속", plan_date: "2026-12-05", date: "2026-12-05", ...o }, on);
  assert.deepEqual([at({}).title, at({}).date, at({}).place, at({}).dayText, at({}).canOpenApp], ["성수 약속", "12월 5일 (토)", opt, "내일이에요", true]);
  assert.deepEqual(["2026-12-03", "2026-12-05", "2026-12-06"].map((d) => at({}, d).dayText), [null, "오늘이에요", "지난 약속이에요"]);
  assert.equal(at({}, "2026-12-06").canOpenApp, false);
  assert.equal(at({ plan_date: "2027-01-01" }, "2026-12-31").dayText, "내일이에요");
  assert.deepEqual([at({ plan_date: null }).date, at({ plan_date: null }).dayText, at({ plan_date: null }).canOpenApp], ["날짜는 아직 정하지 않았어요", null, true]);
  // 예전 서버: 날짜는 코스, 투표 순으로 읽고 앱에서 열기를 숨긴다
  const old = planView({ closed: true, decided: 0, options: [opt], date: "2026-12-07", course: { date: "2026-12-05" } }, "2026-12-01");
  assert.deepEqual([old.title, old.date, old.canOpenApp], ["그럼, 같이 가요", "12월 5일 (토)", false]);
  assert.equal(planView({ closed: true, decided: 0, options: [opt], date: "2026-12-07" }, "2026-12-01").date, "12월 7일 (월)");
  for (const o of [{ decided: null }, { closed: false }, { decided: 3 }, { options: null }]) assert.equal(at(o), null);
  assert.deepEqual([today(Date.parse("2026-12-04T14:59:00Z")), today(Date.parse("2026-12-04T15:00:00Z"))], ["2026-12-04", "2026-12-05"]);
});

test("웹: 문구와 앱 링크", () => {
  const js = web("app.js");
  assert.ok(!/\((으|이|을|은|과)\)/.test(js + web("course.js") + web("index.html")), "조사 괄호");
  assert.match(js, /href: `lifecuration:\/\/poll\/received\?token=\$\{token\}`/);
  for (const f of ["app.js", "privacy.html"]) assert.match(web(f), /104일/);
  assert.ok(!/만든 지 14일이 지나면 투표를 열 수 없고/.test(js));
});

test("웹: 코스도 textContent로만 그리고 펼친 결과를 유지하며 외부 자원이 없다", () => {
  const js = web("app.js") + web("course.js");
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/.test(js));
  assert.match(web("app.js"), /import \{ courseView, planView, today \} from '\.\/course\.js';/);
  assert.match(web("app.js"), /querySelector\('details'\)\?\.open/);
  assert.ok(!/https?:\/\//.test(web("course.js")));
  assert.match(web("privacy.html"), /코스를 붙이면/);
});

test("약속: 시간과 바로 약속, 취소", () => {
  const opt = { position: 0, place_name: "파스타집" };
  const at = (o: object) => planView({ closed: true, decided: 0, options: [opt], decided_title: "성동구 약속", plan_date: "2026-12-05", ...o }, "2026-12-04");
  assert.deepEqual([at({ plan_time: "18:30" }).date, at({ plan_time: null }).date, at({}).date, at({ plan_time: "x" }).date], ["12월 5일 (토) 18:30", ...Array(3).fill("12월 5일 (토)")]);
  assert.deepEqual([at({ plan_date: null, plan_time: "18:30" }).date, at({ direct: true }).direct, at({}).direct], ["날짜는 아직 정하지 않았어요", true, false]);
  assert.deepEqual(["00:00", "00:05", "09:30", "12:00", "23:55", "24:00", "18:31", null].map(timeText), ["00:00", "00:05", "09:30", "12:00", "23:55", null, null, null]);
  const js = web("app.js");
  assert.match(js, /if \(poll\.cancelled === true\) return problem\('취소된 약속이에요'/);
  assert.match(js, /plan\.direct \? null : el\('details'/);
  for (const f of ["privacy.html"]) assert.match(web(f), /취소/);
});
