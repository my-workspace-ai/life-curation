// 같은 동네의 약속 두 개가 한 코스로 섞이지 않는다
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { homeAppointments } from '../homeNext.ts';
import { appointments, buildPlanReminders, planTimes, type PlanCourse } from '../planReminder.ts';
import { clearOwnCourses, ownCourseId, pollIdOfOwnCourse, readOwnCourses, setOwnCourse, writeOwnCourses } from '../ownCourses.ts';
import { courseOfPoll, loosePlans, planOfCourse, replacedCourses, sameCourse, toOwnerPoll, usedByOther, unsentCourse, type OwnerPoll, type PollOption } from '../polls.ts';

const NOW = new Date('2026-12-04T03:00:00Z');
const none = new Map<string, string>();
const opt = (place_name: string): PollOption => ({ position: 0, votes: 0, place_id: place_name, place_name, address: null, category: null, lat: 37, lng: 127, naver_map_url: 'n', kakao_map_url: 'k' });
const poll = (id: string, o: Partial<OwnerPoll>): OwnerPoll => ({
  id, title: '성동구 약속', shareUrl: null, region: '성동구', date: null, kind: null, createdAt: '2026-12-04T00:00:00Z', closesAt: null, purgeAt: null,
  closed: true, decided: 0, hidden: false, canReopen: false, removed: 0, voters: 0, direct: true, planTime: null, options: [opt('로우키')], ...o,
});
const row = (id: string, date: string) => ({
  id, title: '성동구 약속', course_date: date, created_at: '2026-12-04T01:00:00Z', status: 'planned',
  course_stops: ['밀로 파스타', '서울숲', '로우키'].map((place_name, position) => ({ position, place_name, address: null })),
});
const course = (id: string, date: string): PlanCourse => ({ id, date, status: 'planned', row: row(id, date) });
// 12월 5일 로우키 약속을 보낸 뒤, 로우키가 세 번째인 12월 12일 코스 약속을 보냈다
const first = poll('first', { planDate: '2026-12-05', planTime: '19:00', courseId: null });
const second = poll('second', { planDate: '2026-12-12', courseId: 'c2', options: [opt('밀로 파스타')] });
const polls = [second, first];
const courses = [course('c2', '2026-12-12')];
const rows = courses.map((c) => c.row);

test('두 약속이 같은 장소를 가져도 홈, 알림, 코스 탭에 따로 남는다', () => {
  assert.deepEqual(appointments(courses, polls, none, NOW).map((a) => `${a.kind}/${a.id}`), ['poll/first', 'course/c2']);
  assert.deepEqual(homeAppointments(courses, polls, none, null, null, NOW).lines.map((l) => l.route), ['/poll/first', '/course/c2']);
  assert.deepEqual(loosePlans(polls, none, rows, NOW).map((p) => p.id), ['first']);
  assert.ok(buildPlanReminders(courses, polls, none, NOW).some((r) => r.url.endsWith('/poll/first')));
});

test('두 번째 약속의 시간과 코스를 첫 약속이 가져가지 않는다', () => {
  const same = [course('c2', '2026-12-05')];
  assert.equal(planTimes(same, [first, { ...second, planDate: '2026-12-05' }]).get('c2'), undefined);
  assert.equal(courseOfPoll(rows, first, opt('로우키'), polls), null);
  assert.equal(planOfCourse([first], { id: 'c2', title: '성동구 약속', stops: [{ place_name: '로우키', address: null }] }), null);
});

test('코스 id를 모르는 서버: 두 약속이 다 맞으면 날짜가 같은 약속의 것이다', () => {
  const old = [second, first].map((p) => ({ ...p, courseId: undefined, planDate: undefined, date: p.planDate ?? null }));
  assert.equal(courseOfPoll(rows, old[1], opt('로우키'), old), null);
  assert.equal(courseOfPoll(rows, old[0], opt('밀로 파스타'), old)?.id, 'c2');
  assert.deepEqual(appointments(courses, old, none, NOW).map((a) => a.id), ['first', 'c2']);
  const tied = old.map((p) => ({ ...p, date: '2026-12-12' }));
  assert.equal(courseOfPoll(rows, tied[1], opt('로우키'), tied), null);
  assert.equal(courseOfPoll(rows, old[1], opt('로우키'), [old[1]])?.id, 'c2', '맞는 약속이 하나면 쓴다');
  assert.equal(courseOfPoll(rows, old[1], opt('로우키'), [old[1], second]), null, '다른 약속에 붙은 코스');
});

test('저장만 한 코스는 기기가 기억한 약속의 것이다', () => {
  const p = poll('mine', { courseId: null, planDate: '2026-12-12' });
  const list = [row('saved', '2026-12-12')];
  setOwnCourse('mine', 'saved');
  assert.equal(courseOfPoll(list, p, opt('로우키'), [p])?.id, 'saved');
  assert.equal(planOfCourse([first, p], { id: 'saved', title: '성동구 약속', stops: [{ place_name: '로우키', address: null }] })?.id, 'mine');
  assert.equal(courseOfPoll(list, p, opt('다른 곳'), [p]), null, '정한 곳을 바꿨다');
  assert.equal(courseOfPoll(list, p, opt('로우키'), [p, poll('x', { courseId: 'saved' })]), null, '다른 약속에 붙였다');
  const stops = list[0].course_stops;
  assert.equal(sameCourse(list, p, stops, '2026-12-12', [p])?.id, 'saved');
  assert.equal(sameCourse(list, first, stops, '2026-12-12', [p, first]), null, '칸과 날짜가 같아도 다른 약속의 코스');
  assert.equal(sameCourse(list, p, stops, '2026-12-12', [p, poll('x', { courseId: 'saved' })]), null);
});

