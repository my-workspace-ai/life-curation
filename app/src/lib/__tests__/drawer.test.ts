// 서랍: 시듦 단계·나누기·약속 멈춤·주간 알림 (docs/product/bookmark-drawer.md)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  applyHolds,
  applySchedule,
  addSeen,
  drawerCount,
  drawerIntro,
  drawerSections,
  droppedSince,
  lastSeenOf,
  needsDrawerStart,
  parseHolds,
  splitDrawer,
  withLater,
} from '../drawer.ts';
import { activeNudge, buildNudgePlan, nudgeSlots, parseNudgeState, reminderLogEntries } from '../drawerNudge.ts';
import { pickForgottenPlace, REMINDER_SELECT, REMINDER_SELECT_NO_DEADLINE, REMINDER_SELECT_NO_DRAWER, selectReminderRows, toReminderCandidate } from '../forgotten.ts';
import { daysToDrawer, DRAWER_RULES, drawerDayOf, FADE_RULES, fadeBadgeLabel, placeFadeStage, postFadeStage, soonForgottenCount } from '../fading.ts';
import { dayNumberToDate, localDayNumber } from '../localDay.ts';
import { drawerFrame } from '../motionPolicy.ts';
import type { SavedPlace, SavedPost } from '../myPosts.ts';
import { toSavedPlace } from '../myPosts.ts';

const NOW = new Date('2026-12-02T03:00:00Z'); // 한국 12시, 수요일
const today = localDayNumber(NOW, 540);
const inDays = (n: number) => dayNumberToDate(today + n);
const ago = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

function place(id: string, over: Partial<SavedPlace> = {}): SavedPlace {
  return {
    place_name: id, address: '서울 성동구 성수동1가', category: '카페', recommended_menu: [], mood: null, lat: null, lng: null,
    naver_map_url: null, kakao_map_url: null, id, origin: 'ai', updatedAt: null, visitedAt: null, visitNote: null, ...over,
  } as SavedPlace;
}
function post(id: string, places: SavedPlace[], createdAt = ago(60)): SavedPost {
  return { id, platform: 'youtube', sourceUrl: null, caption: '', thumbnailPath: null, thumbnailUrl: null, createdAt, places };
}
const stage = (p: SavedPlace, createdAt = ago(60), now = NOW) => placeFadeStage({ createdAt }, p, now);

test('단계: 예정일까지 남은 날로 정하고 경고는 늘 7일', () => {
  const at = (n: number) => stage(place('a', { drawerOn: inDays(n) }));
  assert.equal(at(24), 'fresh');
  assert.equal(at(23), 'fading');
  assert.equal(at(8), 'fading');
  assert.equal(at(7), 'forgotten');
  assert.equal(at(1), 'forgotten');
  assert.equal(at(0), 'drawer');
  assert.equal(at(-30), 'drawer');
  // 밀리지 않은 예정(38일)이면 기존 경과일 경계와 같다
  for (const [age, want] of [[14, 'fresh'], [15, 'fading'], [30, 'fading'], [31, 'forgotten'], [37, 'forgotten'], [38, 'drawer']] as const) {
    assert.equal(stage(place('a', { drawerOn: inDays(DRAWER_RULES.drawerDays - age) }), ago(age)), want, `${age}일`);
  }
  assert.equal(DRAWER_RULES.drawerDays - FADE_RULES.fadingMaxDays - 1, DRAWER_RULES.warnDays);
});

test('단계: 예정이 없으면 경과일로 세고 서랍으로 내리지 않는다', () => {
  assert.equal(stage(place('a'), ago(400)), 'forgotten');
  assert.equal(stage(place('a', { fadeFrom: ago(3) }), ago(400)), 'fresh');
});

test('단계: 가 봤어요·나중에 갈 곳은 예정일이 남아 있어도 내려가지 않는다', () => {
  assert.equal(stage(place('a', { drawerOn: inDays(-1), visitedAt: ago(1) })), 'visited');
  assert.equal(stage(place('a', { drawerOn: inDays(-1), laterAt: ago(1) })), 'fresh');
});

