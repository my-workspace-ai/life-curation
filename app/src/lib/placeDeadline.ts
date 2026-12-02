/**
 * 장소 마감일(ends_on·ends_reason) — 순수 함수 (Node 테스트용).
 * 규칙: docs/product/forgotten-revive.md 5절, 계약: docs/api-contract.md "마감일".
 */
import { dateDayNumber, localDayNumber } from './localDay.ts';

export type EndsReason = 'popup' | 'limited' | 'seasonal';

export interface PlaceDeadline {
  /** 'YYYY-MM-DD' (한국 달력 날짜) */
  endsOn: string;
  endsReason: EndsReason | null;
}

/** 마감 임박 = 오늘부터 이 일수 이내 (0 ≤ 남은 날 ≤ 7) */
export const DEADLINE_URGENT_DAYS = 7;

export const ENDS_REASON_LABEL: Record<EndsReason, string> = {
  popup: '팝업',
  limited: '기간 한정',
  seasonal: '시즌 메뉴',
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * analyze 응답의 장소·places 행 → 마감 정보. 필드가 없거나(구버전 서버·마감 없음) 형식이 틀리면 null.
 * `ends_on` 은 'YYYY-MM-DD' 로 시작하는 실제 날짜만 받는다.
 */
export function readPlaceDeadline(raw: unknown): PlaceDeadline | null {
  if (!isObject(raw)) return null;
  const v = raw.ends_on;
  if (typeof v !== 'string' || dateDayNumber(v) === null) return null;
  const r = raw.ends_reason;
  return {
    endsOn: v.slice(0, 10),
    endsReason: r === 'popup' || r === 'limited' || r === 'seasonal' ? r : null,
  };
}

/** 화면 모델(SavedPlace 의 endsOn·endsReason) → 마감 정보. 없으면 null */
export function readPlaceDeadlineOf(place: { endsOn?: string | null; endsReason?: EndsReason | null }): PlaceDeadline | null {
  return place.endsOn && dateDayNumber(place.endsOn) !== null ? { endsOn: place.endsOn, endsReason: place.endsReason ?? null } : null;
}

/** ends_on 은 한국 달력 날짜라 남은 날도 한국 시간(UTC+9)으로 센다. 기기 시간대와 무관 */
export const KST_OFFSET_MINUTES = 540;

/** 오늘(한국 날짜)부터 마감까지 남은 날 (오늘 = 0, 지났으면 음수). 날짜를 읽을 수 없으면 null */
export function daysUntil(endsOn: string | null | undefined, now: Date, offsetMinutes: number = KST_OFFSET_MINUTES): number | null {
  const end = dateDayNumber(endsOn);
  if (end === null) return null;
  return end - localDayNumber(now, offsetMinutes);
}

/** 마감 임박 (0~7일 남음) */
export function isDeadlineUrgent(endsOn: string | null | undefined, now: Date, offsetMinutes?: number): boolean {
  const left = daysUntil(endsOn, now, offsetMinutes);
  return left !== null && left >= 0 && left <= DEADLINE_URGENT_DAYS;
}

/** 마감이 지났는지 */
export function isDeadlinePassed(endsOn: string | null | undefined, now: Date, offsetMinutes?: number): boolean {
  const left = daysUntil(endsOn, now, offsetMinutes);
  return left !== null && left < 0;
}

/** 'YYYY-MM-DD' → '12월 31일'. 읽을 수 없으면 null */
export function monthDayLabel(endsOn: string | null | undefined): string | null {
  if (dateDayNumber(endsOn) === null) return null;
  const [, m, d] = (endsOn as string).slice(0, 10).split('-');
  return `${Number(m)}월 ${Number(d)}일`;
}

/** urgent: 7일 이내 / upcoming: 그 뒤 / ended: 지남 */
export type DeadlineTone = 'urgent' | 'upcoming' | 'ended';

export interface DeadlineBadge {
  /** 배지 글자: '오늘까지' · '내일까지' · '12월 31일까지' · '끝났어요' */
  label: string;
  tone: DeadlineTone;
  daysLeft: number;
  /** 스크린 리더용: '팝업, 12월 31일까지, 29일 남음' */
  a11yLabel: string;
}

/** 카드 배지. 마감이 없으면 null */
export function deadlineBadge(deadline: PlaceDeadline | null, now: Date, offsetMinutes?: number): DeadlineBadge | null {
  if (deadline === null) return null;
  const left = daysUntil(deadline.endsOn, now, offsetMinutes);
  const date = monthDayLabel(deadline.endsOn);
  if (left === null || date === null) return null;
  const reason = deadline.endsReason ? `${ENDS_REASON_LABEL[deadline.endsReason]}, ` : '';
  if (left < 0) {
    return { label: '끝났어요', tone: 'ended', daysLeft: left, a11yLabel: `${reason}${date}에 끝났어요` };
  }
  const label = left === 0 ? '오늘까지' : left === 1 ? '내일까지' : `${date}까지`;
  const remain = left === 0 ? '오늘 끝나요' : `${left}일 남음`;
  return {
    label,
    tone: left <= DEADLINE_URGENT_DAYS ? 'urgent' : 'upcoming',
    daysLeft: left,
    a11yLabel: `${reason}${date}까지, ${remain}`,
  };
}
