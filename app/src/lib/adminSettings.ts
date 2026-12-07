/**
 * 관리자 한도 설정의 순수 함수 (Node 테스트용).
 * 서버: app_settings + admin_list_settings / admin_set_setting / admin_setting_history
 * (supabase/migrations/20261202180000_admin_insights.sql, 키 추가 20261202185000_user_rate_limits.sql). Edge Function 읽기는 supabase/functions/_shared/settings.ts.
 * SETTING_SPECS 는 SQL app_setting_specs()·서버 SETTING_SPECS 와 같아야 한다 (테스트가 셋을 비교).
 */

export const SETTING_SPECS = {
  'analyze.global_per_day': { defaultValue: 150, min: 1, max: 500 },
  'analyze.user_per_hour': { defaultValue: 20, min: 1, max: 200 },
  'analyze.user_per_day': { defaultValue: 50, min: 1, max: 500 },
  'analyze.anon_global_per_day': { defaultValue: 30, min: 1, max: 500 },
  'analyze.ip_per_hour': { defaultValue: 5, min: 1, max: 200 },
  'analyze.ip_per_day': { defaultValue: 10, min: 1, max: 1000 },
  'taste.global_per_day': { defaultValue: 100, min: 1, max: 2000 },
  'taste.user_per_day': { defaultValue: 10, min: 1, max: 100 },
  'places.search_per_hour': { defaultValue: 60, min: 1, max: 600 },
  'places.search_per_day': { defaultValue: 300, min: 1, max: 5000 },
  'places.course_per_hour': { defaultValue: 10, min: 1, max: 100 },
  'places.course_per_day': { defaultValue: 30, min: 1, max: 500 },
  'naver_list.enabled': { defaultValue: 1, min: 0, max: 1 },
} as const;

export type SettingKey = keyof typeof SETTING_SPECS;

/** 화면 표시 순서·문구. 전체 한도(global)는 비용 상한이라 맨 위 */
export const SETTING_META: Record<SettingKey, { label: string; group: string; unit: string }> = {
  'analyze.global_per_day': { label: '서비스 전체 하루 분석', group: '영상 분석', unit: '회/일' },
  'analyze.user_per_day': { label: '회원당 하루 분석', group: '영상 분석', unit: '회/일' },
  'analyze.user_per_hour': { label: '회원당 1시간 분석', group: '영상 분석', unit: '회/시간' },
  'analyze.anon_global_per_day': { label: '비로그인 전체 하루 분석', group: '영상 분석', unit: '회/일' },
  'analyze.ip_per_day': { label: '비로그인 IP당 하루 분석', group: '영상 분석', unit: '회/일' },
  'analyze.ip_per_hour': { label: '비로그인 IP당 1시간 분석', group: '영상 분석', unit: '회/시간' },
  'taste.global_per_day': { label: '서비스 전체 하루 취향 문장', group: '코스 취향 문장 (Claude)', unit: '회/일' },
  'taste.user_per_day': { label: '회원당 하루 취향 문장', group: '코스 취향 문장 (Claude)', unit: '회/일' },
  'places.search_per_day': { label: '회원당 하루 장소 검색·주변', group: '장소 검색 (카카오)', unit: '회/일' },
  'places.search_per_hour': { label: '회원당 1시간 장소 검색·주변', group: '장소 검색 (카카오)', unit: '회/시간' },
  'places.course_per_day': { label: '회원당 하루 코스 만들기', group: '장소 검색 (카카오)', unit: '회/일' },
  'places.course_per_hour': { label: '회원당 1시간 코스 만들기', group: '장소 검색 (카카오)', unit: '회/시간' },
  'naver_list.enabled': { label: '네이버 리스트 가져오기 (1 켜짐, 0 꺼짐)', group: '네이버 리스트', unit: '' },
};

export const SETTING_ORDER = Object.keys(SETTING_META) as SettingKey[];

export function isSettingKey(v: unknown): v is SettingKey {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(SETTING_SPECS, v);
}

export interface AdminSetting {
  key: SettingKey;
  /** 관리자가 바꾼 값 (null = 기본값 사용) */
  value: number | null;
  defaultValue: number;
  min: number;
  max: number;
  /** 지금 적용되는 값 (value ?? defaultValue). value가 null이고 함수 환경변수(ANALYZE_LIMIT_*)가 있으면 환경변수 값이 적용되며 앱은 그 값을 알 수 없다 */
  effective: number;
  updatedAt: string | null;
  /** 지금 창(오늘·이번 시간)의 사용량. global = 서비스 전체, max_subject = 가장 많이 쓴 IP·회원 한 명 */
  usedNow: number;
  usedScope: 'global' | 'max_subject';
}

const intOrNull = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isInteger(n) ? n : null;
};

/** admin_list_settings() 행 → 화면 순서대로. 모르는 키는 버린다 */
export function toAdminSettings(data: unknown): AdminSetting[] {
  if (!Array.isArray(data)) return [];
  const byKey = new Map<SettingKey, AdminSetting>();
  for (const raw of data) {
    if (typeof raw !== 'object' || raw === null) continue;
    const r = raw as Record<string, unknown>;
    if (!isSettingKey(r.key)) continue;
    const spec = SETTING_SPECS[r.key];
    const value = intOrNull(r.value);
    byKey.set(r.key, {
      key: r.key,
      value,
      defaultValue: intOrNull(r.default_value) ?? spec.defaultValue,
      min: intOrNull(r.min_value) ?? spec.min,
      max: intOrNull(r.max_value) ?? spec.max,
      effective: value ?? intOrNull(r.default_value) ?? spec.defaultValue,
      updatedAt: typeof r.updated_at === 'string' ? r.updated_at : null,
      usedNow: Math.max(0, intOrNull(r.used_now) ?? 0),
      usedScope: r.used_scope === 'global' ? 'global' : 'max_subject',
    });
  }
  return SETTING_ORDER.flatMap((k) => {
    const s = byKey.get(k);
    return s ? [s] : [];
  });
}

