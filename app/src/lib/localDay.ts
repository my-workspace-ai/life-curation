/**
 * 달력 날짜 계산 — 순수 함수 (Node 테스트용).
 * 시간대 오프셋(분)을 받아 기기 시간대와 무관하게 테스트할 수 있게 한다. 기본값은 기기 시간대.
 */
export const DAY_MS = 86_400_000;

/** 기기 시간대 오프셋(분, 한국 = 540). Date#getTimezoneOffset 은 부호가 반대다 */
export function deviceOffsetMinutes(at: Date = new Date()): number {
  return -at.getTimezoneOffset();
}

/** 시각 → 그 시간대의 달력 일 번호 (1970-01-01 = 0) */
export function localDayNumber(at: Date, offsetMinutes: number): number {
  return Math.floor((at.getTime() + offsetMinutes * 60_000) / DAY_MS);
}

/** 그 시간대의 시각 성분 (월 1~12, 시 0~23) */
export function localParts(at: Date, offsetMinutes: number): { year: number; month: number; day: number; hour: number } {
  const shifted = new Date(at.getTime() + offsetMinutes * 60_000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
  };
}

/** 'YYYY-MM-DD' → 일 번호. 형식이 아니거나 없는 날짜면 null */
export function dateDayNumber(date: string | null | undefined): number | null {
  if (typeof date !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const t = Date.UTC(y, mo - 1, d);
  const check = new Date(t);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return Math.round(t / DAY_MS);
}

/** 일 번호 → 'YYYY-MM-DD' (dateDayNumber 의 반대) */
export function dayNumberToDate(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** ISO 시각 문자열 → Date. 읽을 수 없으면 null */
export function parseIso(iso: string | null | undefined): Date | null {
  if (typeof iso !== 'string' || iso === '') return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t) : null;
}

/** 저장 시각부터 오늘까지 지난 달력 일수 (저장한 날 = 0, 미래 시각이면 0). 읽을 수 없으면 null */
export function daysSince(iso: string | null | undefined, now: Date, offsetMinutes: number = deviceOffsetMinutes(now)): number | null {
  const at = parseIso(iso);
  if (at === null) return null;
  return Math.max(0, localDayNumber(now, offsetMinutes) - localDayNumber(at, offsetMinutes));
}
