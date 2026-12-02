// 장소 마감일(ends_on·ends_reason) 검증 — 계약 docs/api-contract.md "마감일".
// 모델이 낸 날짜를 그대로 믿지 않는다. 캡션에 같은 월·일이 숫자로 적혀 있을 때만 받고,
// 캡션에 연도가 없으면 연도는 서버가 분석일(KST) 기준으로 정한다.

export type EndsReason = "popup" | "limited" | "seasonal";

export const ENDS_REASONS: readonly EndsReason[] = ["popup", "limited", "seasonal"];

/** 분석일 기준 이 일수를 넘게 벗어난 날짜는 잘못 읽은 것으로 보고 버린다 */
export const MAX_DISTANCE_DAYS = 366;

const DAY_MS = 86_400_000;
const KST_OFFSET_MS = 9 * 3_600_000;

export interface DateParts {
  year: number;
  month: number;
  day: number;
}

export interface CaptionDate {
  /** 캡션에 적힌 연도 (두 자리면 2000년대로). 없으면 null */
  year: number | null;
  month: number;
  day: number;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function formatDate(p: DateParts): string {
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** 실제로 있는 날짜인지 (2월 30일 등 거름) */
export function isRealDate(p: DateParts): boolean {
  if (p.month < 1 || p.month > 12 || p.day < 1 || p.day > 31) return false;
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day));
  return d.getUTCFullYear() === p.year && d.getUTCMonth() === p.month - 1 && d.getUTCDate() === p.day;
}

/** 한국 시간 기준 오늘 */
export function kstToday(now: Date): DateParts {
  const k = new Date(now.getTime() + KST_OFFSET_MS);
  return { year: k.getUTCFullYear(), month: k.getUTCMonth() + 1, day: k.getUTCDate() };
}

function dayNumber(p: DateParts): number {
  return Math.round(Date.UTC(p.year, p.month - 1, p.day) / DAY_MS);
}

/**
 * 캡션 속 숫자 날짜 표현: "12월 31일", "12.31", "12/31", "2026.12.31", "26.12.31", "2026년 12월 24일".
 * 앞뒤가 숫자면(전화번호·가격) 날짜로 보지 않는다. 월·일 범위를 벗어나면 뺀다.
 * 범위("2025.12.1~2.28", "12월 1일부터 2월 28일")의 끝 날짜에 연도가 없으면 앞 날짜의 연도를 물려받고,
 * 끝 월이 시작 월보다 작으면 다음 해로 본다.
 */
export function captionDates(caption: string): CaptionDate[] {
  // 네 자리 연도 | 두 자리 연도(뒤에 날짜가 더 이어지면 "12/1-12/31" 같은 범위이므로 연도로 보지 않음) | 월·일만
  const sep = String.raw`\s*(?:년|[./-])\s*`;
  const md = String.raw`(\d{1,2})\s*(?:월|[./-])\s*(\d{1,2})`;
  const re = new RegExp(
    String.raw`(?<!\d)(?:(\d{4})${sep}${md}(?!\d)|(\d{2})${sep}${md}(?!\d|\s*[./-]\s*\d)|${md}(?!\d))`,
    "g",
  );
  const rangeGap = /^\s*일?\s*(?:~|〜|∼|-|–|—|부터)\s*$/;
  const out: CaptionDate[] = [];
  let prev: { date: CaptionDate; end: number } | null = null;
  for (const m of caption.matchAll(re)) {
    const end = m.index + m[0].length;
    let year: number | null = null;
    let month: number;
    let day: number;
    if (m[1] !== undefined) {
      year = Number(m[1]);
      month = Number(m[2]);
      day = Number(m[3]);
    } else if (m[4] !== undefined) {
      year = 2000 + Number(m[4]);
      month = Number(m[5]);
      day = Number(m[6]);
    } else {
      month = Number(m[7]);
      day = Number(m[8]);
    }
    if (month < 1 || month > 12 || day < 1 || day > 31) {
      prev = null;
      continue;
    }
    if (year === null && prev !== null && prev.date.year !== null && rangeGap.test(caption.slice(prev.end, m.index))) {
      year = month < prev.date.month ? prev.date.year + 1 : prev.date.year;
    }
    const date = { year, month, day };
    out.push(date);
    prev = { date, end };
  }
  return out;
}

/**
 * 연도 없는 월·일 → 작년·올해·내년 중 분석일에 가장 가까운 날짜 (거리가 같으면 모델 연도, 그다음 미래 쪽).
 * 지난 날짜가 더 가까우면 그대로 둔다 (다음 해로 밀면 끝난 행사가 내년 마감이 된다).
 * 그해에 없는 날짜(2월 29일)는 후보에서 뺀다. 후보가 없으면 null.
 */
