// 운영 설정(호출 한도) 읽기: DB app_settings(service_role만 읽기) → 짧은 메모리 캐시 → 코드 기본값.
// 테이블·관리자 RPC: supabase/migrations/20261202180000_admin_insights.sql, 키 추가 20261202185000_user_rate_limits.sql. 설계 근거: docs/product/admin.md 3절.
// 원칙: 설정을 못 읽으면(테이블 없음·DB 장애·이상한 값) 코드 기본값(또는 환경변수 값)으로 동작한다 (fail-safe).
import type { AnalyzeStore, RateLimits } from "./guard.ts";
import type { TasteLimits } from "./courseTaste.ts";
import { safeDetail } from "./types.ts";

/** 설정 키와 허용 범위. SQL public.app_setting_specs()와 앱 app/src/lib/adminSettings.ts 와 같아야 한다 (테스트가 셋을 비교) */
export const SETTING_SPECS = {
  "analyze.global_per_day": { defaultValue: 150, min: 1, max: 500 },
  "analyze.user_per_hour": { defaultValue: 20, min: 1, max: 200 },
  "analyze.user_per_day": { defaultValue: 50, min: 1, max: 500 },
  "analyze.anon_global_per_day": { defaultValue: 30, min: 1, max: 500 },
  "analyze.ip_per_hour": { defaultValue: 5, min: 1, max: 200 },
  "analyze.ip_per_day": { defaultValue: 10, min: 1, max: 1000 },
  "taste.global_per_day": { defaultValue: 100, min: 1, max: 2000 },
  "taste.user_per_day": { defaultValue: 10, min: 1, max: 100 },
  "places.search_per_hour": { defaultValue: 60, min: 1, max: 600 },
  "places.search_per_day": { defaultValue: 300, min: 1, max: 5000 },
  "places.course_per_hour": { defaultValue: 10, min: 1, max: 100 },
  "places.course_per_day": { defaultValue: 30, min: 1, max: 500 },
  /** 네이버 지도 리스트 가져오기 스위치 (1 켜짐, 0 꺼짐). 한도가 아니라 켜고 끄는 값이라 0을 받는다 */
  "naver_list.enabled": { defaultValue: 1, min: 0, max: 1 },
} as const;

export type SettingKey = keyof typeof SETTING_SPECS;
export const SETTING_KEYS = Object.keys(SETTING_SPECS) as SettingKey[];

/** DB에 값이 있는 키만 담는다 (없으면 코드 기본값·환경변수 값을 사용한다) */
export type SettingValues = Partial<Record<SettingKey, number>>;

export function isSettingKey(v: unknown): v is SettingKey {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(SETTING_SPECS, v);
}

/** 범위 안의 정수인지. DB check·관리자 RPC가 먼저 막고, 읽는 쪽에서도 한 번 더 검사한다 */
export function isValidSettingValue(key: SettingKey, value: unknown): value is number {
  const spec = SETTING_SPECS[key];
  return typeof value === "number" && Number.isInteger(value) && value >= spec.min && value <= spec.max;
}

/**
 * PostgREST 응답 행 [{key, value}] → 값. 배열이 아니면 던진다 (읽기 실패로 처리).
 * 모르는 키는 버리고, 값이 이상한 키는 직전 값(prev)을 유지한다. 행이 없는 키는 기본값으로 되돌린 것이므로 담지 않는다.
 */
export function parseSettingRows(rows: unknown, prev: SettingValues = {}): SettingValues {
  if (!Array.isArray(rows)) throw new Error("app_settings 응답이 배열이 아님");
  const out: SettingValues = {};
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const { key, value } = row as { key?: unknown; value?: unknown };
    if (!isSettingKey(key)) continue;
    const next = isValidSettingValue(key, value) ? value : prev[key];
    if (next !== undefined) out[key] = next;
  }
  return out;
}

// ---------------------------------------------------------------- 한도 합치기 (DB 값 > 기존 값)

/** analyze 한도: DB 값이 있으면 그 값, 없으면 base(환경변수 또는 DEFAULT_RATE_LIMITS) */
export function applyAnalyzeSettings(base: RateLimits, v: SettingValues): RateLimits {
  return {
    globalPerDay: v["analyze.global_per_day"] ?? base.globalPerDay,
    userPerHour: v["analyze.user_per_hour"] ?? base.userPerHour,
    userPerDay: v["analyze.user_per_day"] ?? base.userPerDay,
    anonGlobalPerDay: v["analyze.anon_global_per_day"] ?? base.anonGlobalPerDay,
    ipPerHour: v["analyze.ip_per_hour"] ?? base.ipPerHour,
    ipPerDay: v["analyze.ip_per_day"] ?? base.ipPerDay,
  };
}

