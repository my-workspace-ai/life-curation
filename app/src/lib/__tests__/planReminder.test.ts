// 약속 전날·당일·정할 차례 알림과 홈의 약속 한 줄 (planReminder.ts)
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { courseNotificationRouteOf } from '../courseVisit.ts';
import { appointments, buildPlanReminders, homePlan, PLAN_REMINDER_MAX, PLAN_REMINDER_SLOTS, pollNotificationRouteOf, type PlanCourse } from '../planReminder.ts';
import type { OwnerPoll } from '../polls.ts';

const now = new Date('2026-12-03T03:00:00Z'); // 한국 12시
const C = '11111111-1111-4111-8111-111111111111';
const P = '22222222-2222-4222-8222-222222222222';
const course = (id: string, date: string | null, status: PlanCourse['status'] = 'planned'): PlanCourse => ({ id, date, status });
const option = { position: 1, place_id: 'pl', place_name: '가', address: null, category: null, lat: 1, lng: 1, naver_map_url: 'n', kakao_map_url: 'k', votes: 1 };
const poll = (over: Partial<OwnerPoll>): OwnerPoll => ({
  id: P, title: 't', shareUrl: null, region: '성수', date: null, kind: null, createdAt: '2026-12-01T00:00:00Z', closesAt: '2026-12-08T00:00:00Z', purgeAt: null,
  closed: false, decided: null, hidden: false, canReopen: false, removed: 0, voters: 0, options: [option], courseId: null, ...over,
});
const none = new Map<string, string>();
const times = (cs: PlanCourse[], ps: OwnerPoll[], at = now, visits = none) => buildPlanReminders(cs, ps, visits, at).map((r) => `${r.at.toISOString().slice(0, 16)} ${r.body}`);

test('코스: 전날 18:30과 당일 10:00(한국)에 알리고 누르면 그 코스를 연다', () => {
  assert.deepEqual(times([course(C, '2026-12-05')], []), [
    '2026-12-04T09:30 내일 약속이 있어요. 시들기 전에, 같이 가요.',
    '2026-12-05T01:00 오늘 약속이 있어요.',
  ]);
  assert.equal(courseNotificationRouteOf(buildPlanReminders([course(C, '2026-12-05')], [], none, now)[0]), `/course/${C}`);
});

test('코스: 이미 지난 시각, 지난 날짜, 날짜 없음, 다녀온 코스는 예약하지 않는다', () => {
  assert.deepEqual(times([course(C, '2026-12-04')], [], new Date('2026-12-03T10:00:00Z')), ['2026-12-04T01:00 오늘 약속이 있어요.']);
  assert.deepEqual(times([course(C, '2026-12-03'), course(C, '2026-12-02'), course(C, null), course(C, '2026-12-05', 'done'), course(C, '엉뚱')], []), []);
});

test('같은 날 약속이 여러 개면 한 번만 알리고 가까운 10개만 예약한다', () => {
  assert.equal(times([course(C, '2026-12-05'), course('b', '2026-12-05')], []).length, 2);
  const many = Array.from({ length: 14 }, (_, i) => course(`c${i}`, `2026-12-${String(5 + i).padStart(2, '0')}`));
  const r = buildPlanReminders(many, [], none, now);
  assert.equal(r.length, PLAN_REMINDER_MAX * 2);
  assert.ok(r.length <= PLAN_REMINDER_SLOTS && r.every((x, i) => i === 0 || x.at >= r[i - 1].at));
});

test('정할 차례: 약속 전날 18:30, 날짜가 없으면 마감 다음 날 10:00', () => {
  assert.deepEqual(times([], [poll({ date: '2026-12-06' })]), ['2026-12-05T09:30 아직 갈 곳을 정하지 않은 투표가 있어요.']);
  assert.deepEqual(times([], [poll({})]), ['2026-12-09T01:00 아직 갈 곳을 정하지 않은 투표가 있어요.']);
  assert.deepEqual(times([], [poll({ hidden: true }), poll({ date: '2026-12-01' }), poll({ options: [] }), poll({ closesAt: null })]), []);
  // 같은 시각의 약속 알림이 있으면 그것만
  assert.deepEqual(times([course(C, '2026-12-06')], [poll({ date: '2026-12-06' })]).length, 2);
});

test('정한 투표: 코스가 없으면 투표 날짜, 있으면 코스 날짜를 따른다', () => {
  const decided = poll({ date: '2026-12-06', closed: true, decided: 1 });
  assert.equal(buildPlanReminders([], [decided], none, now)[0].url, `lifecuration://poll/${P}`);
  assert.deepEqual(times([], [poll({ ...decided, courseId: C })]), [], '붙인 코스를 지웠거나 날짜가 없으면 투표 날짜로 알리지 않는다');
  const row = { id: C, title: '성수 약속', course_date: '2026-12-07', created_at: '2026-12-02T00:00:00Z', course_stops: [{ position: 1, place_id: 'pl', place_name: '가', address: null }] };
  assert.deepEqual(appointments([{ ...course(C, '2026-12-07'), row }], [decided], none, now).map((a) => [a.kind, a.id]), [['course', C]]);
  assert.deepEqual(times([], [decided], now, new Map([['pl', '2026-12-02T00:00:00Z']])), [], '다녀온 약속');
});

test('투표 알림의 경로는 UUID만 연다', () => {
  assert.equal(pollNotificationRouteOf({ url: `lifecuration://poll/${P}` }), `/poll/${P}`);
  for (const d of [null, {}, { url: 'lifecuration://poll/x' }, { url: `lifecuration://poll/${P}?a=1` }, { url: `https://poll/${P}` }]) assert.equal(pollNotificationRouteOf(d), null);
});

test('홈: 오늘이나 내일 약속 하나만 보여 준다', () => {
  assert.deepEqual(homePlan([course('b', '2026-12-04'), course(C, '2026-12-03')], [], none, now), { label: '오늘 약속', value: '코스를 확인해 보세요. 시들기 전에, 같이 가요.', route: `/course/${C}` });
  assert.equal(homePlan([course(C, '2026-12-04')], [], none, now)?.label, '내일 약속');
  assert.equal(homePlan([course(C, '2026-12-05')], [], none, now), null);
  assert.equal(homePlan([], [poll({ date: '2026-12-04', decided: 1, closed: true })], none, now)?.route, `/poll/${P}`);
  // 한국 자정이 지나면 오늘이 된다
  assert.equal(homePlan([course(C, '2026-12-04')], [], none, new Date('2026-12-03T15:30:00Z'))?.label, '오늘 약속');
});
