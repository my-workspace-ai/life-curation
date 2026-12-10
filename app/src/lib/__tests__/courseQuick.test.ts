import { test } from 'node:test';
import assert from 'node:assert/strict';

import { courseSummary, needsReplan, partyLabel, planInputs, plannedOfDraft, shouldAutoPlan, shouldPlanOnRegion } from '../courseQuick.ts';
import { saveCourseArgs, type CoursePlan } from '../course.ts';
import type { NewCourseDraft } from '../courseDraft.ts';

test('courseSummary: 칸은 순서대로, 이동수단을 붙인다', () => {
  assert.equal(courseSummary({ slots: ['dinner', 'lunch', 'cafe', 'sight'], transport: 'walk', party: '' }), '점심·볼거리·카페·저녁 · 걸어서');
  assert.equal(courseSummary({ slots: ['cafe'], transport: 'car', party: '' }), '카페 · 차로');
});

test('courseSummary: 인원을 정했으면 붙인다', () => {
  assert.equal(courseSummary({ slots: ['lunch', 'cafe'], transport: 'transit', party: '2' }), '점심·카페 · 대중교통으로 · 2명');
  assert.equal(courseSummary({ slots: ['lunch'], transport: 'walk', party: '5' }), '점심 · 걸어서 · 5명 이상');
});

test('courseSummary: 칸이 없으면 알린다', () => {
  assert.equal(courseSummary({ slots: [], transport: 'walk', party: '' }), '고른 칸 없음 · 걸어서');
});

test('partyLabel: 정하지 않았거나 이상한 값은 null', () => {
  assert.equal(partyLabel(''), null);
  assert.equal(partyLabel('x'), null);
  assert.equal(partyLabel('0'), null);
  assert.equal(partyLabel('1'), '1명');
});

test('shouldAutoPlan: 이어서 볼 코스가 없고 동네·후보·칸이 있을 때만 짠다', () => {
  assert.equal(shouldAutoPlan({ resumedPlan: false, region: '성수', placeCount: 3, slotCount: 4 }), true);
  assert.equal(shouldAutoPlan({ resumedPlan: true, region: '성수', placeCount: 3, slotCount: 4 }), false);
  assert.equal(shouldAutoPlan({ resumedPlan: false, region: null, placeCount: 3, slotCount: 4 }), false);
  assert.equal(shouldAutoPlan({ resumedPlan: false, region: '성수', placeCount: 0, slotCount: 4 }), false);
  assert.equal(shouldAutoPlan({ resumedPlan: false, region: '성수', placeCount: 3, slotCount: 0 }), false);
});

test('shouldPlanOnRegion: 같은 동네를 다시 누르면 부르지 않는다', () => {
  assert.equal(shouldPlanOnRegion('성수', '성수'), false);
  assert.equal(shouldPlanOnRegion('성수', '연남'), true);
  assert.equal(shouldPlanOnRegion(null, '연남'), true);
});

const plan = (transport: CoursePlan['transport']): CoursePlan => ({
  transport, stops: [], missing: [], totalDistanceM: 0, taste: { summary: null, status: 'none' },
} as unknown as CoursePlan);

const draft = (over: Partial<NewCourseDraft> = {}): NewCourseDraft => ({
  region: '성수', excluded: [], slots: ['lunch', 'cafe'], transport: 'walk', date: null, party: '', taste: ' 조용한 곳 ', plan: plan('car'), title: '', ...over,
});

test('plannedOfDraft: 짠 코스가 없으면 null', () => {
  assert.equal(plannedOfDraft(null), null);
  assert.equal(plannedOfDraft(draft({ plan: null })), null);
});

test('plannedOfDraft: 기록이 없으면 draft 값과 plan 의 이동수단으로 본다', () => {
  assert.deepEqual(plannedOfDraft(draft()), { region: '성수', slots: ['lunch', 'cafe'], transport: 'car', taste: '조용한 곳' });
});

test('plannedOfDraft: 짠 값을 기록했으면 그대로 쓴다', () => {
  const planned = { region: '연남', slots: ['dinner' as const], transport: 'walk' as const, taste: '' };
  assert.deepEqual(plannedOfDraft(draft({ planned })), planned);
});

test('needsReplan: 짠 코스가 없으면 다시 짜기를 보이지 않는다', () => {
  assert.equal(needsReplan(null, { region: '성수', slots: ['lunch'], transport: 'walk', taste: '' }), false);
});

test('needsReplan: 칸·이동수단·취향·동네가 다르면 다시 짜기, 칸 순서·앞뒤 공백은 같게 본다', () => {
  const planned = { region: '성수', slots: ['lunch' as const, 'cafe' as const], transport: 'walk' as const, taste: '' };
  assert.equal(needsReplan(planned, { region: '성수', slots: ['cafe', 'lunch'], transport: 'walk', taste: '  ' }), false);
  assert.equal(needsReplan(planned, { region: '성수', slots: ['lunch'], transport: 'walk', taste: '' }), true);
  assert.equal(needsReplan(planned, { region: '성수', slots: ['lunch', 'cafe'], transport: 'car', taste: '' }), true);
  assert.equal(needsReplan(planned, { region: '성수', slots: ['lunch', 'cafe'], transport: 'walk', taste: '실내' }), true);
  assert.equal(needsReplan(planned, { region: '연남', slots: ['lunch', 'cafe'], transport: 'walk', taste: '' }), true);
});

test('planInputs: 자동으로 짤 때는 취향을 보내지 않는다', () => {
  const input = { region: '성수', slots: ['dinner', 'lunch'] as const, transport: 'walk' as const, taste: ' 실내 ' };
  assert.deepEqual(planInputs({ ...input, slots: [...input.slots] }, false), { region: '성수', slots: ['lunch', 'dinner'], transport: 'walk', taste: '' });
  assert.deepEqual(planInputs({ ...input, slots: [...input.slots] }, true), { region: '성수', slots: ['lunch', 'dinner'], transport: 'walk', taste: '실내' });
});

test('이름 칸 없이 저장하면 기본 이름("성수 코스")이 들어간다', () => {
  const args = saveCourseArgs(plan('walk'), { title: '', region: '성수', date: null, partySize: null });
  assert.equal(args.p_title, '성수 코스');
  assert.equal(args.p_course_date, null);
});