test('단계: 한국 자정에 바뀌고 기기 시간대를 따르지 않는다', () => {
  const p = place('a', { drawerOn: '2026-12-03' });
  assert.equal(stage(p, ago(60), new Date('2026-12-02T14:59:59Z')), 'forgotten');
  assert.equal(stage(p, ago(60), new Date('2026-12-02T15:00:00Z')), 'drawer');
});

test('멈춤: 마감이 남은 곳은 마감 다음 날에, 지난 마감은 영향 없음', () => {
  assert.equal(daysToDrawer(place('a', { drawerOn: inDays(-3), endsOn: inDays(10) }), NOW), 11);
  assert.equal(stage(place('a', { drawerOn: inDays(-3), endsOn: inDays(0) })), 'forgotten');
  assert.equal(stage(place('a', { drawerOn: inDays(-3), endsOn: inDays(-1) })), 'drawer');
  assert.equal(drawerDayOf(place('a', { endsOn: inDays(10) })), null);
});

test('멈춤: 약속 중이면 선명, 끝나면 7일 뒤에 내려간다', () => {
  const held = (until: number, drawerOn = -3) => place('a', { drawerOn: inDays(drawerOn), hold: { kind: 'course', until: inDays(until) } });
  assert.equal(stage(held(0)), 'fresh');
  assert.equal(stage(held(-1)), 'forgotten');
  assert.equal(daysToDrawer(held(-1), NOW), 6);
  assert.equal(stage(held(-7)), 'drawer');
  // 예정일이 더 늦으면 예정일을 따른다
  assert.equal(daysToDrawer(held(-1, 20), NOW), 20);
});

test('약속: 잘못된 행은 버리고 같은 장소는 늦은 날을 쓴다. 모르는 종류(친구)도 받는다', () => {
  const holds = parseHolds([
    { place_id: 'a', kind: 'course', until_on: inDays(2) },
    { place_id: 'a', kind: 'poll', until_on: inDays(5) },
    { place_id: 'b', kind: 'friend', until_on: inDays(1) },
    { place_id: 'c', kind: 'course', until_on: '2026-02-30' },
    { place_id: 7 }, null,
  ]);
  assert.deepEqual([...holds], [['a', { kind: 'poll', until: inDays(5) }], ['b', { kind: 'friend', until: inDays(1) }]]);
  assert.equal(parseHolds(null).size, 0);
  const [p] = applyHolds([post('p', [place('a', { drawerOn: inDays(-1) }), place('z', { hold: { kind: 'course', until: inDays(1) } })])], holds);
  assert.equal(p.places[0].hold?.kind, 'poll');
  assert.equal(p.places[1].hold, null);
});

test('나누기: 서랍 장소만 빼고, 안 남는 게시물은 목록에서 뺀다', () => {
  const posts = [
    post('all', [place('a', { drawerOn: inDays(-1) })]),
    post('some', [place('b', { drawerOn: inDays(0) }), place('c', { drawerOn: inDays(5) })]),
    post('visited', [place('d', { drawerOn: inDays(-1) }), place('e', { visitedAt: ago(2) })]),
    post('empty', []),
  ];
  const { active, items, countByPost } = splitDrawer(posts, NOW);
  assert.deepEqual(active.map((p) => [p.id, p.places.map((x) => x.id)]), [['some', ['c']], ['visited', ['e']], ['empty', []]]);
  assert.deepEqual(items.map((i) => i.place.id), ['a', 'b', 'd']);
  assert.deepEqual([countByPost.get('some'), countByPost.get('empty')], [1, undefined]);
  assert.equal(drawerCount(posts, NOW), 3);
  assert.equal(posts[1].places.length, 2, '원본은 그대로');
});

test('나누기: 서랍이 비면 같은 배열을 돌려준다', () => {
  const posts = [post('p', [place('a')])];
  assert.equal(splitDrawer(posts, NOW).active, posts);
});

