/**
 * 관리자 화면: 비용 추정 + 가안 가격 수입 시뮬레이션 — 순수 함수 (Node 테스트용)
 * 근거 데이터: admin_month_usage() (supabase/migrations/20261202090000_admin.sql)
 * 단가를 바꾸려면 COST_RATES 를 고치고 앱을 다시 빌드한다.
 */

export const COST_RATES = {
  /** 원/달러 환율 (가안) */
  usdKrw: 1400,
  /** Claude Haiku 5.5, 프롬프트 100K 토큰 이하 단가 (USD / 100만 토큰) */
  claudeInputUsdPerMTok: 0.1,
  claudeOutputUsdPerMTok: 0.5,
  /** HikerAPI 무료 호출 수 (계정 전체 누적) */
  hikerapiFreeCalls: 100,
  /** HikerAPI 호출당 단가 (USD). 미정이면 null → 비용을 "₩—"로 표시 */
  hikerapiUsdPerCall: null as number | null,
  /** YouTube Data API 하루 무료 쿼터 (unit) */
  youtubeDailyFreeUnits: 10_000,
  /** 월 운영비 상한 (CLAUDE.md: 월 3만원 이하) */
  monthlyBudgetKrw: 30_000,
};

export type CostRates = typeof COST_RATES;

/** 가안 가격 (ADR-021). 결제는 구현하지 않는다 */
export const PLAN_PRICES_KRW = { starter: 2_900, premium: 6_900 } as const;

export interface MonthUsage {
  monthStart: string | null;
  requests: number;
  claudeInputTokens: number;
  claudeOutputTokens: number;
  hikerapiCalls: number;
  hikerapiCallsAllTime: number;
  youtubeUnitsMaxDay: number;
}

export interface CostBreakdown {
  claudeKrw: number;
  /** 이번 달 유료 구간에 들어간 HikerAPI 호출 수 (무료분 제외) */
  hikerapiBillableCalls: number;
  /** 단가 미정이면 null */
  hikerapiKrw: number | null;
  youtubeKrw: number;
  /** 하루 최대 사용량 / 하루 무료 쿼터 (0~1 이상) */
  youtubeQuotaRatio: number;
  /** 알려진 비용 합계 (HikerAPI 단가 미정이면 HikerAPI 제외) */
  totalKrw: number;
  /** HikerAPI 유료 호출이 있는데 단가를 몰라 합계에서 빠졌는지 */
  totalIncomplete: boolean;
  /** 월 상한 대비 비율 */
  budgetRatio: number;
}

const nonNeg = (n: number): number => (Number.isFinite(n) && n > 0 ? n : 0);

/** 이번 달 호출 중 무료 누적분을 넘긴 호출 수. 누적 = 이전 달까지 + 이번 달 */
export function billableHikerCalls(monthCalls: number, allTimeCalls: number, freeCalls: number): number {
  const month = nonNeg(monthCalls);
  const before = Math.max(0, nonNeg(allTimeCalls) - month);
  const freeLeft = Math.max(0, nonNeg(freeCalls) - before);
  return Math.max(0, month - freeLeft);
}

export function estimateMonthlyCost(u: MonthUsage, r: CostRates = COST_RATES): CostBreakdown {
  const claudeUsd =
    (nonNeg(u.claudeInputTokens) / 1_000_000) * r.claudeInputUsdPerMTok +
    (nonNeg(u.claudeOutputTokens) / 1_000_000) * r.claudeOutputUsdPerMTok;
  const claudeKrw = claudeUsd * r.usdKrw;
  const billable = billableHikerCalls(u.hikerapiCalls, u.hikerapiCallsAllTime, r.hikerapiFreeCalls);
  const hikerapiKrw = r.hikerapiUsdPerCall === null ? (billable === 0 ? 0 : null) : billable * r.hikerapiUsdPerCall * r.usdKrw;
  const totalKrw = claudeKrw + (hikerapiKrw ?? 0);
  return {
    claudeKrw,
    hikerapiBillableCalls: billable,
    hikerapiKrw,
    youtubeKrw: 0,
    youtubeQuotaRatio: r.youtubeDailyFreeUnits > 0 ? nonNeg(u.youtubeUnitsMaxDay) / r.youtubeDailyFreeUnits : 0,
    totalKrw,
    totalIncomplete: hikerapiKrw === null,
    budgetRatio: r.monthlyBudgetKrw > 0 ? totalKrw / r.monthlyBudgetKrw : 0,
  };
}

export interface RevenueInput {
  /** 기준 회원 수 (30일 활성 회원) */
  baseUsers: number;
  /** 전환율 (%) */
  starterRatePct: number;
  premiumRatePct: number;
}

export interface RevenueEstimate {
  starterSubscribers: number;
  premiumSubscribers: number;
  revenueKrw: number;
}

const clampPct = (n: number): number => Math.min(100, nonNeg(n));

/** 기대값 기준 (구독자 수를 반올림하지 않는다). 스토어 수수료는 빼지 않는다 (미정) */
export function simulateRevenue(input: RevenueInput, prices = PLAN_PRICES_KRW): RevenueEstimate {
  const base = Math.floor(nonNeg(input.baseUsers));
  const starterSubscribers = (base * clampPct(input.starterRatePct)) / 100;
  const premiumSubscribers = (base * clampPct(input.premiumRatePct)) / 100;
  return {
    starterSubscribers,
    premiumSubscribers,
    revenueKrw: starterSubscribers * prices.starter + premiumSubscribers * prices.premium,
  };
}

/** 입력 칸 문자열 → 퍼센트 숫자 (쉼표·% 허용, 잘못되면 0, 0~100으로 자름) */
export function parsePercentInput(text: string): number {
  const n = Number(text.replace(/[,%\s]/g, ''));
  return clampPct(n);
}

/** 정수 천 단위 쉼표 (Intl 없이: Hermes 로캘 지원 차이를 피한다) */
export function formatInt(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const sign = n < 0 ? '-' : '';
  return sign + String(Math.round(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** ₩1,234 / 단가 미정(null)은 ₩— */
export function formatKrw(n: number | null): string {
  return n === null ? '₩—' : `${n < 0 ? '-' : ''}₩${formatInt(Math.abs(n))}`;
}

/** 0.374 → "37%", 0.004 → "0.4%" */
export function formatRatio(r: number): string {
  if (!Number.isFinite(r) || r <= 0) return '0%';
  const pct = r * 100;
  return pct < 1 ? `${pct.toFixed(1)}%` : `${Math.round(pct)}%`;
}

/** 1234567 → "1.23M", 4100 → "4.1K" */
export function formatTokens(n: number): string {
  const v = nonNeg(n);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(Math.round(v));
}
