// 새 코스 만들기의 바꾸기와 빼기 (courseDraft.ts)
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TRANSPORT_RULES } from '../../../../supabase/functions/_shared/course.ts';
import type { CoursePlan, CourseSlot, CourseStop } from '../course.ts';
import { draftOfPlan, planWithDraft, swapPool, type EditablePlan } from '../courseDraft.ts';
import type { SavedPost } from '../myPosts.ts';
import { addStop, canSwap, dropStop, openSlots, swapStop } from '../pollCourse.ts';

const LAT = 37.54;
const place = (id: string, category: string | null, lat: number = LAT, over: Record<string, unknown> = {}) =>
  ({ id, place_name: id, address: null, category, lat, lng: 127.05, naver_map_url: null, kakao_map_url: 'k', ...over });
const posts = [
  { id: 'p', places: [place('점심집', '한식'), place('먼 카페', '카페', LAT + 0.02), place('새 카페', '카페', LAT + 0.004), place('뺀 카페', '카페', LAT + 0.001), place('숙소', '호텔'), place('모름', null)] },
] as unknown as SavedPost[];
const stop = (slot: CourseSlot, name: string, lat: number, saved = true): CourseStop => ({
  slot, source: saved ? 'saved' : 'suggested', place_id: saved ? name : null, place_name: name, address: null, category: null, lat, lng: 127.05, naver_map_url: 'n', kakao_map_url: 'k', leg_distance_m: null,
});
const plan = { transport: 'walk', stops: [stop('lunch', '점심집', LAT), stop('cafe', '옛 카페', LAT + 0.002, false)], missing: ['sight'], totalDistanceM: 0, taste: {} } as unknown as CoursePlan;
const ids = new Set(['점심집', '먼 카페', '새 카페', '숙소', '모름']);
const names = (p: EditablePlan) => p.stops.map((s) => s.place_name);
const made = (): EditablePlan => ({ ...plan, pool: swapPool(posts, ids, plan.stops, 'walk') });

test('바꿔 넣을 곳: 뺀 후보, 먼 곳, 코스에 넣지 않는 업종은 없다', () => {
  assert.deepEqual(made().pool?.map((c) => c.stop.place_id), ['점심집', '새 카페']);
  assert.ok(swapPool(posts, ids, plan.stops, 'transit').some((c) => c.stop.place_id === '먼 카페'));
  assert.deepEqual(swapPool(posts, ids, [], 'walk'), []);
});

test('한 구간의 최대 거리는 서버와 같다', () => {
  for (const [transport, rule] of Object.entries(TRANSPORT_RULES)) {
    const at = (m: number) => swapPool([{ id: 'p', places: [place('가', '카페', LAT + m / 111_195)] }] as unknown as SavedPost[], new Set(['가']), [plan.stops[0]], transport as CoursePlan['transport']).length;
    assert.equal(at(rule.legMaxM - 20), 1, transport);
    assert.equal(at(rule.legMaxM + 20), 0, transport);
  }
});

test('바꾸고 빼고 되살린다. 거리는 다시 잰다', () => {
  const d = draftOfPlan(made(), ids);
  assert.equal(canSwap(d, 'cafe'), true);
  assert.equal(canSwap(d, 'lunch'), false);
  const swapped = planWithDraft(made(), swapStop(d, 'cafe'));
  assert.deepEqual(names(swapped), ['점심집', '새 카페']);
  assert.ok(swapped.totalDistanceM > 400 && swapped.totalDistanceM < 480);
  // 근처 추천으로도 되돌아온다
  assert.deepEqual(names(planWithDraft(swapped, swapStop(draftOfPlan(swapped, ids), 'cafe'))), ['점심집', '옛 카페']);
  const dropped = planWithDraft(made(), dropStop(d, 'lunch'));
  assert.deepEqual(names(dropped), ['옛 카페']);
  assert.equal(dropped.stops[0].leg_distance_m, null);
  const again = draftOfPlan(dropped, ids);
  assert.deepEqual(openSlots(again), ['lunch']);
  assert.deepEqual(names(planWithDraft(dropped, addStop(again, 'lunch'))), ['점심집', '옛 카페']);
});

test('날짜를 바꿔 후보에서 빠진 곳은 바꿔 넣지 않는다', () => {
  assert.equal(canSwap(draftOfPlan(made(), new Set(['점심집'])), 'cafe'), false);
  assert.equal(canSwap(draftOfPlan(plan, ids), 'cafe'), false);
});