export function applyTasteSettings(base: TasteLimits, v: SettingValues): TasteLimits {
  return {
    globalDay: v["taste.global_per_day"] ?? base.globalDay,
    perUserDay: v["taste.user_per_day"] ?? base.perUserDay,
  };
}

/** places 검색·nearby 한도와 course 전용 한도 (places/handler.ts SearchLimits 모양) */
export function applySearchSettings(base: { perHour: number; perDay: number }, v: SettingValues, scope: "search" | "course") {
  return scope === "search"
    ? { perHour: v["places.search_per_hour"] ?? base.perHour, perDay: v["places.search_per_day"] ?? base.perDay }
    : { perHour: v["places.course_per_hour"] ?? base.perHour, perDay: v["places.course_per_day"] ?? base.perDay };
}

/** 네이버 리스트 가져오기 스위치. 값이 없거나 못 읽으면 켜진 것으로 본다 (기본값 1) */
export function naverListEnabled(v: SettingValues): boolean {
  return (v["naver_list.enabled"] ?? SETTING_SPECS["naver_list.enabled"].defaultValue) === 1;
}

// ---------------------------------------------------------------- 캐시

/** 설정을 주는 쪽. 핸들러는 이것만 알고, 실패해도 예외를 던지지 않는다 (빈 값 = 기본값) */
export interface SettingsSource {
  get(): Promise<SettingValues>;
}

/** 성공한 값은 이 시간 동안 다시 읽지 않는다 → 관리자 변경은 최대 이만큼 늦게 반영된다 */
export const SETTINGS_TTL_MS = 60_000;
/** 읽기에 실패하면 이 시간 동안 다시 시도하지 않는다 (DB 장애 때 요청마다 1.5초씩 기다리지 않게) */
export const SETTINGS_ERROR_BACKOFF_MS = 15_000;

/**
 * Edge Function 인스턴스(isolate)마다 하나. 읽기에 실패하면 마지막으로 읽은 값을 계속 사용하고, 읽은 값이 없으면 빈 값(= 기본값)을 돌려준다.
 * 동시에 여러 요청이 와도 읽기는 한 번만 한다.
 */
export class CachedSettings implements SettingsSource {
  private values: SettingValues = {};
  private loadedAt = -Infinity;
  private retryAfter = -Infinity;
  private inflight: Promise<SettingValues> | null = null;

  private readonly read: () => Promise<unknown>;
  private readonly nowMs: () => number;
  private readonly log: (line: string) => void;
  private readonly ttlMs: number;
  private readonly backoffMs: number;

  constructor(
    read: () => Promise<unknown>,
    nowMs: () => number = () => Date.now(),
    log: (line: string) => void = () => {},
    ttlMs = SETTINGS_TTL_MS,
    backoffMs = SETTINGS_ERROR_BACKOFF_MS,
  ) {
    this.read = read;
    this.nowMs = nowMs;
    this.log = log;
    this.ttlMs = ttlMs;
    this.backoffMs = backoffMs;
  }

  get(): Promise<SettingValues> {
    const now = this.nowMs();
    if (now - this.loadedAt < this.ttlMs || now < this.retryAfter) return Promise.resolve(this.values);
    if (this.inflight) return this.inflight;
    this.inflight = this.read()
      .then((rows) => {
        this.values = parseSettingRows(rows, this.values);
        this.loadedAt = this.nowMs();
        return this.values;
      })
      .catch((e: unknown) => {
        this.retryAfter = this.nowMs() + this.backoffMs;
        this.log(`[settings] read=error keep=${this.loadedAt === -Infinity ? "default" : "last"} detail=${JSON.stringify(safeDetail(e))}`);
        return this.values;
      })
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }
}

/** 설정 소스가 없거나(로컬·테스트) 어떤 이유로든 실패하면 빈 값 */
export async function readSettings(source: SettingsSource | null | undefined): Promise<SettingValues> {
  if (!source) return {};
  try {
    return await source.get();
  } catch {
    return {};
  }
}

/** 저장소가 설정 읽기를 지원하면 캐시를 만든다 (index.ts가 인스턴스마다 한 번) */
export function settingsFromStore(store: AnalyzeStore | null | undefined, log: (line: string) => void): SettingsSource | null {
  if (!store?.readSettings) return null;
  const read = store.readSettings.bind(store);
  return new CachedSettings(read, () => Date.now(), log);
}
