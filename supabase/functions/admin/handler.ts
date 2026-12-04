// admin Edge Function: 서버 키가 필요한 관리자 조회만 처리한다 (DB만 조회하면 되는 것은 앱이 admin_* RPC를 직접 부른다).
// 지금은 HikerAPI 잔액(GET /sys/balance, 무료·과금 없음) 하나. 계약: docs/api-contract.md "관리자 함수 admin".
// 권한: 사용자 토큰으로 PostgREST rpc/is_super_admin 을 불러 true일 때만 진행한다 (토큰 검증도 PostgREST가 한다).
// HikerAPI 키는 x-access-key 헤더로만 보내고 응답·로그에는 남기지 않는다.
import { bearerToken } from "../_shared/auth.ts";
import { readBodyText } from "../_shared/body.ts";
import type { FetchLike } from "../_shared/types.ts";
import { safeDetail } from "../_shared/types.ts";

export const HIKERAPI_BALANCE_ENDPOINT = "https://api.hikerapi.com/sys/balance";
/** 요청 본문 상한. 정상 본문은 action 하나다 */
export const ADMIN_BODY_MAX_BYTES = 1024;
export const ADMIN_TIMEOUT_MS = 5_000;

export type AdminErrorCode = "BAD_REQUEST" | "AUTH_REQUIRED" | "FORBIDDEN" | "CONFIG_MISSING" | "UPSTREAM_FAILED";

const STATUS: Record<AdminErrorCode, number> = {
  BAD_REQUEST: 400,
  AUTH_REQUIRED: 401,
  FORBIDDEN: 403,
  CONFIG_MISSING: 500,
  UPSTREAM_FAILED: 502,
};

const MESSAGES: Record<AdminErrorCode, string> = {
  BAD_REQUEST: "요청 형식이 올바르지 않아요",
  AUTH_REQUIRED: "로그인이 필요해요",
  FORBIDDEN: "최고 관리자만 볼 수 있어요",
  CONFIG_MISSING: "서버에 HikerAPI 키가 없어요",
  UPSTREAM_FAILED: "HikerAPI 잔액을 가져오지 못했어요",
};

export interface AdminDeps {
  fetch: FetchLike;
  supabaseUrl?: string | undefined;
  supabaseAnonKey?: string | undefined;
  hikerapiKey?: string | undefined;
  log?: (line: string) => void;
  timeoutMs?: number;
}

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

/** HikerAPI /sys/balance 응답 중 화면에 표시하는 값. requests = 남은 호출 수(실시간), amount = 남은 금액(한 시간마다 정산) */
export interface HikerBalance {
  requests: number;
  amount: number | null;
  currency: string | null;
}

/** 응답 모양 검증. requests가 0 이상 정수가 아니면 null */
export function parseHikerBalance(raw: unknown): HikerBalance | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.requests !== "number" || !Number.isInteger(r.requests) || r.requests < 0) return null;
  const amount = typeof r.amount === "number" && Number.isFinite(r.amount) ? r.amount : null;
  const currency = typeof r.currency === "string" && /^[A-Z]{3}$/.test(r.currency) ? r.currency : null;
  return { requests: r.requests, amount, currency };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
}

function fail(code: AdminErrorCode): Response {
  return json({ ok: false, error: { code, message: MESSAGES[code] } }, STATUS[code]);
}

/** 사용자 토큰으로 is_super_admin() 호출. true = 관리자, false = 아님, null = 토큰 문제(401) */
async function checkSuperAdmin(token: string, deps: AdminDeps, timeoutMs: number): Promise<boolean | null> {
  const base = deps.supabaseUrl!.replace(/\/+$/, "");
  const res = await deps.fetch(`${base}/rest/v1/rpc/is_super_admin`, {
    method: "POST",
    headers: { apikey: deps.supabaseAnonKey!, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`is_super_admin HTTP ${res.status}`);
  return (await res.json()) === true;
}

export async function handleAdmin(req: Request, deps: AdminDeps): Promise<Response> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const timeoutMs = deps.timeoutMs ?? ADMIN_TIMEOUT_MS;
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return fail("BAD_REQUEST");

  let body: unknown;
  try {
    body = JSON.parse((await readBodyText(req, ADMIN_BODY_MAX_BYTES)) ?? "");
  } catch {
    return fail("BAD_REQUEST");
  }
  const action = typeof body === "object" && body !== null ? (body as { action?: unknown }).action : undefined;
  if (action !== "hikerapi_balance") return fail("BAD_REQUEST");

  const token = bearerToken(req.headers.get("authorization"));
  if (!token) return fail("AUTH_REQUIRED");
  if (!deps.supabaseUrl || !deps.supabaseAnonKey) {
    log("[admin] config=missing supabase");
    return fail("UPSTREAM_FAILED");
  }
  const secrets = [deps.hikerapiKey, token];
  try {
    const admin = await checkSuperAdmin(token, deps, timeoutMs);
    if (admin === null) return fail("AUTH_REQUIRED");
    if (!admin) return fail("FORBIDDEN");
  } catch (e) {
    log(`[admin] role_check=error detail=${JSON.stringify(safeDetail(e, secrets))}`);
    return fail("UPSTREAM_FAILED");
  }

  if (!deps.hikerapiKey) return fail("CONFIG_MISSING");
  try {
    const res = await deps.fetch(HIKERAPI_BALANCE_ENDPOINT, {
      method: "GET",
      headers: { Accept: "application/json", "x-access-key": deps.hikerapiKey },
      // 다른 호스트로 리다이렉트될 때 키 헤더가 함께 전달되지 않게 따라가지 않는다 (3xx는 실패)
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      log(`[admin] hikerapi_balance=error status=${res.status}`);
      return fail("UPSTREAM_FAILED");
    }
    const balance = parseHikerBalance(await res.json());
    if (!balance) {
      log("[admin] hikerapi_balance=error detail=shape");
      return fail("UPSTREAM_FAILED");
    }
    log(`[admin] hikerapi_balance=ok requests=${balance.requests}`);
    return json({ ok: true, hikerapi: balance });
  } catch (e) {
    log(`[admin] hikerapi_balance=error detail=${JSON.stringify(safeDetail(e, secrets))}`);
    return fail("UPSTREAM_FAILED");
  }
}