function nearestYear(month: number, day: number, today: DateParts, claimedYear: number): number | null {
  const base = dayNumber(today);
  let best: { year: number; dist: number } | null = null;
  for (const year of [today.year + 1, today.year, today.year - 1]) {
    const p = { year, month, day };
    if (!isRealDate(p)) continue;
    const dist = Math.abs(dayNumber(p) - base);
    if (best === null || dist < best.dist || (dist === best.dist && year === claimedYear)) best = { year, dist };
  }
  return best?.year ?? null;
}

/**
 * 모델이 낸 ends_on → 검증한 YYYY-MM-DD 또는 null.
 * 1. 형식 YYYY-MM-DD (실제 있는 날짜)
 * 2. 같은 월·일이 캡션 날짜 표현에 있어야 한다 (없으면 지어낸 것으로 본다)
 * 3. 캡션에 그 월·일의 연도가 적혀 있으면(범위 끝 날짜는 앞 날짜의 연도를 물려받음) 그 연도(모델 연도와 같은 것이 있으면 그것).
 *    연도가 없으면 작년·올해·내년 중 분석일에 가장 가까운 날짜. 지난 날짜를 다음 해로 밀지 않는다
 * 4. 분석일 ±366일 밖이면 버린다
 */
export function resolveEndsOn(raw: unknown, caption: string, now: Date): string | null {
  if (typeof raw !== "string") return null;
  const m = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})\s*$/.exec(raw);
  if (!m) return null;
  const claimed = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
  if (!isRealDate(claimed)) return null;

  const mentions = captionDates(caption).filter((d) => d.month === claimed.month && d.day === claimed.day);
  if (mentions.length === 0) return null;

  const today = kstToday(now);
  const years = mentions.map((d) => d.year).filter((y): y is number => y !== null);
  let year: number;
  if (years.length > 0) {
    year = years.includes(claimed.year) ? claimed.year : years[0];
  } else {
    const nearest = nearestYear(claimed.month, claimed.day, today, claimed.year);
    // 2월 29일처럼 가까운 해에 없는 날짜면 버린다
    if (nearest === null) return null;
    year = nearest;
  }
  const resolved = { year, month: claimed.month, day: claimed.day };
  if (!isRealDate(resolved)) return null;
  if (Math.abs(dayNumber(resolved) - dayNumber(today)) > MAX_DISTANCE_DAYS) return null;
  return formatDate(resolved);
}

const REASON_ALIASES: Record<string, EndsReason> = {
  popup: "popup",
  "pop-up": "popup",
  팝업: "popup",
  팝업스토어: "popup",
  limited: "limited",
  기간한정: "limited",
  한정: "limited",
  seasonal: "seasonal",
  season: "seasonal",
  시즌: "seasonal",
  시즌메뉴: "seasonal",
  계절메뉴: "seasonal",
};

/** 모델이 낸 ends_reason → popup | limited | seasonal | null (공백·대소문자 무시) */
export function normalizeEndsReason(raw: unknown): EndsReason | null {
  if (typeof raw !== "string") return null;
  return REASON_ALIASES[raw.replace(/\s+/g, "").toLowerCase()] ?? null;
}

/** 장소 객체에 붙일 마감 필드. 검증한 날짜가 없으면 빈 객체 (필드를 생략한다) */
export function readDeadline(
  raw: Record<string, unknown>,
  caption: string,
  now: Date,
): { ends_on: string; ends_reason: EndsReason | null } | Record<string, never> {
  const endsOn = resolveEndsOn(raw.ends_on, caption, now);
  if (endsOn === null) return {};
  return { ends_on: endsOn, ends_reason: normalizeEndsReason(raw.ends_reason) };
}

/** 이미 검증해 저장한 값(캐시·DB 행)을 다시 읽을 때: 형식만 확인 */
export function readStoredDeadline(raw: Record<string, unknown>): { ends_on: string; ends_reason: EndsReason | null } | Record<string, never> {
  const v = raw.ends_on;
  if (typeof v !== "string") return {};
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (!m) return {};
  const parts = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
  if (!isRealDate(parts)) return {};
  const reason = typeof raw.ends_reason === "string" && (ENDS_REASONS as readonly string[]).includes(raw.ends_reason)
    ? (raw.ends_reason as EndsReason)
    : null;
  return { ends_on: formatDate(parts), ends_reason: reason };
}
