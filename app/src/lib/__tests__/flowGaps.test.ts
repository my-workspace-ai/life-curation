// 끊기던 흐름: 알림에서 여는 곳, 넘겨받은 장소, 초안 기억, 날짜 첫 값, 조사가 없는 글
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { notificationRouteOf, postLinkOf, timingParamOf } from '../backgroundShare.ts';
import { COPIED_COURSES_KEY, copiedCourses, withCopied } from '../copiedCourses.ts';
import { usableDraft, type NewCourseDraft } from '../courseDraft.ts';
import { friendsWithOverlap, newFirst, type FriendState, type OverlapPlace } from '../friends.ts';
import { createMemoryDraft } from '../memoryDraft.ts';
import { cancelMessage, pollSeen, dateChoices, defaultPlanDate, handoffLabel, parseNotice, pollStatus, putHandoffPlaces, takeHandoff } from '../polls.ts';

const POST = '11111111-1111-4111-8111-111111111111';
const PLACE = '22222222-2222-4222-8222-222222222222';

test('알림: 장소 하나면 그 장소까지, 여러 곳이면 시기 필터까지 연다', () => {
  assert.equal(notificationRouteOf({ url: postLinkOf(POST, PLACE) }), `/post/${POST}?place=${PLACE}`);
  assert.equal(notificationRouteOf({ url: postLinkOf(POST, null) }), `/post/${POST}`);
  assert.equal(notificationRouteOf({ url: `lifecuration://post/${POST}?place=../x` }), `/post/${POST}`);
  assert.equal(notificationRouteOf({ url: `lifecuration://post/${POST}#?place=${PLACE}` }), `/post/${POST}`);
  assert.equal(notificationRouteOf({ url: 'lifecuration://my?timing=soonForgotten' }), '/my?timing=soonForgotten');
  assert.equal(notificationRouteOf({ url: 'lifecuration://my' }), '/my');
  assert.equal(notificationRouteOf({ url: 'lifecuration://my?timing=x' }), null);
  assert.deepEqual(['endingSoon', 'x', undefined, ['endingSoon']].map(timingParamOf), ['endingSoon', null, null, null]);
});

test('넘겨받은 장소의 출처를 한 번만 읽는다', () => {
  putHandoffPlaces(['a'], 0, 'picked');
  assert.deepEqual(takeHandoff(1), { ids: ['a'], kind: 'picked', friend: null });
  assert.deepEqual(takeHandoff(1).ids, []);
  putHandoffPlaces(['b'], 0);
  assert.equal(takeHandoff(1).kind, 'overlap');
  assert.deepEqual([handoffLabel('overlap'), handoffLabel('picked')], ['둘 다 찜한 곳', '고른 곳']);
});

test('기억한 값은 같은 회원에게 정한 시간만 돌려준다', () => {
  const m = createMemoryDraft<string>(100);
  m.keep('u', 'x', 0);
  assert.deepEqual([m.read('u', 99), m.read('u', 100), m.read('v', 1), m.read(null, 1)], ['x', null, null, null]);
  assert.equal(m.take('u', 1), 'x');
  assert.equal(m.read('u', 1), null);
  m.keep('u', 'y', 0);
  m.clear();
  assert.equal(m.read('u', 1), null);
});

test('약속 날짜의 첫 값은 한국의 이번 토요일이고 칩에 있다', () => {
  for (const [now, expected] of [['2026-12-03T03:00:00Z', '2026-12-05'], ['2026-12-05T03:00:00Z', '2026-12-05'], ['2026-12-05T15:30:00Z', '2026-12-12'], ['2026-12-06T03:00:00Z', '2026-12-12']]) {
    const at = new Date(now);
    assert.equal(defaultPlanDate(at), expected);
    assert.ok(dateChoices(expected, at).some((o) => o.value === expected));
  }
});

