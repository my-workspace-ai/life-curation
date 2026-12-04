// 약속 전날·당일·정할 차례 알림과 홈의 약속 한 줄 (planReminder.ts)
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { courseNotificationRouteOf } from '../courseVisit.ts';
import { appointments, buildPlanReminders, homeMissed, laterKey, missedPlaceIds, parseLater, PLAN_REMINDER_MAX, PLAN_REMINDER_SLOTS, pollNotificationRouteOf, withLater, type PlanCourse } from '../planReminder.ts';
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
    '2026-12-06T02:00 어제 약속, 다녀왔나요?',
  ]);
  assert.equal(courseNotificationRouteOf(buildPlanReminders([course(C, '2026-12-05')], [], none, now)[0]), `/course/${C}`);
});

test('코스: 이미 지난 시각, 지난 날짜, 날짜 없음, 다녀온 코스는 예약하지 않는다', () => {
  assert.deepEqual(times([course(C, '2026-12-04')], [], new Date('2026-12-03T10:00:00Z')), ['2026-12-04T01:00 오늘 약속이 있어요.', '2026-12-05T02:00 어제 약속, 다녀왔나요?']);
  assert.deepEqual(times([course(C, '2026-12-02'), course(C, '2026-12-01'), course(C, null), course(C, '2026-12-05', 'done'), course(C, '엉뚱')], []), []);
});

test('같은 날 약속이 여러 개면 한 번만 알리고 가까운 10개만 예약한다', () => {
  assert.equal(times([course(C, '2026-12-05'), course('b', '2026-12-05')], []).length, 3);
  const many = Array.from({ length: 14 }, (_, i) => course(`c${i}`, `2026-12-${String(5 + i).padStart(2, '0')}`));
  const r = buildPlanReminders(many, [], none, now);
  assert.equal(r.length, PLAN_REMINDER_MAX * 3);
  assert.ok(r.length <= PLAN_REMINDER_SLOTS && r.every((x, i) => i === 0 || x.at >= r[i - 1].at));
});

test('정할 차례: 약속 전날 18:30, 날짜가 없으면 마감 다음 날 10:00', () => {
  assert.deepEqual(times([], [poll({ date: '2026-12-06' })]), ['2026-12-05T09:30 아직 갈 곳을 정하지 않은 투표가 있어요.']);
  assert.deepEqual(times([], [poll({})]), ['2026-12-09T01:00 아직 갈 곳을 정하지 않은 투표가 있어요.']);
  assert.deepEqual(times([], [poll({ hidden: true }), poll({ date: '2026-12-01' }), poll({ options: [] }), poll({ closesAt: null })]), []);
  // 같은 시각의 약속 알림이 있으면 그것만
  assert.deepEqual(times([course(C, '2026-12-06')], [poll({ date: '2026-12-06' })]).length, 3);
});

test('정한 투표: 코스가 없으면 투표 날짜, 있으면 코스 날짜를 따른다', () => {
  const decided = poll({ date: '2026-12-06', closed: true, decided: 1 });
  assert.equal(buildPlanReminders([], [decided], none, now)[0].url, `lifecuration://poll/${P}`);
  assert.deepEqual(times([], [poll({ ...decided, courseId: C })]), [], '붙인 코스를 지웠거나 날짜가 없으면 투표 날짜로 알리지 않는다');
  const row = { id: C, title: '성수 약속', course_date: '2026-12-07', created_at: '2026-12-02T00:00:00Z', course_stops: [{ position: 1, place_id: 'pl', place_name: '가', address: null }] };
  assert.deepEqual(appointments([{ ...course(C, '2026-12-07'), row }], [{ ...decided, courseId: undefined }], none, now).map((a) => [a.kind, a.id]), [['course', C]]);
  assert.deepEqual(times([], [decided], now, new Map([['pl', '2026-12-02T00:00:00Z']])), [], '다녀온 약속');
});

test('다음 날 11시: 오늘과 어제의 약속, 다녀왔거나 다음에 가기로 했으면 묻지 않는다', () => {
  assert.deepEqual(times([course(C, '2026-12-03')], []), ['2026-12-04T02:00 어제 약속, 다녀왔나요?']);
  const morning = new Date('2026-12-04T00:30:00Z'); // 다음 날 9:30에 다시 예약해도 남는다
  assert.deepEqual(times([course(C, '2026-12-03')], [], morning), ['2026-12-04T02:00 어제 약속, 다녀왔나요?']);
  assert.deepEqual(times([course(C, '2026-12-03', 'done')], [], morning), []);
  const later = new Set([laterKey(C, '2026-12-03')]);
  assert.deepEqual(buildPlanReminders([course(C, '2026-12-03')], [], none, now, later), []);
  // 같은 날 다른 약속이 남았으면 그것을 연다
  assert.equal(buildPlanReminders([course(C, '2026-12-03'), course(P, '2026-12-03')], [], none, now, later)[0].url, `lifecuration://course/${P}`);
  const all = [...buildPlanReminders([course(C, '2026-12-05')], [poll({ date: '2026-12-08', closed: true, decided: 1 })], none, now)];
  assert.ok(all.every((r) => !r.body.includes('가 봤') && !r.body.includes('성수')));
});