test('서랍 화면: 동네별로 모으고 최근에 내려간 순, 동네 모름은 마지막', () => {
  const { items } = splitDrawer([
    post('p', [
      place('old', { drawerOn: inDays(-9) }),
      place('new', { drawerOn: inDays(-1) }),
      place('jeju', { drawerOn: inDays(-2), address: '제주특별자치도 제주시 애월읍' }),
      place('none', { drawerOn: inDays(-1), address: null }),
      place('none2', { drawerOn: inDays(-1), address: 'Tokyo' }),
      place('none3', { drawerOn: inDays(-1), address: null }),
    ]),
  ], NOW);
  assert.deepEqual(drawerSections(items).map((s) => [s.title, s.items.map((i) => i.place.id)]), [
    ['서울 성동구', ['new', 'old']],
    ['제주 제주시', ['jeju']],
    ['동네를 모르는 곳', ['none', 'none2', 'none3']],
  ]);
});

test('새로 내려간 곳: 지난번에 본 날 뒤부터 오늘까지', () => {
  const posts = [post('p', [place('a', { drawerOn: inDays(-5) }), place('b', { drawerOn: inDays(-1) }), place('c', { drawerOn: inDays(0) }), place('d', { drawerOn: inDays(2) })])];
  assert.deepEqual(droppedSince(posts, inDays(-2), NOW).map((i) => i.place.id), ['b', 'c']);
  assert.deepEqual(droppedSince(posts, null, NOW), [], '처음 여는 기기에서는 연출하지 않는다');
});

test('시작: 예정 없는 안 간 곳이 있을 때만, 구버전 서버에서는 하지 않는다', () => {
  assert.equal(needsDrawerStart([post('p', [place('a', { drawerOn: null, laterAt: null })])], true), true);
  assert.equal(needsDrawerStart([post('p', [place('a', { drawerOn: null })])], false), false);
  assert.equal(needsDrawerStart([post('p', [place('a', { drawerOn: inDays(3) }), place('b', { visitedAt: ago(1) }), place('c', { laterAt: ago(1) })])], true), false);
});

test('안내: 14일 안에 내려갈 곳이 있으면 첫날을, 이미 내려갔으면 그 수를 알려 준다', () => {
  assert.deepEqual(drawerIntro([post('p', [place('a', { drawerOn: inDays(16) }), place('b', { drawerOn: inDays(14) })])], NOW), { date: inDays(14), dropped: 0 });
  assert.equal(drawerIntro([post('p', [place('a', { drawerOn: inDays(15) })])], NOW), null);
  assert.equal(drawerIntro([post('p', [place('a', { drawerOn: inDays(-3) }), place('b', { drawerOn: inDays(2) })])], NOW)?.dropped, 1);
  assert.equal(drawerIntro(applyHolds([post('p', [place('a', { drawerOn: inDays(-3) })])], null), NOW), null, '약속을 모르면 단정하지 않는다');
});

test('약속을 모르면 서랍으로 내리지 않는다', () => {
  const posts = applyHolds([post('p', [place('a', { drawerOn: inDays(-20) })])], null);
  assert.equal(splitDrawer(posts, NOW).items.length, 0);
  assert.equal(placeFadeStage(posts[0], posts[0].places[0], NOW), 'forgotten');
  assert.equal(fadeBadgeLabel(posts[0], posts[0].places[0], NOW), '곧 잊힐 곳');
  assert.equal(drawerCount(applyHolds(posts, new Map()), NOW), 1);
});

test('서랍을 시작해도 오래된 곳이 선명해지지 않는다', () => {
  const old = (n: number, over = {}) => place('a', { drawerOn: inDays(n), savedAt: ago(400), ...over });
  for (const n of [14, 16, 24, 114]) assert.equal(stage(old(n)), 'forgotten', `${n}일`);
  assert.equal(fadeBadgeLabel(post('p', []), old(114), NOW), '곧 잊힐 곳');
  assert.equal(fadeBadgeLabel(post('p', []), old(7), NOW), '7일 뒤 서랍');
  assert.equal(stage(place('a', { drawerOn: inDays(25), savedAt: ago(20) })), 'fading');
  // 꺼낸 곳은 꺼낸 날부터, 오래된 게시물에 오늘 추가한 장소는 장소를 추가한 날부터 센다
  assert.equal(stage(old(38, { fadeFrom: ago(0) })), 'fresh');
  assert.equal(stage(place('a', { drawerOn: inDays(38), savedAt: ago(0) }), ago(400)), 'fresh');
  // 마감일·약속으로 늦춘 곳은 남은 날로 정한다
  assert.equal(stage(old(3, { endsOn: inDays(60) })), 'fresh');
});