test('이름 뒤에 조사가 드러나지 않는다', () => {
  const p = { closed: true, decided: 1, hidden: false, voters: 1, options: [{ position: 1, place_name: 'Cafe Onion' }] } as never;
  const texts = [pollStatus(p), parseNotice(true, null, { region: '성수', date: null, kind: null, keyword: null }, { dateMissed: false, dateRange: false, ignored: ['조용한'] })];
  for (const t of texts) assert.doesNotMatch(t ?? '', /\((으|는|를|가|와)\)/);
  assert.equal(texts[0], '여기로 정했어요: Cafe Onion');
});

test('코스 만들기 초안: 동네가 있을 때만 잇고 지운 장소와 지난 날짜는 비운다', () => {
  const regions = [{ region: '성수', places: [{ id: 'a' }, { id: 'b' }] }];
  const d = (over: Partial<NewCourseDraft>): NewCourseDraft => ({ region: '성수', excluded: ['b', 'z'], slots: ['lunch'], transport: 'car', date: '2026-12-05', party: '2', taste: '조용한', plan: { stops: [{ place_id: 'a' }, { place_id: null }] } as never, title: '이름', ...over });
  const kept = usableDraft(d({}), regions, '2026-12-03');
  assert.deepEqual([kept?.excluded, kept?.plan !== null, kept?.date, kept?.title], [['b'], true, '2026-12-05', '이름']);
  assert.equal(usableDraft(d({ plan: { stops: [{ place_id: 'gone' }] } as never }), regions, '2026-12-03')?.plan, null);
  assert.equal(usableDraft(d({ date: '2026-12-02' }), regions, '2026-12-03')?.date, null);
  assert.equal(usableDraft(d({ region: '연남' }), regions, '2026-12-03'), null);
  assert.equal(usableDraft(null, regions, '2026-12-03'), null);
});

test('가져온 공개 코스를 회원별로 기억한다', () => {
  assert.match(COPIED_COURSES_KEY, /^lifecuration\./);
  let raw = withCopied(null, 'u', 's1', 'm1');
  raw = withCopied(raw, 'u', 's1', 'm2');
  assert.deepEqual([...copiedCourses(raw, 'u')], [['s1', 'm2']]);
  assert.equal(copiedCourses(raw, 'v').size, 0);
  assert.deepEqual([...copiedCourses(withCopied(raw, 'v', 's2', 'm3'), 'v')], [['s2', 'm3']]);
  for (const bad of [null, '', '{', '{"userId":1}', '{"userId":"u","list":[1,["a"],["a",2]]}']) assert.equal(copiedCourses(bad, 'u').size, 0);
  for (let i = 0; i < 130; i += 1) raw = withCopied(raw, 'u', `x${i}`, 'm');
  assert.equal(copiedCourses(raw, 'u').size, 100);
});

test('겹침 안내에서 온 장소를 맨 위로, 겹친 곳이 많은 친구부터', () => {
  const p = (placeId: string) => ({ placeId }) as OverlapPlace;
  assert.deepEqual(newFirst([p('a'), p('b'), p('c')], ['c', 'zz']).map((x) => x.placeId), ['c', 'a', 'b']);
  const f = (id: string, overlapCount: number) => ({ id, nickname: id, overlapCount, isNew: false });
  assert.deepEqual(friendsWithOverlap({ friends: [f('a', 0), f('b', 1), f('c', 3)] } as unknown as FriendState).map((x) => x.id), ['c', 'b']);
  assert.deepEqual(friendsWithOverlap(null), []);
});

test('투표를 지울 때: 친구가 본 투표에서만 알리기를 권하고 글에 장소와 친구 이름이 없다', () => {
  assert.deepEqual([pollSeen({ decided: 1, voters: 0, hidden: false }), pollSeen({ decided: null, voters: 2, hidden: false }), pollSeen({ decided: null, voters: 0, hidden: false }), pollSeen({ decided: 1, voters: 2, hidden: true })], [true, true, false, false]);
  assert.equal(cancelMessage({ title: '성수 맛집 투표' }), '성수 맛집 투표\n\n이번 약속은 취소했어요. 다음에 다시 정해요.');
});
