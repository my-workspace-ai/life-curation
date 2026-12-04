// 장소 마감일(ends_on·ends_reason) 검증 — 계약 docs/api-contract.md "마감일".
// 모델이 낸 날짜를 그대로 믿지 않는다. 캡션에 같은 월·일이 숫자로 적혀 있을 때만 받고,
// 캡션에 연도가 없으면 연도는 서버가 분석일(KST) 기준으로 정한다.

export type EndsReason = "popup" | "limited" | "seasonal";

export const ENDS_REASONS: readonly EndsReason[] = ["popup", "limited", "seasonal"];

/** 분석일 기준 이 일수를 넘게 벗어난 날짜는 잘못 읽은 것으로 보고 버린다 */
export const MAX_DISTANCE_DAYS = 366;
/** 캡션에 연도도 시작일도 없을 때 믿는 가장 먼 날짜 (7월에 분석한 "12월 31일까지"는 181일 뒤) */
export const MAX_YEARLESS_DAYS = 200;
/** 끝난 범위와 다가오는 범위 중에서 고를 때, 다음 해 시작일을 다가오는 쪽으로 읽는 한도 (12월에 분석한 5/10~5/20은 지난 행사) */
export const MAX_START_AHEAD_DAYS = 120;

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

/** 날짜 바로 뒤에 이어지는 같은 달의 끝 날: "12월 5" 뒤의 "일~31일", "12.1" 뒤의 "(월)-31(수)", "일부터 25일까지" */
const SAME_MONTH_END = /^\s*일?\s*\.?\s*(?:\([^)]{1,4}\))?\s*(?:~|〜|∼|-|–|—|부터)\s*(\d{1,2})(?!\d)(\s*일)?/;
/** 끝 날이 아니라 시각, 가격, 인원, 다음 날짜인 숫자 (일이 붙지 않았을 때) */
const NOT_A_DAY = /^(?:[:：시분월년만천백원명인개곳팀층%도주차회잔세대호번박관점여달엔불kK]|\s*[./-]\s*\d|\s+(?:시|월|만|천|원|명|퍼센트|달러|유로|엔|불)(?![가-힣])|\s+(?:만|천)\s*원|\s+여\s*[가-힣]|\s*[ap]\.?m(?![a-z])|유로)/i;

function sameMonthEnd(tail: string, startDay: number): { day: number; length: number } | null {
  const m = SAME_MONTH_END.exec(tail);
  if (m === null) return null;
  const day = Number(m[1]);
  const rest = tail.slice(m[0].length);
  if (day <= startDay || day > 31 || (m[2] === undefined ? NOT_A_DAY.test(rest) : /^\s*(?:간|동안|차)/.test(rest))) return null;
  return { day, length: m[0].length };
}

/**
 * 캡션 속 숫자 날짜 표현: "12월 31일", "12.31", "12/31", "2026.12.31", "26.12.31", "2026년 12월 24일".
 * 앞뒤가 숫자면(전화번호·가격) 날짜로 보지 않는다. 월·일 범위를 벗어나면 뺀다.
 * 범위("2025.12.1~2.28", "12월 1일부터 2월 28일")의 끝 날짜에 연도가 없으면 앞 날짜의 연도를 물려받고,
 * 끝 월이 시작 월보다 작으면 다음 해로 본다. 끝 날짜에 달이 없으면("12월 5일~31일") 앞 날짜의 달이다.
 */
export function captionDates(caption: string): CaptionDate[] {
  return mentionsOf(caption).map((m) => m.date);
}

/** 날짜가 아닌 점 표기 범위: 앞말이 가격이나 주차("가격 1.2~15")이거나 뒤에 단위가 붙는다("3.5-20m", "2.5~3.5만") */
const DECIMAL_RANGE = new RegExp(
  ["(?<=(?:가격대?|요금|입장료|주차|평점|별점)\\s*[:：]?\\s*)R(?![\\d.])", "(?<![\\d.])R(?=\\s?(?:[ckm]?m|k?g|m?l)(?![a-z])|(?:[만천]원?|원)대?(?![가-힣])|[점평톤배](?![가-힣]))"]
    .join("|")
    .replaceAll("R", "\\d{1,2}\\.\\d{1,2}\\s*[~〜∼–—-]\\s*\\d{1,2}(?:\\.\\d{1,2})?"),
  "gi",
);

/** 날짜와, 범위의 끝이면 시작 날짜 */
interface Mention {
  date: CaptionDate;
  start: CaptionDate | null;
}

