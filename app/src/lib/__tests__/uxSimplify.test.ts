import { test } from 'node:test';
import assert from 'node:assert/strict';

import { coursePhase, coursePrimary, courseMenu, type CourseMenuInput } from '../courseActions.ts';
import { conditionSummary, EMPTY_CONDITIONS, needsParse } from '../polls.ts';

// ---- 추천 받기: 한 번 누르기 ----

test('needsParse: 새 문장이면 조건부터 찾는다', () => {
  assert.equal(needsParse('성수 토요일 맛집', null), true);
  assert.equal(needsParse('성수 토요일 맛집', '연남 카페'), true);
});

test('needsParse: 이미 읽은 문장이나 빈 문장이면 바로 추천받는다', () => {
  assert.equal(needsParse('성수 토요일 맛집', '성수 토요일 맛집'), false);
  assert.equal(needsParse('  성수 토요일 맛집 ', '성수 토요일 맛집'), false);
  assert.equal(needsParse('', null), false);
  assert.equal(needsParse('   ', '성수'), false);
});

test('conditionSummary: 고른 조건만 이어 붙이고 없으면 null', () => {
  assert.equal(conditionSummary(EMPTY_CONDITIONS), null);
  assert.equal(conditionSummary({ ...EMPTY_CONDITIONS, region: '성수', kind: 'meal', keyword: '파스타' }), '성수 · 맛집 · 파스타');
  const withDate = conditionSummary({ ...EMPTY_CONDITIONS, region: '성수', date: '2026-12-12' });
  assert.ok(withDate?.startsWith('성수 · 12월 12일'));
});

test('conditionSummary: 공백뿐인 값은 빼고 지역이 없으면 알려 준다', () => {
  assert.equal(conditionSummary({ ...EMPTY_CONDITIONS, region: '  ', kind: 'cafe' }), '지역 미정 · 카페');
});

// ---- 코스 상세: 상태별 주 버튼 하나 ----

const base: CourseMenuInput = { stage: 'idle', canSend: false, canDate: false, canWatch: false, hasRoute: false, received: false, isPublic: false };

test('coursePhase: 다녀온 코스만 다녀온 뒤', () => {
  assert.equal(coursePhase('done'), 'after');
  for (const s of ['active', 'reviewed', 'start', 'past', 'idle'] as const) assert.equal(coursePhase(s), 'before');
});

test('coursePrimary: 상태마다 주 버튼은 하나', () => {
  assert.equal(coursePrimary({ ...base, stage: 'done' }), 'next');
  assert.equal(coursePrimary({ ...base, stage: 'active' }), 'done');
  assert.equal(coursePrimary({ ...base, stage: 'reviewed' }), 'done');
  assert.equal(coursePrimary({ ...base, stage: 'past' }), 'done');
  assert.equal(coursePrimary({ ...base, stage: 'start', canSend: true }), 'activate');
  assert.equal(coursePrimary({ ...base, stage: 'idle', canSend: true }), 'send');
  assert.equal(coursePrimary({ ...base, stage: 'idle' }), null);
});

test('courseMenu: 주 버튼인 동작은 메뉴에 다시 넣지 않는다', () => {
  const menu = courseMenu({ ...base, stage: 'idle', canSend: true });
  assert.ok(!menu.includes('send'));
  assert.deepEqual(courseMenu({ ...base, stage: 'start', canSend: true }).slice(0, 1), ['send']);
});

test('courseMenu: 가기 전에는 다녀왔어요 표시, 다녀온 뒤에는 되돌리기', () => {
  assert.ok(courseMenu({ ...base, stage: 'idle' }).includes('markDone'));
  assert.ok(courseMenu({ ...base, stage: 'start' }).includes('markDone'));
  assert.ok(!courseMenu({ ...base, stage: 'past' }).includes('markDone'));
  const after = courseMenu({ ...base, stage: 'done', canSend: true, canDate: true });
  assert.ok(after.includes('undoDone'));
  assert.ok(!after.includes('send'));
  assert.ok(!after.includes('date'));
});

test('courseMenu: 진행 중이면 도착 알림 켜기와 코스 끝내기', () => {
  assert.deepEqual(courseMenu({ ...base, stage: 'active', canWatch: true }).slice(0, 2), ['watch', 'finish']);
  assert.ok(!courseMenu({ ...base, stage: 'active' }).includes('watch'));
});

test('courseMenu: 받은 코스는 공개를 바꿀 수 없고 삭제는 늘 맨 끝', () => {
  assert.ok(!courseMenu({ ...base, received: true }).some((m) => m === 'publish' || m === 'unpublish'));
  assert.ok(courseMenu({ ...base, isPublic: true }).includes('unpublish'));
  const menu = courseMenu({ ...base, hasRoute: true, canDate: true });
  assert.equal(menu.at(-1), 'delete');
  assert.ok(menu.includes('route') && menu.includes('date') && menu.includes('publish'));
});
