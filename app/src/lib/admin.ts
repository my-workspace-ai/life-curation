/**
 * 관리자 화면 데이터: security definer RPC(admin_*, is_super_admin) 호출 + 역할 훅.
 * 권한 검사는 DB 함수가 매번 한다 (일반 회원 토큰은 42501). 앱의 역할 확인은 링크·화면 표시용이다.
 * 함수 정의: supabase/migrations/20261202090000_admin.sql
 */
import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';

import type { MonthUsage } from './adminCost';
import {
  adminErrorMessage,
  roleChangeErrorMessage,
  toAdminUsers,
  toCourseReports,
  toDailyUsage,
  toMonthUsage,
  toOverview,
  type AdminOverview,
  type AdminUser,
  type CourseReport,
  type DailyUsage,
} from './adminData';
import { supabase } from './supabase';

/** 사용 탭 기간 (일) */
export const USAGE_DAYS = 14;
/** 회원 목록 한 번에 가져오는 수 */
export const USERS_PAGE = 50;

/** 로그인 회원이 최고 관리자인지 (undefined = 확인 중). 서버 오류·미배포면 false */
export function useIsSuperAdmin(session: Session | null | undefined): boolean | undefined {
  const userId = session?.user.id ?? null;
  const [state, setState] = useState<{ userId: string | null; value: boolean } | null>(null);
  useEffect(() => {
    if (!supabase || !userId) return;
    let alive = true;
    supabase.rpc('is_super_admin').then(({ data, error }) => {
      if (error) console.log(`[admin] role check error=${error.message}`);
      if (alive) setState({ userId, value: !error && data === true });
    });
    return () => {
      alive = false;
    };
  }, [userId]);
  if (!supabase || session === null) return false;
  if (session === undefined) return undefined;
  return state?.userId === userId ? state.value : undefined;
}

/** 회원 역할을 user ↔ vip 로 바꾼다 (DB 함수가 최고 관리자·대상 제한을 검사) */
export async function setUserRole(userId: string, role: 'user' | 'vip'): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!supabase) return { ok: false, message: '앱 설정(Supabase 주소·키)이 비어 있어요.' };
  const { error } = await supabase.rpc('admin_set_user_role', { p_user_id: userId, p_role: role });
  if (error) {
    console.log(`[admin] set role error code=${error.code} message=${error.message}`);
    return { ok: false, message: roleChangeErrorMessage(error) };
  }
  return { ok: true };
}

export interface AdminDashboard {
  overview: AdminOverview | null;
  users: AdminUser[];
  daily: DailyUsage[];
  month: MonthUsage | null;
}

export type AdminLoadResult = { ok: true; data: AdminDashboard } | { ok: false; message: string };

/** 화면에 필요한 네 RPC를 함께 부른다. 하나라도 실패하면 첫 오류 문구 */
export async function loadAdminDashboard(): Promise<AdminLoadResult> {
  if (!supabase) return { ok: false, message: '앱 설정(Supabase 주소·키)이 비어 있어요.' };
  const [overview, users, daily, month] = await Promise.all([
    supabase.rpc('admin_overview'),
    supabase.rpc('admin_list_users', { p_limit: USERS_PAGE, p_offset: 0 }),
    supabase.rpc('admin_daily_usage', { p_days: USAGE_DAYS }),
    supabase.rpc('admin_month_usage'),
  ]);
  const error = overview.error ?? users.error ?? daily.error ?? month.error;
  if (error) {
    console.log(`[admin] load error code=${error.code} message=${error.message}`);
    return { ok: false, message: adminErrorMessage(error) };
  }
  return {
    ok: true,
    data: {
      overview: toOverview(overview.data),
      users: toAdminUsers(users.data),
      daily: toDailyUsage(daily.data),
      month: toMonthUsage(month.data),
    },
  };
}

/** 신고 받은 공개 코스 (따로 불러 마이그레이션 전 서버여도 다른 탭은 그대로 보이게 한다) */
export async function loadCourseReports(): Promise<{ ok: true; reports: CourseReport[] } | { ok: false; message: string }> {
  if (!supabase) return { ok: false, message: '앱 설정(Supabase 주소·키)이 비어 있어요.' };
  const { data, error } = await supabase.rpc('admin_list_course_reports', { p_limit: 100 });
  if (error) {
    console.log(`[admin] reports error code=${error.code} message=${error.message}`);
    return { ok: false, message: adminErrorMessage(error) };
  }
  return { ok: true, reports: toCourseReports(data) };
}

/** 공개 코스 숨기기(true)·복구(false). 처리한 뒤 들어온 신고만 다시 자동 숨김에 센다 */
export async function setCourseHidden(courseId: string, hidden: boolean): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!supabase) return { ok: false, message: '앱 설정(Supabase 주소·키)이 비어 있어요.' };
  const { error } = await supabase.rpc('admin_set_course_hidden', { p_course_id: courseId, p_hidden: hidden });
  if (error) {
    console.log(`[admin] set hidden error code=${error.code} message=${error.message}`);
    return { ok: false, message: error.code === 'P0002' ? '코스를 찾지 못했어요. 이미 지워졌을 수 있어요.' : adminErrorMessage(error) };
  }
  return { ok: true };
}
