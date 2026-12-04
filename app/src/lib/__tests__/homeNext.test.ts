// 홈의 다음 할 일 (homeNext.ts)
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { homeFriendLine, type FriendState } from '../friends.ts';
import { homeAppointments, homeChangedLine, homeMissedLine, homeOverlapLine, homeReceivedLines, homeTimingLines, shownPolls, withNames } from '../homeNext.ts';
import type { SavedPost } from '../myPosts.ts';
import { laterKey, type PlanCourse } from '../planReminder.ts';
import type { OwnerPoll } from '../polls.ts';
import { filterPlaces } from '../postFilter.ts';
import { parseInbox } from '../receivedPlans.ts';

const now = new Date('2026-12-04T03:00:00Z'); // 한국 12시
const C = '11111111-1111-4111-8111-111111111111';
const P = '22222222-2222-4222-8222-222222222222';
const T = 'a'.repeat(32);
const none = new Map<string, string>();
const stops = [{ position: 1, place_name: '나', address: null }, { position: 0, place_name: '가', address: null }];
const course = (id: string, date: string, row: Record<string, unknown> = {}): PlanCourse => ({ id, date, status: 'planned', row: { id, title: '성동구 약속', region_label: '성수', course_date: date, course_stops: stops, created_at: '2026-12-02T00:00:00Z', ...row } });
const option = { position: 1, place_id: 'pl', place_name: '가', address: null, category: null, lat: 1, lng: 1, naver_map_url: 'n', kakao_map_url: 'k', votes: 1 };
const poll = (over: Partial<OwnerPoll>): OwnerPoll => ({
  id: P, title: 't', shareUrl: null, region: '성수', date: null, kind: null, createdAt: '2026-12-01T00:00:00Z', closesAt: null, purgeAt: null,
  closed: true, decided: 1, hidden: false, canReopen: false, removed: 0, voters: 0, options: [option], courseId: null, ...over,
});
const friends = { friends: [{ id: 'f1', nickname: '지민', overlapCount: 1, isNew: false }] } as unknown as FriendState;
const inbox = (over: Record<string, unknown>) =>
  parseInbox({ plans: [], shares: [], votes: [], summary: { new_count: 0, next: null }, ...over });
const share = { share_id: 's1', token: T, title: '성동구 약속', date: '2026-12-06', place_name: '로우키', stop_count: 3, nickname: '도윤', pair_id: 'f2', course_id: null, is_new: true };

test('약속 줄: 장소, 날짜, 함께 가는 친구. 가까운 두 개까지', () => {
  const { lines } = homeAppointments([course('b', '2026-12-09'), course(C, '2026-12-04'), course('d', '2026-12-20')], [poll({ courseId: C, sentPairIds: ['f1', 'gone'] })], none, null, friends, now);
  assert.deepEqual(lines.map((l) => [l.label, l.value, l.route]), [
    ['오늘 약속', '가 외 1곳 · 12월 4일 (금) · 지민 님과', `/course/${C}`],
    ['다가오는 약속', '가 외 1곳 · 12월 9일 (수)', '/course/b'],
  ]);
});

test('약속 줄: 코스가 없는 정한 투표와 이름이 없는 코스', () => {
  assert.equal(homeAppointments([], [poll({ date: '2026-12-05' })], none, null, null, now).lines[0].value, '가 · 12월 5일 (토)');
  assert.equal(homeAppointments([course(C, '2026-12-05', { course_stops: null })], [], none, null, null, now).lines[0].value, '성동구 약속 · 12월 5일 (토)');
  assert.equal(homeAppointments([{ id: C, date: '2026-12-05', status: 'planned' }], [], none, null, null, now).lines[0].value, '12월 5일 (토)');
});

test('약속 줄: 담은 약속은 보낸 친구의 이름을 보여 준다', () => {
  const box = inbox({ shares: [{ ...share, course_id: C, is_new: false }] });
  assert.equal(homeAppointments([course(C, '2026-12-06', { received_token: T })], [], none, box, null, now).lines[0].value, '가 외 1곳 · 12월 6일 (일) · 도윤 님과');
});

test('같은 약속을 투표 줄로 한 번 더 보여 주지 않는다', () => {
  const courses = [course(C, '2026-12-04')];
  const linked = [poll({ courseId: C })];
  assert.deepEqual([...shownPolls(homeAppointments(courses, linked, none, null, null, now).list, courses, linked)], [P]);
  const found = [poll({ region: '성동구', courseId: undefined })];
  assert.deepEqual([...shownPolls(homeAppointments(courses, found, none, null, null, now).list, courses, found)], [P]);
  const other = [poll({ courseId: 'x' })];
  assert.equal(shownPolls(homeAppointments(courses, other, none, null, null, now).list, courses, other).size, 0);
});

