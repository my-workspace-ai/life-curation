/** 약속 날짜 달력 — 순수 함수 (Node 테스트용). 서버와 같은 한국 날짜로 계산한다 */
import { DAY_MS, dateDayNumber, dayNumberToDate, localDayNumber } from './localDay.ts';
import { KST_OFFSET_MINUTES } from './placeDeadline.ts';

/** 서버가 받는 마지막 날: 오늘부터 90일 (docs/api-contract.md "약속 날짜") */
export const DATE_AHEAD_DAYS = 90;
export const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'] as const;

export interface DateRange {
  min: string;
  max: string;
}

/** 고를 수 있는 날짜. max 는 서버가 준 plan_date_max. 고를 날이 없으면 null */
export function dateRange(max: string | null, now: Date = new Date()): DateRange | null {
  const today = localDayNumber(now, KST_OFFSET_MINUTES);
  const last = dayNumberToDate(today + DATE_AHEAD_DAYS);
  const r = { min: dayNumberToDate(today), max: max !== null && max < last ? max : last };
  return r.max < r.min ? null : r;
}

export const inRange = (date: string, r: DateRange): boolean => date >= r.min && date <= r.max;

/** '2026-12-31' → '2026-12' */
export const monthOf = (date: string): string => date.slice(0, 7);

export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}

/** 처음 펼칠 달: 고른 날의 달. 없으면 칩에 없는 날이 있는 다음 주의 달 */
export function startMonth(selected: string | null, r: DateRange): string {
  if (selected !== null && inRange(selected, r)) return monthOf(selected);
  const next = dayNumberToDate((dateDayNumber(r.min) as number) + 7);
  return monthOf(next < r.max ? next : r.max);
}

/** 일요일부터 시작하는 주 단위 날짜. 다른 달의 자리는 null */
export function monthWeeks(month: string): Array<Array<string | null>> {
  const first = dateDayNumber(`${month}-01`);
  if (first === null) return [];
  const count = (dateDayNumber(`${shiftMonth(month, 1)}-01`) as number) - first;
  const lead = new Date(first * DAY_MS).getUTCDay();
  const cells = Array.from({ length: Math.ceil((lead + count) / 7) * 7 }, (_, i) => (i < lead || i >= lead + count ? null : dayNumberToDate(first + i - lead)));
  return Array.from({ length: cells.length / 7 }, (_, w) => cells.slice(w * 7, w * 7 + 7));
}

/** '2026년 12월' */
export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${y}년 ${m}월`;
}

/** 화면 낭독기용 '2026년 12월 24일 목요일' */
export function spokenDate(date: string): string {
  const day = dateDayNumber(date);
  return day === null ? date : `${monthLabel(date)} ${Number(date.slice(8))}일 ${WEEKDAYS[new Date(day * DAY_MS).getUTCDay()]}요일`;
}