function mentionsOf(caption: string): Mention[] {
  // 네 자리 연도 | 두 자리 연도(뒤에 날짜가 더 이어지면 "12/1-12/31" 같은 범위이므로 연도로 보지 않음) | 월·일만
  const sep = String.raw`\s*(?:년|[./-])\s*`;
  const md = String.raw`(\d{1,2})\s*(?:월|[./-])\s*(\d{1,2})`;
  const re = new RegExp(
    String.raw`(?<!\d)(?:(\d{4})${sep}${md}(?!\d)|(\d{2})${sep}${md}(?!\d|\s*[./-]\s*\d)|${md}(?!\d))`,
    "g",
  );
  const rangeGap = /^\s*일?\s*\.?\s*(?:\([^)]{1,4}\))?\s*(?:~|〜|∼|-|–|—|부터)\s*$/;
  const out: Mention[] = [];
  let prev: { date: CaptionDate; end: number } | null = null;
  caption = caption.replace(DECIMAL_RANGE, (s) => "x".repeat(s.length));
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
    const start: CaptionDate | null = prev !== null && rangeGap.test(caption.slice(prev.end, m.index)) ? prev.date : null;
    if (year === null && start !== null && start.year !== null && prev !== null) {
      year = month < prev.date.month ? prev.date.year + 1 : prev.date.year;
    }
    const date: CaptionDate = { year, month, day };
    out.push({ date, start });
    prev = { date, end };
    const tail = caption.slice(end);
    // "3-5-10"은 범위가 아니다
    const last = m[0].includes("-") && /^\s*-/.test(tail) ? null : sameMonthEnd(tail, day);
    if (last !== null) {
      const endDate: CaptionDate = { year, month, day: last.day };
      out.push({ date: endDate, start: date });
      prev = { date: endDate, end: end + last.length };
    }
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
 * 연도 없는 범위의 끝 날짜 연도. 작년·올해·내년에 시작하는 구간 중 오늘을 포함하는 것, 없으면 가까운 것 (거리가 같으면 올해).
 * 다가오는 쪽이 가까워도 다음 해이고 시작까지 한도보다 멀면 끝난 쪽으로 읽는다.
 */
function endYear(start: CaptionDate, end: CaptionDate, today: DateParts): number | null {
  const base = dayNumber(today);
  const wraps = end.month < start.month || (end.month === start.month && end.day < start.day) ? 1 : 0;
  const spans = [today.year, today.year + 1, today.year - 1].flatMap((year) => {
    const from = { year, month: start.month, day: start.day };
    const to = { year: year + wraps, month: end.month, day: end.day };
    if (!isRealDate(from) || !isRealDate(to)) return [];
    const ahead = dayNumber(from) - base;
    if (year !== today.year && ahead > MAX_START_AHEAD_DAYS) return [];
    return [{ endYear: to.year, dist: Math.max(0, ahead, base - dayNumber(to)) }];
  });
  return spans.sort((a, b) => a.dist - b.dist)[0]?.endYear ?? null;
}

/**
 * 모델이 낸 ends_on → 검증한 YYYY-MM-DD 또는 null.
 * 1. 형식 YYYY-MM-DD (실제 있는 날짜)
 * 2. 같은 월·일이 캡션 날짜 표현에 있어야 한다 (없으면 지어낸 것으로 본다)
 * 3. 캡션에 그 월·일의 연도가 적혀 있으면(범위 끝 날짜는 앞 날짜의 연도를 물려받음) 그 연도(모델 연도와 같은 것이 있으면 그것).
 *    연도 없는 범위면 오늘을 포함하는 구간, 없으면 가까운 구간의 해로 읽는다 (endYear).
 *    시작일도 없으면 작년·올해·내년 중 분석일에 가장 가까운 날짜이고, 200일보다 멀면 버린다
 * 4. 분석일 ±366일 밖이면 버린다
 */
export function resolveEndsOn(raw: unknown, caption: string, now: Date): string | null {
  if (typeof raw !== "string") return null;
  const m = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})\s*$/.exec(raw);
  if (!m) return null;
  const claimed = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
  if (!isRealDate(claimed)) return null;

  const mentions = mentionsOf(caption).filter(({ date: d }) => d.month === claimed.month && d.day === claimed.day);
  if (mentions.length === 0) return null;

  const today = kstToday(now);
  const years = mentions.map((x) => x.date.year).filter((y): y is number => y !== null);
  const start = mentions.find((x) => x.start !== null)?.start ?? null;
  let year: number | null;
  if (years.length > 0) year = years.includes(claimed.year) ? claimed.year : years[0];
  else if (start !== null) year = endYear(start, { year: null, month: claimed.month, day: claimed.day }, today);
  else year = nearestYear(claimed.month, claimed.day, today, claimed.year);
  // 2월 29일처럼 가까운 해에 없는 날짜면 버린다
  if (year === null) return null;
  const resolved = { year, month: claimed.month, day: claimed.day };
  if (!isRealDate(resolved)) return null;
  const ahead = dayNumber(resolved) - dayNumber(today);
  if (years.length === 0 && start === null && Math.abs(ahead) > MAX_YEARLESS_DAYS) return null;
  if (Math.abs(ahead) > MAX_DISTANCE_DAYS) return null;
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
