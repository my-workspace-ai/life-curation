/**
 * 관리자 지표·한도·실패 탭의 서버 호출. 해석은 순수 함수(adminInsights.ts, adminSettings.ts)가 한다.
 * RPC는 DB가 매번 is_super_admin()을 검사한다 (일반 회원 42501). HikerAPI 잔액만 admin Edge Function을 거친다(서버 키 필요).
 */
import { adminErrorMessage } from './adminData';
import { toCoreMetrics, toFailureInsights, type CoreMetrics, type FailureInsights } from './adminInsights';
import {
  settingErrorMessage,
  toAdminSettings,
  toHikerBalance,
  toSettingHistory,
  type AdminSetting,
  type HikerBalance,
  type SettingHistoryItem,
  type SettingKey,
} from './adminSettings';
import { supabase } from './supabase';

type Result<T> = { ok: true; data: T } | { ok: false; message: string };

const NO_CONFIG = '앱 설정(Supabase 주소·키)이 비어 있어요.';

async function rpc<T>(name: string, args: Record<string, unknown> | undefined, parse: (d: unknown) => T): Promise<Result<T>> {
  if (!supabase) return { ok: false, message: NO_CONFIG };
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    console.log(`[admin] ${name} error code=${error.code} message=${error.message}`);
    return { ok: false, message: adminErrorMessage(error) };
  }
  return { ok: true, data: parse(data) };
}

export function loadCoreMetrics(): Promise<Result<CoreMetrics | null>> {
  return rpc('admin_core_metrics', undefined, toCoreMetrics);
}

/** 분석 실패 탭 기간(일)·목록 개수 */
export const FAILURE_DAYS = 30;
export const FAILURE_LIST_LIMIT = 30;

export function loadFailureInsights(): Promise<Result<FailureInsights | null>> {
  return rpc('admin_failure_insights', { p_days: FAILURE_DAYS, p_limit: FAILURE_LIST_LIMIT }, toFailureInsights);
}

export function loadSettings(): Promise<Result<AdminSetting[]>> {
  return rpc('admin_list_settings', undefined, toAdminSettings);
}

export function loadSettingHistory(): Promise<Result<SettingHistoryItem[]>> {
  return rpc('admin_setting_history', { p_limit: 20 }, toSettingHistory);
}

/** 한도 값 바꾸기. value null = 기본값으로 되돌리기 */
export async function saveSetting(key: SettingKey, value: number | null): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!supabase) return { ok: false, message: NO_CONFIG };
  const { error } = await supabase.rpc('admin_set_setting', { p_key: key, p_value: value });
  if (error) {
    console.log(`[admin] set setting error code=${error.code} message=${error.message}`);
    return { ok: false, message: settingErrorMessage(error) };
  }
  return { ok: true };
}

/** HikerAPI 남은 호출 수 (admin 함수 → GET /sys/balance). 실패하면 화면이 요청 기록 추정치로 대신한다 */
export async function loadHikerBalance(): Promise<Result<HikerBalance>> {
  if (!supabase) return { ok: false, message: NO_CONFIG };
  const { data, error } = await supabase.functions.invoke('admin', { body: { action: 'hikerapi_balance' } });
  if (error) {
    console.log(`[admin] hikerapi balance error=${error.message}`);
    return { ok: false, message: '잔액 조회에 실패했어요.' };
  }
  const balance = toHikerBalance(data);
  return balance ? { ok: true, data: balance } : { ok: false, message: '잔액 응답 형식이 달라요.' };
}