test('본 날: 기기 시각을 앞당겼다가 되돌려도 이전에 본 날을 쓴다', () => {
  const ahead = new Date(NOW.getTime() + 60 * 86_400_000);
  let raw: string | null = addSeen(null, new Date(NOW.getTime() - 3 * 86_400_000));
  raw = addSeen(raw, ahead);
  assert.equal(lastSeenOf(raw, NOW), inDays(-3));
  raw = addSeen(raw, NOW);
  assert.equal(raw, `${inDays(-3)},${inDays(0)}`, '미래 날짜는 버린다');
  assert.equal(lastSeenOf('2026-12-01', NOW), '2026-12-01', '날짜 하나만 남긴 이전 값도 읽는다');
  assert.equal(lastSeenOf('엉망', NOW), null);
  for (let i = 1; i < 9; i += 1) raw = addSeen(raw, new Date(NOW.getTime() + i * 86_400_000));
  assert.equal(raw?.split(',').length, 5);
});

test('늦은 배정(8일)은 요일과 관계없이 주간 알림이 한 번 나온다', () => {
  for (let h = 0; h < 24 * 7; h += 1) {
    const at = new Date(NOW.getTime() + h * 3_600_000);
    const day = dayNumberToDate(localDayNumber(at, 540) + DRAWER_RULES.lateDays);
    assert.equal(buildNudgePlan([post('p', [place('a', { drawerOn: day })])], {}, at).length, 1, at.toISOString());
  }
});

test('되살리기: 다시 꺼낸 곳은 꺼낸 날부터 세고 나중에 갈 곳은 뺀다', async () => {
  const cand = (over: object) => toReminderCandidate({ id: 'a', post_id: 'p', place_name: '가', created_at: ago(90), ...over }, 'http://x')!;
  const pick = (over: object) => pickForgottenPlace([cand(over)], { postId: null, places: [] }, {}, NOW, 540);
  assert.equal(pick({})?.daysSinceSaved, 90);
  assert.equal(pick({ fade_from: ago(13) }), null);
  assert.equal(pick({ fade_from: ago(14) })?.daysSinceSaved, 90);
  assert.equal(pick({ fade_from: ago(1), ends_on: inDays(2) })?.reason, 'deadline', '마감 임박은 그대로');
  assert.equal(pick({ later_at: ago(1), ends_on: inDays(2) }), null);
  const seen: string[] = [];
  await selectReminderRows(async (s) => (seen.push(s), s === REMINDER_SELECT_NO_DEADLINE ? { data: [], error: null } : { data: null, error: { code: '42703', message: 'undefined column' } }));
  assert.deepEqual(seen, [REMINDER_SELECT, REMINDER_SELECT_NO_DRAWER, REMINDER_SELECT_NO_DEADLINE]);
});

test('꺼내기·나중에 갈 곳 응답을 목록에 반영한다', () => {
  const posts = [post('p', [place('a', { drawerOn: inDays(-1) }), place('b', { drawerOn: inDays(-1) })])];
  const out = applySchedule(posts, [{ id: 'a', fade_from: NOW.toISOString(), drawer_on: inDays(38) }, { nope: 1 }]);
  assert.deepEqual(out[0].places.map((p) => p.drawerOn), [inDays(38), inDays(-1)]);
  assert.equal(out[0].places[0].fadeFrom, NOW.toISOString());
  assert.equal(drawerCount(out, NOW), 1);
  const later = withLater(posts, 'b', NOW.toISOString());
  assert.equal(later[0].places[1].laterAt, NOW.toISOString());
  assert.equal(later[0].places[1].drawerOn, null);
  assert.equal(drawerCount(later, NOW), 1);
  const cleared = applySchedule(later, [{ id: 'b', later_at: null, fade_from: NOW.toISOString(), drawer_on: inDays(38) }]);
  assert.equal(cleared[0].places[1].laterAt, null);
});