export type SettingInput = { ok: true; value: number } | { ok: false; message: string };

/** 입력 칸 문자열 검증. 정수·범위만 받는다 (서버도 같은 범위로 다시 검사) */
export function parseSettingInput(key: SettingKey, text: string): SettingInput {
  const spec = SETTING_SPECS[key];
  const t = text.trim().replace(/,/g, '');
  if (!/^\d+$/.test(t)) return { ok: false, message: '숫자만 입력해 주세요.' };
  const n = Number(t);
  if (n < spec.min || n > spec.max) return { ok: false, message: `${spec.min}~${spec.max} 사이로 입력해 주세요.` };
  return { ok: true, value: n };
}

/** 경고 기준: 오늘 사용량이 한도의 80% 이상 */
export const WARN_RATIO = 0.8;

export interface LimitWarning {
  key: SettingKey;
  label: string;
  used: number;
  limit: number;
  ratio: number;
}

/**
 * 상단 경고 목록. 전체 한도(global)만 검사한다: 서비스 전체·취향 문장은 다 쓰면 모든 회원이, 비로그인 전체는 비로그인 호출이 모두 막힌다.
 * IP·회원 한 명의 한도는 그 사람만 막으므로 경고하지 않고 한도 탭에 사용량만 보여 준다.
 */
export function limitWarnings(settings: readonly AdminSetting[], ratio = WARN_RATIO): LimitWarning[] {
  return settings
    .filter((s) => s.usedScope === 'global' && s.effective > 0 && s.usedNow / s.effective >= ratio)
    .map((s) => ({ key: s.key, label: SETTING_META[s.key].label, used: s.usedNow, limit: s.effective, ratio: s.usedNow / s.effective }));
}

export function warningText(w: LimitWarning): string {
  const pct = Math.min(999, Math.floor(w.ratio * 100));
  return `${w.label} ${w.used}/${w.limit}회 (${pct}%)`;
}

export interface SettingHistoryItem {
  key: SettingKey;
  oldValue: number | null;
  newValue: number | null;
  changedAt: string | null;
  changedBy: string | null;
}

export function toSettingHistory(data: unknown): SettingHistoryItem[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((raw): SettingHistoryItem[] => {
    if (typeof raw !== 'object' || raw === null) return [];
    const r = raw as Record<string, unknown>;
    if (!isSettingKey(r.key)) return [];
    return [{
      key: r.key,
      oldValue: intOrNull(r.old_value),
      newValue: intOrNull(r.new_value),
      changedAt: typeof r.changed_at === 'string' ? r.changed_at : null,
      changedBy: typeof r.changed_by_name === 'string' ? r.changed_by_name : null,
    }];
  });
}

/** "150 → 300", "기본값 → 20", "20 → 기본값" */
export function historyChangeText(h: SettingHistoryItem): string {
  const v = (n: number | null) => (n === null ? '기본값' : String(n));
  return `${v(h.oldValue)} → ${v(h.newValue)}`;
}

/** admin_set_setting 오류 문구 */
export function settingErrorMessage(e: { code?: string; message?: string } | null | undefined): string {
  if (e?.code === '42501') return '최고 관리자만 바꿀 수 있어요.';
  if (e?.message === 'OUT_OF_RANGE') return '허용 범위를 벗어났어요.';
  if (e?.message === 'UNKNOWN_KEY') return '알 수 없는 설정이에요. 앱을 업데이트해 주세요.';
  if (e?.code === 'PGRST202' || e?.code === '42883') return '서버에 한도 설정 기능이 아직 없어요 (마이그레이션 전).';
  return '네트워크나 서버 문제로 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.';
}

// ---------------------------------------------------------------- HikerAPI 남은 호출

export interface HikerBalance {
  requests: number;
  amount: number | null;
  currency: string | null;
}

/** admin 함수 hikerapi_balance 응답 → 잔액. 모양이 다르면 null */
export function toHikerBalance(data: unknown): HikerBalance | null {
  if (typeof data !== 'object' || data === null) return null;
  const h = (data as { ok?: unknown; hikerapi?: unknown }).hikerapi;
  if ((data as { ok?: unknown }).ok !== true || typeof h !== 'object' || h === null) return null;
  const r = h as Record<string, unknown>;
  if (typeof r.requests !== 'number' || !Number.isInteger(r.requests) || r.requests < 0) return null;
  return {
    requests: r.requests,
    amount: typeof r.amount === 'number' && Number.isFinite(r.amount) ? r.amount : null,
    currency: typeof r.currency === 'string' ? r.currency : null,
  };
}

/** 잔액 조회가 안 될 때의 추정: 무료 호출 수 - 요청 기록의 HikerAPI 호출 누계 (180일 넘은 기록은 정리돼 덜 셀 수 있다) */
export function estimateHikerFreeLeft(allTimeCalls: number, freeCalls: number): { used: number; left: number } {
  const used = Math.max(0, Math.floor(allTimeCalls));
  return { used, left: Math.max(0, freeCalls - used) };
}