test('다시 짜서 저장만 한 코스를 이어서 보낸다', () => {
  const p = poll('again', { courseId: 'old' });
  setOwnCourse('again', 'new');
  const older = { ...row('old', '2026-12-12'), created_at: '2026-12-04T00:30:00Z' };
  assert.equal(unsentCourse([older, row('new', '2026-12-12')], p, opt('로우키'), [p])?.id, 'new');
  assert.equal(unsentCourse([row('old', '2026-12-12'), { ...row('new', '2026-12-12'), created_at: '2026-12-04T00:30:00Z' }], p, opt('로우키'), [p]), null, '다른 기기에서 더 새 코스를 붙였다');
  assert.equal(unsentCourse([older], p, opt('로우키'), [p]), null);
  assert.equal(courseOfPoll([older, row('new', '2026-12-12')], p, opt('로우키'), [p])?.id, 'old');
});

test('코스 하나는 약속 하나의 것으로 기억한다', () => {
  setOwnCourse('p1', 'k');
  setOwnCourse('p2', 'k');
  assert.equal(ownCourseId('p1'), null);
  assert.equal(pollIdOfOwnCourse('k'), 'p2');
  const raw = writeOwnCourses();
  readOwnCourses(raw);
  assert.equal(writeOwnCourses(), raw);
  for (const bad of [null, '{', '{}', '[1,["a"]]']) readOwnCourses(bad);
  readOwnCourses('[["p2","z"],["p3","k"],["p4","y"]]');
  assert.deepEqual([ownCourseId('p2'), ownCourseId('p3'), ownCourseId('p4')], ['k', null, 'y']);
});

test('짝을 기록하는 서버: linked_course_id 만 쓰고 기기의 기억과 추정은 쓰지 않는다', () => {
  clearOwnCourses();
  const base = { id: 'p', region: '성동구', title: 't', options: [], course_id: null };
  assert.equal(toOwnerPoll(base)?.linkedCourseId, undefined);
  assert.equal(toOwnerPoll({ ...base, linked_course_id: null })?.linkedCourseId, null);
  assert.equal(toOwnerPoll({ ...base, linked_course_id: 'c' })?.linkedCourseId, 'c');
  const list = [row('mine', '2026-12-12'), row('other', '2026-12-12')];
  setOwnCourse('n', 'other');
  const none = poll('n', { courseId: null, linkedCourseId: null });
  assert.equal(courseOfPoll(list, none, opt('로우키'), [none]), null);
  assert.equal(courseOfPoll(list, { ...none, courseId: undefined }, opt('로우키'), [none]), null);
  assert.equal(courseOfPoll(list, { ...none, linkedCourseId: 'mine' }, opt('다른 이름'), [none])?.id, 'mine', '이름으로 다시 판단하지 않는다');
  const c = (id: string) => ({ id, title: '성동구 약속', stops: [{ place_name: '로우키', address: null }] });
  const linked = { ...none, linkedCourseId: 'mine' };
  assert.deepEqual([planOfCourse([linked], c('mine'))?.id, planOfCourse([linked], c('other'))], ['n', null]);
  const second = poll('q', { courseId: null, linkedCourseId: null });
  assert.equal(sameCourse([list[0]], second, list[0].course_stops, '2026-12-12', [linked, second]), null, '다른 약속과 짝지은 코스');
  assert.equal(sameCourse([list[1]], second, list[1].course_stops, '2026-12-12', [linked, second])?.id, 'other', '기기의 기억은 보지 않는다');
});

test('새 코스로 바꾸면 앞 코스의 날짜를 비우되 다른 약속에도 쓰는 코스는 그대로 둔다', () => {
  clearOwnCourses();
  assert.deepEqual(replacedCourses({ id: 'p', courseId: 'a', linkedCourseId: 'a' }, 'b'), ['a']);
  assert.deepEqual(replacedCourses({ id: 'p', courseId: null, linkedCourseId: 'a' }, 'b'), ['a']);
  assert.deepEqual(replacedCourses({ id: 'p', courseId: 'a', linkedCourseId: 'a' }, 'a'), []);
  assert.deepEqual(replacedCourses({ id: 'p', courseId: null, linkedCourseId: null }, 'b'), []);
  setOwnCourse('p', 'old');
  assert.deepEqual(replacedCourses({ id: 'p', courseId: null }, 'b'), ['old'], '앞 서버');
  assert.deepEqual(replacedCourses({ id: 'p', courseId: null, linkedCourseId: null }, 'b'), []);
  assert.equal(usedByOther('a', 'p', [poll('p', { courseId: 'b', linkedCourseId: 'b' }), poll('x', { courseId: 'a', linkedCourseId: 'a' })]), true);
  assert.equal(usedByOther('a', 'p', [poll('p', { courseId: 'a', linkedCourseId: 'a' })]), false);
});