test('게시물 책갈피: 안 간 곳 가운데 가장 많이 시든 단계, 서랍은 남은 곳이 없을 때만', () => {
  assert.equal(postFadeStage(post('p', [place('a', { drawerOn: inDays(30) }), place('b', { drawerOn: inDays(3) })]), NOW), 'forgotten');
  assert.equal(postFadeStage(post('p', [place('a', { drawerOn: inDays(30) }), place('b', { drawerOn: inDays(-3) })]), NOW), 'fresh');
  assert.equal(postFadeStage(post('p', [place('b', { drawerOn: inDays(-3) })]), NOW), 'drawer');
  assert.equal(soonForgottenCount([post('p', [place('a', { drawerOn: inDays(3) }), place('b', { drawerOn: inDays(-3) })])], NOW), 1);
});

test('toSavedPlace: 서랍 열을 읽는다', () => {
  const p = toSavedPlace({ id: 'x', place_name: 'x', drawer_on: '2026-12-10', later_at: null, fade_from: '2026-12-01T00:00:00Z' });
  assert.deepEqual([p?.drawerOn, p?.laterAt, p?.fadeFrom], ['2026-12-10', null, '2026-12-01T00:00:00Z']);
});

test('서버와 앱의 수치가 같다', () => {
  const sql = readFileSync(new URL('../../../../supabase/migrations/20261202210000_bookmark_drawer.sql', import.meta.url), 'utf8');
  assert.equal((sql.match(new RegExp(`\\+ ${DRAWER_RULES.drawerDays}\\b`, 'g')) ?? []).length, 3);
  assert.match(sql, new RegExp(`< ${DRAWER_RULES.perDay}\\n`));
  assert.match(sql, new RegExp(`::date \\+ ${DRAWER_RULES.graceDays}, v_today \\+ ${DRAWER_RULES.lateDays}\\)`));
  assert.match(sql, new RegExp(`v_today - ${DRAWER_RULES.holdTailDays}\\b`));
});

// ---- 주간 알림 ----
test('알림 시각: 목요일 19시(한국)만, 지난 시각은 건너뛴다', () => {
  const slots = nudgeSlots(NOW, 2).map((d) => d.toISOString());
  assert.deepEqual(slots, ['2026-12-03T10:00:00.000Z', '2026-12-10T10:00:00.000Z']);
  assert.equal(nudgeSlots(new Date('2026-12-03T10:00:00Z'), 1)[0].toISOString(), '2026-12-10T10:00:00.000Z');
  assert.equal(nudgeSlots(new Date('2026-12-03T09:59:59Z'), 1)[0].toISOString(), '2026-12-03T10:00:00.000Z');
});

const nudgePosts = [
  post('p1', [place('a', { drawerOn: '2026-12-04' }), place('b', { drawerOn: '2026-12-10' }), place('c', { drawerOn: '2026-12-11' })]),
  post('p2', [place('gone', { drawerOn: '2026-12-03' }), place('v', { drawerOn: '2026-12-05', visitedAt: ago(1) }), place('l', { drawerOn: '2026-12-05', laterAt: ago(1) }), place('h', { drawerOn: '2026-12-05', hold: { kind: 'course', until: '2026-12-20' } })]),
];

