/**
 * 관리자 RPC 응답(admin_*) → 화면 모델 — 순수 함수 (Node 테스트용)
 * 함수 정의: supabase/migrations/20261202090000_admin.sql
 */
import type { MonthUsage } from './adminCost.ts';

/** user < vip(결제 없이 최고 플랜) < super_admin. 앱에서 바꿀 수 있는 건 user ↔ vip 뿐이다 */
export type UserRole = 'user' | 'vip' | 'super_admin';

export const ROLE_LABEL: Record<UserRole, string> = { user: '일반', vip: 'VIP', super_admin: '최고 관리자' };

export function toRole(v: unknown): UserRole {
  return v === 'vip' || v === 'super_admin' ? v : 'user';
}

export interface AdminUser {
  userId: string;
  nickname: string | null;
  emailMasked: string | null;
  role: UserRole;
  isSuperAdmin: boolean;
  createdAt: string | null;
  lastSignInAt: string | null;
  postCount: number;
  placeCount: number;
  analyses30d: number;
}

export interface AdminOverview {
  totalUsers: number;
  activeUsers30d: number;
  newUsers7d: number;
  totalPosts: number;
  totalPlaces: number;
  requestsToday: number;
  /** 전체 하루 한도 카운터 (캐시 미스만 셈). 오늘 행이 없으면 0 */
  globalQuotaUsedToday: number;
}