test('받은 줄: 하나면 보낸 친구와 장소, 여러 개면 수', () => {
  assert.equal(homeReceivedLines(inbox({ shares: [share], summary: { new_count: 1, next: share } }), now)[0].value, '도윤 님이 보냈어요 · 12월 6일 (일) · 로우키 외 2곳');
  const vote = { share_id: 'v', token: 'b'.repeat(32), title: '성수', option_names: ['가', '나'], nickname: '도윤', is_new: true, closed: false, closes_at: '2026-12-10T00:00:00Z' };
  assert.equal(homeReceivedLines(inbox({ votes: [vote] }), now)[0].value, '도윤 님이 보냈어요 · 가 외 1곳');
  assert.equal(homeReceivedLines(inbox({ votes: [{ ...vote, nickname: null }] }), now)[0].value, '가 외 1곳');
  assert.match(homeReceivedLines(inbox({ shares: [share], summary: { new_count: 2, next: share } }), now)[0].value, /2개/);
  assert.equal(homeReceivedLines(null, now).length, 0);
});

test('바뀐 줄: 지금 날짜를 모르면 옛 날짜를 보여 주지 않는다', () => {
  const plan = { token: T, title: '약속', date: '2026-12-05', place_name: '로우키', stop_count: 3, changed: true, course_id: C, replaceable: true };
  assert.equal(homeChangedLine(inbox({ plans: [plan] }), now)?.value, '로우키 · 확인하고 다시 담아 주세요');
  assert.equal(homeChangedLine(inbox({ plans: [plan], shares: [{ ...share, course_id: C }] }), now)?.value, '12월 6일 (일) · 로우키 외 2곳 · 도윤 님과 · 확인하고 다시 담아 주세요');
  const moved = { ...plan, saved_date: '2026-12-03', saved_time: null, link_date: '2026-12-12', link_time: '18:30', nickname: '하린' };
  assert.equal(homeChangedLine(inbox({ plans: [moved] }), now)?.value, '12월 3일 (목) → 12월 12일 (토) 18:30 · 로우키 외 2곳 · 하린 님과 · 확인하고 다시 담아 주세요');
  assert.equal(homeChangedLine(inbox({ plans: [{ ...moved, date: '2026-12-03' }] }), now)?.label, '바뀐 약속');
  assert.equal(homeChangedLine(inbox({}), now), null);
});

test('시기 줄: 내 장소의 같은 조건과 수가 같다', () => {
  const p = (name: string, days: number): SavedPost => ({
    id: name, platform: 'youtube', sourceUrl: null, caption: '', thumbnailPath: null, thumbnailUrl: null, createdAt: new Date(now.getTime() - days * 86_400_000).toISOString(),
    places: [{ id: name, origin: 'ai', updatedAt: null, place_name: name, address: null, category: null, recommended_menu: [], mood: null, lat: null, lng: null, naver_map_url: null, kakao_map_url: null }],
  });
  const posts = [p('오래1', 33), p('오래2', 34), p('새', 1)];
  const lines = homeTimingLines(posts, now);
  assert.deepEqual(lines.map((l) => [l.label, l.value, l.route]), [['곧 잊힐 곳', '오래1 외 1곳', '/my?timing=soonForgotten']]);
  assert.equal(filterPlaces(posts, { timing: 'soonForgotten', now }).length, 2);
  assert.deepEqual(homeTimingLines([], now), []);
});

test('이름: 모르는 친구는 적지 않는다', () => {
  assert.equal(withNames(['지민', null, undefined, '친구', '지민']), '지민 님과');
  assert.equal(withNames(['지민', '도윤']), '지민 님 외 1명과');
  assert.equal(withNames(['친구']), null);
});

test('약속 시간이 있으면 날짜 옆에 보여 준다', () => {
  const now = new Date('2026-12-04T03:00:00Z');
  const row = { id: 'c', title: '성수 약속', course_stops: [{ position: 0, place_name: '로우키 성수' }] };
  const { lines } = homeAppointments([{ id: 'c', date: '2026-12-05', status: 'planned', row }], [], new Map(), null, null, now, new Map([['c', '18:30']]));
  assert.equal(lines[0].value, '로우키 성수 · 12월 5일 (토) 18:30');
});