test('알림: 다음 7일 안에 내려갈 곳을 한 통으로, 장소마다 한 번만', () => {
  const plan = buildNudgePlan(nudgePosts, {}, NOW);
  assert.deepEqual(plan.map((n) => n.placeIds), [['a', 'b'], ['c'], ['h']].slice(0, plan.length));
  const all = plan.flatMap((n) => n.placeIds);
  assert.equal(new Set(all).size, all.length);
  assert.equal(plan[0].body, 'a 외 1곳이 이번 주 서랍으로 내려가요. 가고 싶은 곳은 남겨 두세요.');
  assert.equal(plan[0].url, 'lifecuration://my?timing=soonForgotten');
  assert.equal(plan[1].body, 'c, 내일 서랍으로 내려가요. 이번 주말에 가 볼까요?');
  assert.equal(plan[1].url, 'lifecuration://post/p1?place=c');
});

test('알림: 되살리기로 7일 안에 보여 준 곳은 뺀다', () => {
  const plan = buildNudgePlan(nudgePosts, { a: ago(2), b: ago(20) }, NOW);
  assert.deepEqual(plan[0].placeIds, ['b']);
});

test('알림: 네 번까지만 예약하고 비어 있는 주는 건너뛴다', () => {
  const many = Array.from({ length: 10 }, (_, i) => place(`x${i}`, { drawerOn: inDays(2 + i * 7) }));
  assert.equal(buildNudgePlan([post('p', many)], {}, NOW).length, 4);
  assert.deepEqual(buildNudgePlan([post('p', [place('far', { drawerOn: inDays(60) })])], {}, NOW), []);
});

test('알림 기록: 보낸 시각이 지난 것만 되살리기 기록으로 옮긴다', () => {
  const state = parseNudgeState(JSON.stringify({ userId: 'u', planned: [{ at: ago(1), placeIds: ['a', 'b'] }, { at: inDays(3) + 'T00:00:00Z', placeIds: ['c'] }, 'x'] }));
  assert.equal(state?.planned.length, 2);
  assert.deepEqual(reminderLogEntries(state, 'u', NOW).map((e) => e.placeId), ['a', 'b']);
  assert.deepEqual(reminderLogEntries(state, 'other', NOW), []);
  assert.equal(parseNudgeState('{'), null);
});

test('알림: 로그인·권한·설정이 모두 맞을 때만', () => {
  assert.equal(activeNudge({ signedIn: true, permission: 'granted', enabled: true }), true);
  for (const x of [{ signedIn: false }, { permission: 'undetermined' as const }, { permission: 'denied' as const }, { enabled: false }]) {
    assert.equal(activeNudge({ signedIn: true, permission: 'granted', enabled: true, ...x }), false);
  }
});

test('연출: 동작 줄이기면 이동 없이 옅어진다', () => {
  assert.deepEqual(drawerFrame(0, 'down', false), { opacity: 1, translateY: 0 });
  assert.ok(drawerFrame(1, 'down', false).translateY > 0);
  assert.ok(drawerFrame(1, 'up', false).translateY < 0);
  assert.deepEqual(drawerFrame(1, 'up', true), { opacity: 0, translateY: 0 });
});

test('끝난 약속(ended): 시듦을 멈추지 않고 끝난 날부터 7일 여유만 준다', () => {
  const held = (kind: string, n: number) => {
    const holds = parseHolds([{ place_id: 'a', kind, until_on: inDays(n) }]);
    return applyHolds([post('p', [place('a', { drawerOn: inDays(-20) })])], holds)[0].places[0];
  };
  assert.deepEqual([stage(held('ended', 0)), fadeBadgeLabel({ createdAt: ago(60) }, held('ended', 0), NOW)], ['forgotten', '7일 뒤 서랍']);
  assert.equal(stage(held('ended', -6)), 'forgotten');
  assert.equal(stage(held('ended', -7)), 'drawer');
  assert.equal(stage(held('poll', 0)), 'fresh');
  // 같은 날 끝나는 남아 있는 약속이 있으면 그 약속을 사용한다 (순서와 무관)
  const rows = [{ place_id: 'a', kind: 'ended', until_on: inDays(0) }, { place_id: 'a', kind: 'course', until_on: inDays(0) }];
  for (const r of [rows, [...rows].reverse()]) assert.equal(parseHolds(r).get('a')?.kind, 'course');
});
