// AnalyzeStore 실제 구현: Supabase PostgREST(/rest/v1)를 fetch로 직접 호출한다 (라이브러리 의존 없음 → 가짜 fetch로 테스트).
// service_role 키는 Edge Function 안에서만 쓴다 (Supabase가 자동으로 넣어 주는 SUPABASE_SERVICE_ROLE_KEY). 앱에는 넣지 않는다.
// 테이블·함수: supabase/migrations/20261201090000_analyze_cache_rate_limit.sql, 20261202090000_admin.sql(analyze_events),
// 20261202180000_admin_insights.sql(app_settings)
import type { AnalyzeStore, CacheEntry, QuotaRequest } from "./guard.ts";
import type { AnalyzeEventRow } from "./events.ts";
import type { FetchLike } from "./types.ts";
import { redact } from "./types.ts";

/** DB 호출 타임아웃. 캐시 읽기·한도가 응답 경로에 직렬로 있으므로 짧게 (Instagram 최악 40초 + 3초 < 앱 45초). 넘으면 guard.ts가 미스/허용으로 처리 */
export const STORE_TIMEOUT_MS = 1_500;

export interface PostgrestStoreConfig {
  supabaseUrl: string;
  serviceRoleKey: string;
  fetch: FetchLike;
  timeoutMs?: number;
}

export class StoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StoreError";
  }
}

/** URL·키가 없으면 null → 핸들러는 캐시·한도 없이 동작 (로컬 테스트·마이그레이션 전) */
export function createPostgrestStore(cfg: Partial<PostgrestStoreConfig> & { fetch: FetchLike }): AnalyzeStore | null {
  if (!cfg.supabaseUrl || !cfg.serviceRoleKey) return null;
  return new PostgrestStore(cfg as PostgrestStoreConfig);
}

export class PostgrestStore implements AnalyzeStore {
  private base: string;
  private headers: Record<string, string>;
  private fetch: FetchLike;
  private timeoutMs: number;
  private key: string;

  constructor(cfg: PostgrestStoreConfig) {
    this.base = `${cfg.supabaseUrl.replace(/\/+$/, "")}/rest/v1`;
    this.key = cfg.serviceRoleKey;
    this.fetch = cfg.fetch;
    this.timeoutMs = cfg.timeoutMs ?? STORE_TIMEOUT_MS;
    this.headers = { apikey: cfg.serviceRoleKey, "Content-Type": "application/json" };
    // 레거시 service_role 키는 JWT라 Authorization에도 싣는다. 새 sb_secret_ 키는 JWT가 아니라 apikey만.
    if (!cfg.serviceRoleKey.startsWith("sb_")) this.headers.Authorization = `Bearer ${cfg.serviceRoleKey}`;
  }

  private async call(path: string, init: RequestInit): Promise<Response> {
    const res = await this.fetch(`${this.base}${path}`, {
      ...init,
      headers: { ...this.headers, ...(init.headers as Record<string, string> | undefined) },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new StoreError(`PostgREST HTTP ${res.status} ${redact(body, [this.key])}`);
    }
    return res;
  }

  async getCachedAnalysis(key: string, version: string, now: Date): Promise<unknown | null> {
    const q = new URLSearchParams({
      select: "payload",
      key: `eq.${key}`,
      version: `eq.${version}`,
      expires_at: `gt.${now.toISOString()}`,
      limit: "1",
    });
    const res = await this.call(`/analyze_cache?${q}`, { method: "GET" });
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) return null;
    return (rows[0] as { payload?: unknown }).payload ?? null;
  }

  async putCachedAnalysis(key: string, entry: CacheEntry): Promise<void> {
    await this.call(`/analyze_cache?on_conflict=key`, {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({
        key,
        platform: entry.platform,
        version: entry.version,
        payload: entry.payload,
        expires_at: entry.expiresAt.toISOString(),
      }),
    });
  }

  async consumeQuota(requests: QuotaRequest[]): Promise<number> {
    const res = await this.call(`/rpc/analyze_consume_quota`, {
      method: "POST",
      body: JSON.stringify({
        p_keys: requests.map((r) => r.key),
        p_limits: requests.map((r) => r.limit),
        p_ttl_seconds: requests.map((r) => r.ttlSeconds),
      }),
    });
    const n = await res.json();
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > requests.length) {
      throw new StoreError(`analyze_consume_quota 응답 형식 오류: ${redact(JSON.stringify(n))}`);
    }
    return n;
  }

  /** 운영 설정 행 [{key, value}] (app_settings, 20261202180000_admin_insights.sql). 해석은 settings.ts */
  async readSettings(): Promise<unknown> {
    const res = await this.call(`/app_settings?select=key,value`, { method: "GET" });
    return await res.json();
  }

  async insertEvent(row: AnalyzeEventRow): Promise<void> {
    await this.call(`/analyze_events`, {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify(row),
    });
  }
}
