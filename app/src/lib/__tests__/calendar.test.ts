// 약속 날짜 달력: 범위, 월말, 윤년, 상한
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { dateRange, inRange, monthLabel, monthOf, monthWeeks, shiftMonth, spokenDate, startMonth } from '../calendar.ts';

const at = (iso: string) => new Date(iso);

test('범위: 한국 오늘부터 90일, 서버 상한이 이르면 그 날까지', () => {
  // 한국은 12월 4일 0시 30분
  assert.deepEqual(dateRange(null, at('2026-12-03T15:30:00Z')), { min: '2026-12-04', max: '2027-03-04' });
  assert.deepEqual(dateRange('2026-12-20', at('2026-12-03T03:00:00Z')), { min: '2026-12-03', max: '2026-12-20' });
  assert.equal(dateRange('2027-12-31', at('2026-12-03T03:00:00Z'))?.max, '2027-03-03');
  assert.deepEqual(dateRange('2026-12-03', at('2026-12-03T03:00:00Z')), { min: '2026-12-03', max: '2026-12-03' });
  assert.equal(dateRange('2026-12-02', at('2026-12-03T03:00:00Z')), null);
  const r = { min: '2026-12-03', max: '2026-12-20' };
  assert.deepEqual(['2026-12-02', '2026-12-03', '2026-12-20', '2026-12-21'].map((d) => inRange(d, r)), [false, true, true, false]);
});

test('달력: 월말과 윤년, 달을 넘길 때 해가 바뀐다', () => {
  const days = (m: string) => monthWeeks(m).flat().filter((d): d is string => d !== null);
  assert.deepEqual([days('2026-12').length, days('2027-02').length, days('2028-02').length, days('2100-02').length, days('2026-04').length], [31, 28, 29, 28, 30]);
  assert.equal(days('2028-02').at(-1), '2028-02-29');
  assert.ok(monthWeeks('2026-12').every((w) => w.length === 7));
  // 2026년 12월 1일은 화요일, 2027년 2월은 월요일부터 28일
  assert.equal(monthWeeks('2026-12')[0].indexOf('2026-12-01'), 2);
  assert.equal(monthWeeks('2026-02').length, 4);
  assert.deepEqual([shiftMonth('2026-12', 1), shiftMonth('2027-01', -1), shiftMonth('2026-11', 3)], ['2027-01', '2026-12', '2027-02']);
  assert.deepEqual([monthOf('2026-12-31'), monthLabel('2027-01')], ['2026-12', '2027년 1월']);
});

test('처음 펼치는 달: 고른 날, 없으면 다음 주. 상한을 넘지 않는다', () => {
  const r = { min: '2026-12-28', max: '2027-03-28' };
  assert.equal(startMonth('2027-02-10', r), '2027-02');
  assert.equal(startMonth(null, r), '2027-01');
  assert.equal(startMonth('2026-12-01', r), '2027-01', '지난 날이면 고른 날을 따르지 않는다');
  assert.equal(startMonth(null, { min: '2026-12-28', max: '2026-12-30' }), '2026-12');
});

test('화면 낭독: 날짜를 모두 읽는다', () => {
  assert.equal(spokenDate('2026-12-24'), '2026년 12월 24일 목요일');
  assert.equal(spokenDate('2028-02-29'), '2028년 2월 29일 화요일');
  assert.equal(spokenDate('x'), 'x');
});