export interface DailyUsage {
  day: string;
  requests: number;
  fresh: number;
  cached: number;
  failed: number;
  rateLimited: number;
  youtube: number;
  instagram: number;
  tiktok: number;
  claudeInputTokens: number;
  claudeOutputTokens: number;
  hikerapiCalls: number;
  youtubeUnits: number;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** PostgREST 는 bigint 를 숫자 또는 문자열로 줄 수 있다 */
export function num(v: unknown): number {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

const rows = (data: unknown): Record<string, unknown>[] => (Array.isArray(data) ? data.filter(isObject) : []);

export function toAdminUsers(data: unknown): AdminUser[] {
  return rows(data)
    .filter((r) => typeof r.user_id === 'string')
    .map((r) => ({
      userId: r.user_id as string,
      nickname: str(r.nickname),
      emailMasked: str(r.email_masked),
      role: toRole(r.role),
      isSuperAdmin: r.role === 'super_admin',
      createdAt: str(r.created_at),
      lastSignInAt: str(r.last_sign_in_at),
      postCount: num(r.post_count),
      placeCount: num(r.place_count),
      analyses30d: num(r.analyses_30d),
    }));
}

/** RETURNS TABLE 함수는 행 배열로 온다 → 첫 행 */
export function toOverview(data: unknown): AdminOverview | null {
  const r = rows(data)[0];
  if (!r) return null;
  return {
    totalUsers: num(r.total_users),
    activeUsers30d: num(r.active_users_30d),
    newUsers7d: num(r.new_users_7d),
    totalPosts: num(r.total_posts),
    totalPlaces: num(r.total_places),
    requestsToday: num(r.requests_today),
    globalQuotaUsedToday: num(r.global_quota_used_today),
  };
}

export function toDailyUsage(data: unknown): DailyUsage[] {
  return rows(data)
    .filter((r) => typeof r.day === 'string')
    .map((r) => ({
      day: r.day as string,
      requests: num(r.requests),
      fresh: num(r.fresh),
      cached: num(r.cached),
      failed: num(r.failed),
      rateLimited: num(r.rate_limited),
      youtube: num(r.youtube),
      instagram: num(r.instagram),
      tiktok: num(r.tiktok),
      claudeInputTokens: num(r.claude_input_tokens),
      claudeOutputTokens: num(r.claude_output_tokens),
      hikerapiCalls: num(r.hikerapi_calls),
      youtubeUnits: num(r.youtube_units),
    }));
}

export function toMonthUsage(data: unknown): MonthUsage | null {
  const r = rows(data)[0];
  if (!r) return null;
  return {
    monthStart: str(r.month_start),
    requests: num(r.requests),
    claudeInputTokens: num(r.claude_input_tokens),
    claudeOutputTokens: num(r.claude_output_tokens),
    hikerapiCalls: num(r.hikerapi_calls),
    hikerapiCallsAllTime: num(r.hikerapi_calls_all_time),
    youtubeUnitsMaxDay: num(r.youtube_units_max_day),
  };
}

export interface UsageSummary {
  requests: number;
  /** 캐시·저장분 응답 비율 (요청 0이면 0) */
  cachedRatio: number;
  failed: number;
  rateLimited: number;
  platformShare: { youtube: number; instagram: number; tiktok: number };
}

/** 기간 합계 (사용 탭 상단 숫자·플랫폼 비율) */
export function summarizeUsage(days: DailyUsage[]): UsageSummary {
  const sum = (k: keyof Omit<DailyUsage, 'day'>) => days.reduce((a, d) => a + d[k], 0);
  const requests = sum('requests');
  const byPlatform = sum('youtube') + sum('instagram') + sum('tiktok');
  const share = (n: number) => (byPlatform > 0 ? n / byPlatform : 0);
  return {
    requests,
    cachedRatio: requests > 0 ? sum('cached') / requests : 0,
    failed: sum('failed'),
    rateLimited: sum('rateLimited'),
    platformShare: { youtube: share(sum('youtube')), instagram: share(sum('instagram')), tiktok: share(sum('tiktok')) },
  };
}

/** "2026-12-01" 또는 ISO 시각 → "12/01" (형식이 어긋나면 null) */
export function formatMonthDay(v: string | null): string | null {
  const m = v?.match(/^\d{4}-(\d{2})-(\d{2})/);
  return m ? `${m[1]}/${m[2]}` : null;
}

/** 앱에서 바꿀 수 있는 다음 역할 (user ↔ vip). 최고 관리자·본인은 null */
export function nextRole(user: AdminUser, myUserId: string | null): 'user' | 'vip' | null {
  if (user.role === 'super_admin' || user.userId === myUserId) return null;
  return user.role === 'vip' ? 'user' : 'vip';
}

/** 역할 변경(admin_set_user_role) 오류 → 화면 문구 */
export function roleChangeErrorMessage(e: { code?: string; message?: string } | null | undefined): string {
  if (e?.code === 'P0002') return '회원을 찾지 못했어요. 목록을 새로고침해 주세요.';
  if (e?.code === '22023') return '앱에서는 일반·VIP만 지정할 수 있어요.';
  if (e?.code === '42501') return '이 회원의 역할은 바꿀 수 없어요 (본인·최고 관리자는 SQL Editor에서 바꿔요).';
  return adminErrorMessage(e);
}

/** 관리자 RPC 오류 → 화면 문구. 42501 = 최고 관리자 아님 */
export function adminErrorMessage(e: { code?: string; message?: string } | null | undefined): string {
  if (!e) return '알 수 없는 오류';
  if (e.code === '42501') return '최고 관리자만 볼 수 있어요.';
  if (e.code === 'PGRST202' || e.code === '42883') return '관리자 기능이 아직 서버에 배포되지 않았어요 (마이그레이션 필요).';
  return e.message ?? '알 수 없는 오류';
}

// ---- 공개 코스 신고 (admin_list_course_reports, 마이그레이션 20261202170000_course_moderation.sql) ----

export const REPORT_REASON_LABEL: Record<string, string> = {
  spam: '광고·도배',
  inappropriate: '부적절한 내용',
  privacy: '개인정보 노출',
  other: '기타',
};

export interface CourseReport {
  courseId: string;
  title: string;
  region: string | null;
  nickname: string;
  isPublic: boolean;
  hiddenAt: string | null;
  /** 지금까지 받은 신고 수 */
  reportCount: number;
  /** 관리자가 마지막으로 처리한 뒤 들어온 신고 수 (3이면 자동 숨김) */
  openReportCount: number;
  reasons: string[];
  lastReportedAt: string | null;
}

export function toCourseReports(data: unknown): CourseReport[] {
  return rows(data)
    .filter((r) => typeof r.course_id === 'string')
    .map((r) => ({
      courseId: r.course_id as string,
      title: str(r.title) ?? '(제목 없음)',
      region: str(r.region),
      nickname: str(r.nickname) ?? '익명',
      isPublic: r.is_public === true,
      hiddenAt: str(r.hidden_at),
      reportCount: num(r.report_count),
      openReportCount: num(r.open_report_count),
      reasons: Array.isArray(r.reasons) ? r.reasons.filter((x): x is string => typeof x === 'string') : [],
      lastReportedAt: str(r.last_reported_at),
    }));
}

/** 신고 사유 목록 → "광고·도배, 기타" */
export function formatReportReasons(reasons: readonly string[]): string {
  return reasons.map((r) => REPORT_REASON_LABEL[r] ?? r).join(', ');
}