test('홈: 지난 1~3일의 약속 하나를 묻고 다녀왔거나 다음에 가기로 했거나 4일째면 묻지 않는다', () => {
  const at = (d: string) => new Date(`2026-12-${d}T03:00:00Z`);
  const ask = (d: string, cs = [course(C, '2026-12-03')], later: ReadonlySet<string> = new Set()) => homeMissed(cs, [], none, later, at(d));
  assert.equal(ask('03'), null);
  assert.deepEqual(ask('04'), { label: '어제 약속, 다녀왔나요?', route: `/course/${C}`, id: C, date: '2026-12-03' });
  assert.equal(ask('05')?.label, '지난 약속, 다녀왔나요?');
  assert.equal(ask('06')?.label, '지난 약속, 다녀왔나요?');
  assert.equal(ask('07'), null);
  assert.equal(ask('04', [course(C, '2026-12-03', 'done')]), null);
  assert.equal(ask('04', undefined, new Set([laterKey(C, '2026-12-03')])), null);
  assert.equal(ask('04', undefined, new Set([laterKey(C, '2026-12-01')]))?.route, `/course/${C}`, '날짜를 바꾸면 다시 묻는다');
  assert.equal(ask('05', [course(C, '2026-12-02'), course(P, '2026-12-04')])?.route, `/course/${P}`);
});

test('홈: 지난 투표는 가 봤어요로 닫히고, 코스가 있으면 코스와 함께 닫힌다', () => {
  const at = new Date('2026-12-07T03:00:00Z');
  const decided = poll({ date: '2026-12-06', closed: true, decided: 1 });
  const visits = new Map([['pl', '2026-12-06T09:00:00Z']]);
  assert.equal(homeMissed([], [decided], none, new Set(), at)?.route, `/poll/${P}`);
  assert.equal(homeMissed([], [decided], visits, new Set(), at), null);
  assert.equal(homeMissed([], [poll({ date: '2026-12-06' })], none, new Set(), at), null, '정하지 않은 투표');
  assert.equal(homeMissed([course(C, '2026-12-06')], [poll({ ...decided, courseId: C })], none, new Set(), at)?.route, `/course/${C}`);
  assert.equal(homeMissed([course(C, '2026-12-06')], [poll({ ...decided, courseId: C })], visits, new Set(), at), null);
  assert.deepEqual(missedPlaceIds([decided], at), ['pl']);
  assert.deepEqual(missedPlaceIds([decided], new Date('2026-12-10T03:00:00Z')), []);
});

test('다음에 갈게요: 정한 투표도 홈과 다음 날 알림에서 더 묻지 않고, 날짜를 바꾸면 다시 묻는다', () => {
  const at = new Date('2026-12-07T01:00:00Z');
  const decided = poll({ date: '2026-12-06', closed: true, decided: 1 });
  const asked = homeMissed([], [decided], none, new Set(), at);
  assert.deepEqual([asked?.id, asked?.date], [P, '2026-12-06']);
  const later = new Set([laterKey(asked!.id, asked!.date)]);
  assert.equal(homeMissed([], [decided], none, later, at), null);
  assert.deepEqual(buildPlanReminders([], [decided], none, at).map((r) => r.body), ['어제 약속, 다녀왔나요?']);
  assert.deepEqual(buildPlanReminders([], [decided], none, at, later), []);
  assert.equal(homeMissed([], [poll({ ...decided, date: '2026-12-05' })], none, later, at)?.route, `/poll/${P}`);
  assert.equal(homeMissed([course(C, '2026-12-06')], [decided], none, new Set([laterKey(C, '2026-12-06')]), at)?.route, `/poll/${P}`);
});

test('다음에 갈게요: 넣고 빼고, 오래된 것과 깨진 값은 버린다', () => {
  const key = laterKey(C, '2026-12-03');
  const raw = withLater(JSON.stringify(['x:2026-10-01', 'y', 3]), key, true, now);
  assert.deepEqual([...parseLater(raw)], [key]);
  assert.deepEqual([...parseLater(withLater(raw, key, false, now))], []);
  assert.equal(parseLater('{').size, 0);
  assert.equal(parseLater(null).size, 0);
});

test('투표 알림의 경로는 UUID만 연다', () => {
  assert.equal(pollNotificationRouteOf({ url: `lifecuration://poll/${P}` }), `/poll/${P}`);
  for (const d of [null, {}, { url: 'lifecuration://poll/x' }, { url: `lifecuration://poll/${P}?a=1` }, { url: `https://poll/${P}` }]) assert.equal(pollNotificationRouteOf(d), null);
});