test('다녀왔나요 줄: 장소와 친구, 이어서 열 친구', () => {
  const line = (state: FriendState | null, over: Partial<OwnerPoll> = {}) =>
    homeMissedLine([course(C, '2026-12-03')], [poll({ courseId: C, sentPairIds: ['f1'], ...over })], none, new Set(), null, state, now);
  assert.deepEqual(line(friends), { label: '어제 약속, 다녀왔나요?', value: '가 외 1곳 · 지민 님과', hint: '약속을 열어 다녀왔다고 남겨요', route: `/course/${C}`, id: C, date: '2026-12-03', friendId: 'f1' });
  const empty = { friends: [{ id: 'f1', nickname: '지민', overlapCount: 0, isNew: false }] } as unknown as FriendState;
  assert.equal(line(empty)?.friendId, null);
  assert.equal(line(friends, { sentPairIds: ['f1', 'f2'] })?.friendId, null);
  assert.equal(line(null)?.value, '가 외 1곳');
  assert.equal(homeMissedLine([], [poll({ date: '2026-12-03', sentPairIds: ['f1'] })], none, new Set(), null, friends, now)?.value, '가 · 지민 님과');
  assert.equal(homeMissedLine([course(C, '2026-12-03')], [], none, new Set([laterKey(C, '2026-12-03')]), null, null, now), null);
  const box = inbox({ shares: [{ ...share, course_id: C, is_new: false, date: '2026-12-03' }] });
  assert.equal(homeMissedLine([course(C, '2026-12-03', { received_token: T })], [], none, new Set(), box, null, now)?.value, '가 외 1곳 · 도윤 님과');
});

test('둘 다 찜한 곳 줄: 연결한 친구의 이름. 다른 안내는 그대로', () => {
  const state = (list: Array<Record<string, unknown>>, over: Record<string, unknown> = {}) =>
    ({ profile: null, requests: [], waiting: [], invites: [], friends: list, ...over }) as unknown as FriendState;
  const jimin = { id: 'f1', nickname: '지민', overlapCount: 5, isNew: false };
  assert.equal(homeOverlapLine(state([jimin]), now), '지민 님과 같이 갈 곳을 골라 보세요.');
  assert.equal(homeOverlapLine(state([jimin, { ...jimin, id: 'f2', nickname: '도윤', isNew: true }]), now), '도윤 님 외 1명과 연결됐어요. 둘 다 찜한 곳을 확인해 보세요.');
  const asked = state([jimin], { requests: [{ id: 'r', nickname: '하린' }] });
  assert.equal(homeOverlapLine(asked, now), homeFriendLine(asked, now));
  const hidden = state([jimin], { profile: { nickname: '나', paused: true, hiddenUntil: null } });
  assert.equal(homeOverlapLine(hidden, now), homeFriendLine(hidden, now));
  assert.equal(homeOverlapLine(state([{ ...jimin, nickname: '친구' }]), now), '연결한 친구와 같이 갈 곳을 골라 보세요.');
  assert.equal(homeOverlapLine(null, now), homeFriendLine(null, now));
});

test('투표로 정한 약속에도 투표를 보낸 친구가 보인다', () => {
  const line = homeAppointments([], [poll({ date: '2026-12-05', sentPairIds: [], votePairIds: ['f1'] })], none, null, friends, now).lines[0];
  assert.equal(line.value, '가 · 12월 5일 (토) · 지민 님과');
});

test('받은 약속과 투표는 서로 가리지 않고, 본 뒤에도 담을 때까지 남는다', () => {
  const vote = { share_id: 'v', token: 'b'.repeat(32), title: '성수', option_names: ['가', '나'], nickname: '도윤', is_new: true, closed: false, closes_at: '2026-12-10T00:00:00Z' };
  const two = [share, { ...share, share_id: 's2', token: 'c'.repeat(32) }];
  assert.deepEqual(homeReceivedLines(inbox({ shares: two, votes: [vote], summary: { new_count: 2, next: share } }), now).map((l) => l.label), ['받은 약속', '받은 투표']);
  const seen = homeReceivedLines(inbox({ shares: [{ ...share, is_new: false }], votes: [{ ...vote, is_new: false }] }), now);
  assert.deepEqual(seen.map((l) => l.value), ['도윤 님이 보냈어요 · 12월 6일 (일) · 로우키 외 2곳', '도윤 님이 보냈어요 · 가 외 1곳']);
  assert.equal(homeReceivedLines(inbox({ shares: [{ ...share, course_id: C, is_new: false }] }), now).length, 0);
});
