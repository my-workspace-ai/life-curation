// 코스를 다녀왔다고 할 때 저장 장소도 남기고 되돌리기 (courseDone.ts)
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { claimedVisits, courseStage, markVisits, stopPlaceIds, toPlaceRows, toReviewTimes, undoTargets, undoVisits, type PlaceRow } from '../courseDone.ts';
import type { VisitOutcome } from '../placeVisit.ts';

const T = '2026-12-05T10:00:00.123456+00:00';
const row = (id: string, visitedAt: string | null = null, visitNote: string | null = null): PlaceRow => ({ id, visitedAt, visitNote });
const fake = (over: Record<string, VisitOutcome> = {}) => {
  const calls: string[] = [];
  return { calls, set: async (id: string, v: boolean): Promise<VisitOutcome> => (calls.push(`${id}:${v}`), over[id] ?? { ok: true, visit: { visitedAt: v ? T : null, visitNote: null } }) };
};

test('저장 장소인 칸만 한 번씩', () => {
  assert.deepEqual(stopPlaceIds([{ place_id: 'a' }, { place_id: null }, { place_id: 'b' }, { place_id: 'a' }]), ['a', 'b']);
});

test('남기기: 이미 다녀온 곳은 바꾸지 않고, 일부 실패와 지운 장소를 구분한다', async () => {
  const f = fake({ c: { ok: false, kind: 'retry' }, d: { ok: false, kind: 'not_found' } });
  const r = await markVisits(['a', 'b', 'c', 'd'], async () => [row('a'), row('b', T, '좋았어요'), row('c'), row('d')], f.set);
  assert.deepEqual(f.calls, ['a:true', 'c:true', 'd:true']);
  assert.deepEqual([...r.marks], [['a', T]]);
  assert.deepEqual(r.failed, ['c']);
  assert.deepEqual((await markVisits(['a'], async () => null, f.set)).failed, ['a']);
  assert.deepEqual((await markVisits(['a'], async () => { throw new Error('x'); }, f.set)).failed, ['a']);
  assert.deepEqual(await markVisits([], async () => assert.fail(), f.set), { marks: new Map(), failed: [], tried: new Map() });
});

test('다시 시도: 응답을 잃었지만 남은 곳은 되돌릴 수 있고, 전부터 다녀온 곳과 메모를 쓴 곳은 건드리지 않는다', async () => {
  const start = Date.parse(T) - 1_000;
  const lost = fake({ a: { ok: false, kind: 'retry' }, b: { ok: false, kind: 'retry' }, c: { ok: false, kind: 'retry' } });
  const first = await markVisits(['a', 'b', 'c'], async () => [row('a'), row('b'), row('c')], lost.set, new Map(), () => start);
  assert.deepEqual([first.marks.size, [...first.tried]], [0, [['a', start], ['b', start], ['c', start]]]);
  const rows = [row('a', T), row('b', T, '메모'), row('c', '2026-12-01T00:00:00Z'), row('d', T)];
  const f = fake();
  // 읽지 못하면 앞선 시도를 잊지 않는다
  const unread = await markVisits(['a', 'b', 'c', 'd'], async () => null, f.set, first.tried);
  assert.deepEqual([...unread.tried], [...first.tried]);
  const again = await markVisits(['a', 'b', 'c', 'd'], async () => rows, f.set, unread.tried);
  assert.deepEqual([[...again.marks], again.failed, again.tried.size, f.calls], [[['a', T]], [], 0, []]);
  assert.deepEqual(undoTargets(again.marks, rows, new Map()), ['a']);
  // 기기 시계가 조금 빨라도 되돌릴 수 있다
  assert.deepEqual([...claimedVisits([row('a', T)], new Map([['a', Date.parse(T) + 60_000]]))], [['a', T]]);
  // 안 간 곳인 것을 읽지 못한 시도는 남긴 것으로 보지 않는다
  assert.equal((await markVisits(['d'], async () => null, f.set)).tried.size, 0);
});

test('되돌리기 대상: 남긴 그대로인 곳만, 그 뒤 후기나 기록을 쓴 곳은 뺀다', () => {
  const marks = new Map(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => [id, T]));
  const at = Date.parse(T);
  const rows = [row('a', T), row('b', T, '한 줄'), row('c', '2026-12-05T11:00:00Z'), row('d', null), row('e', T), row('f', T), row('x', T)];
  assert.deepEqual(undoTargets(marks, rows, new Map([['e', at + 1000], ['f', at - 1000]])), ['a', 'f']);
});

test('되돌리기: 실패한 곳은 다시 시도할 수 있게 남기고, 읽지 못하면 아무것도 바꾸지 않는다', async () => {
  const marks = new Map([['a', T], ['b', T], ['c', T]]);
  const f = fake({ b: { ok: false, kind: 'retry' } });
  const read = async () => [row('a', T), row('b', T), row('c', T)];
  const r = await undoVisits(marks, read, async () => new Map([['c', Date.parse(T) + 5]]), f.set);
  assert.deepEqual(f.calls, ['a:false', 'b:false']);
  assert.deepEqual([r.undone, [...r.failed], r.kept], [['a'], [['b', T]], 1]);
  const g = fake();
  assert.deepEqual([...(await undoVisits(marks, read, async () => null, g.set)).failed.keys()], ['a', 'b', 'c']);
  assert.deepEqual([...(await undoVisits(marks, async () => null, async () => new Map(), g.set)).failed.keys()], ['a', 'b', 'c']);
  assert.deepEqual(g.calls, []);
});

test('응답 행: 모양이 다르면 버리고, 장소별 가장 늦은 후기 시각을 본다', () => {
  assert.deepEqual(toPlaceRows([{ id: 'a', visited_at: T, visit_note: '' }, null, {}]), [row('a', T)]);
  assert.deepEqual(toPlaceRows(null), []);
  const times = toReviewTimes([{ place_id: 'a', reviews: [{ updated_at: T }] }, { place_id: 'a', reviews: { updated_at: '2026-12-01T00:00:00Z' } }, { place_id: 'b', reviews: [] }, { place_id: null, reviews: [{ updated_at: T }] }]);
  assert.deepEqual([...times], [['a', Date.parse(T)]]);
});

test('코스의 상태마다 주 버튼이 하나다', () => {
  const now = new Date('2026-12-05T03:00:00Z');
  const base = { status: 'planned' as const, activatedAt: null, date: '2026-12-05', stops: [{ review: null }] as never };
  const stage = (over: object, later = false) => courseStage({ ...base, ...over }, now, '2026-12-05', later);
  assert.equal(stage({}), 'start');
  assert.equal(stage({ date: null }), 'start');
  assert.equal(stage({ date: '2026-12-06' }), 'idle');
  assert.equal(stage({ date: '2026-12-04' }), 'past');
  assert.equal(stage({ date: '2026-12-04' }, true), 'idle');
  assert.equal(stage({ status: 'active', activatedAt: '2026-12-05T01:00:00Z' }), 'active');
  assert.equal(stage({ status: 'active', activatedAt: '2026-12-04T01:00:00Z', date: '2026-12-04' }), 'past');
  assert.equal(stage({ status: 'done' }), 'done');
  assert.equal(stage({ stops: [{ review: {} }] }), 'reviewed');
});
