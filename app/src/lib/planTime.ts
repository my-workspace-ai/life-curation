/**
 * 약속 시간 — 순수 함수 (Node 테스트용). "HH:MM", 한국 시각.
 * API 문서: docs/api-contract.md "바로 약속, 약속 시간, 약속 취소"
 */
import { formatCourseDate, type CourseSlot } from './course.ts';

export const isPlanTime = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5][05]$/.test(v);
export const planTime = (v: unknown): string | null => (isPlanTime(v) ? v : null);

const FIRST_HOUR = 9;
const LAST_HOUR = 23;
export const timeMinutes = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const two = (n: number): string => String(n).padStart(2, '0');

/** 고를 시. 칩에 없는 시각이 정해져 있으면 그 시도 보여 준다 */
export function hourChoices(time: string | null): Array<{ value: string; label: string }> {
  const hours = new Set(Array.from({ length: LAST_HOUR - FIRST_HOUR + 1 }, (_, i) => FIRST_HOUR + i));
  if (time !== null) hours.add(Number(time.slice(0, 2)));
  return [...hours].sort((a, b) => a - b).map((h) => ({ value: two(h), label: `${h}시` }));
}

/** 시를 골랐을 때의 시각. 고른 분은 남긴다 */
export const pickHour = (time: string | null, hour: string): string => `${hour}:${time === null ? '00' : time.slice(3)}`;

/** 고를 분. 정각과 30분이 아닌 시각이 정해져 있으면 그 분도 보여 준다 */
export function minuteChoices(time: string): Array<{ value: string; label: string }> {
  const minutes = new Set(['00', '30', time.slice(3)]);
  return [...minutes].sort().map((m) => ({ value: m, label: m === '00' ? '정각' : `${Number(m)}분` }));
}
export const pickMinute = (time: string, minute: string): string => `${time.slice(0, 2)}:${minute}`;

/** 이 시각부터는 점심, 저녁 전 칸을 짜지 않는다 */
const LUNCH_END = 15 * 60;
const DINNER_FROM = 17 * 60;

/** 약속 시간에 갈 수 있는 칸. 시간을 정하지 않았으면 모두 */
export function slotFits(slot: CourseSlot, time: string | null | undefined): boolean {
  if (!time) return true;
  const at = timeMinutes(time);
  return slot === 'dinner' || (slot === 'lunch' ? at < LUNCH_END : at < DINNER_FROM);
}

/** 식사 칸의 이름을 약속 시간에 따라 바꾼다. 카페와 볼거리는 그대로 */
export function slotAt<S extends CourseSlot>(slot: S, time: string | null | undefined): S | 'lunch' | 'dinner' {
  if (!time || (slot !== 'lunch' && slot !== 'dinner')) return slot;
  return slotFits('lunch', time) ? 'lunch' : 'dinner';
}

/** 한 곳뿐인 약속의 칸 이름. 여러 칸이면 저장한 순서를 지킨다 */
export function timedStops<T extends { slot: CourseSlot }>(stops: T[], time: string | null | undefined): T[] {
  return stops.length === 1 && slotAt(stops[0].slot, time) !== stops[0].slot ? [{ ...stops[0], slot: slotAt(stops[0].slot, time) }] : stops;
}

/** "12월 5일 (토) 18:30". 시간이 없으면 날짜만, 날짜가 없으면 null */
export function whenLabel(date: string | null | undefined, time: string | null | undefined, now: Date = new Date()): string | null {
  const day = formatCourseDate(date, now);
  return day && time ? `${day} ${time}` : day;
}

const UNDATED = '날짜 미정';

/** "12월 5일 (토) → 12월 12일 (토)". 앞의 값을 모르거나 바뀌지 않았으면 null */
export function changeLine(before: { date?: string | null; time?: string | null }, after: { date?: string | null; time?: string | null }, now: Date = new Date()): string | null {
  if (before.date === undefined || after.date === undefined) return null;
  const from = whenLabel(before.date, before.time, now) ?? UNDATED;
  const to = whenLabel(after.date, after.time, now) ?? UNDATED;
  return from === to ? null : `${from} → ${to}`;
}
