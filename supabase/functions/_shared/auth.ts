// 요청 토큰 판별 (계약 "저장 > 토큰 판별").
// JWT payload를 서명 검증 없이 읽어 사용자 토큰 "후보"만 고르고, 검증은 JWKS 서명(jwt.ts)으로 한다.
// 서명 키로 판단할 수 없는 토큰만 GET /auth/v1/user 로 확인한다.
// Supabase 문서 표에는 /auth/v1/user 에 IP당 5분 30회 한도가 있으나, 공개 소스(supabase/auth internal/api/api.go)에서는 PUT에만 제한을 건다.
// GET과 운영 게이트웨이에 적용되는지는 확인하지 못했다 → 429가 올 수 있다고 보고 unavailable로 처리한다.
import { decodeJwtSegment, verifyJwt } from "./jwt.ts";
import type { JwksSource } from "./jwt.ts";
import { errorName, redact, safeDetail } from "./types.ts";
import type { FetchLike } from "./types.ts";

export const AUTH_TIMEOUT_MS = 5_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

/** "Bearer <token>" → token (형식이 다르면 null) */
export function bearerToken(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return m ? m[1] : null;
}

/** JWT payload(두 번째 조각)를 base64url 디코드. 서명은 보지 않는다. JWT 모양이 아니면 null */
export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  return decodeJwtSegment(parts[1]);
}

export interface UserTokenCandidate {
  token: string;
  sub: string;
}

/**
 * Authorization 헤더 → 사용자 토큰 후보. payload가 role "authenticated" + sub 문자열일 때만.
 * anon 키(role "anon"), sb_publishable_... (JWT 아님), 헤더 없음 → null (비로그인)
 */
export function userTokenCandidate(authorization: string | null | undefined): UserTokenCandidate | null {
  const token = bearerToken(authorization);
  if (!token) return null;
  const p = decodeJwtPayload(token);
  if (!p || p.role !== "authenticated" || typeof p.sub !== "string" || p.sub === "") return null;
  return { token, sub: p.sub };
}

/**
 * GoTrue가 "이 토큰이 잘못됐다"고 말하는 오류 코드. 401·403 중 이 코드일 때만 AUTH_INVALID.
 * 그 밖의 401·403(예: 게이트웨이 {"message":"Invalid API key"} = 서버 SUPABASE_ANON_KEY 문제)은 사용자 탓이 아니므로
 * unavailable(503 SERVICE_UNAVAILABLE + 로그)로 본다. 그래야 서버 설정 실수로 모든 사용자가 로그아웃되지 않는다.
 */
export const INVALID_TOKEN_CODES: ReadonlySet<string> = new Set([
  "bad_jwt",
  "session_not_found",
  "session_expired",
  "user_not_found",
  // 정지 회원: 다시 시도해도 풀리지 않으므로 503 반복 대신 무효로 본다 (앱은 세션 갱신이 실패하면 로그아웃한다)
  "user_banned",
]);

/** GoTrue 오류 본문 → error_code. 형식: {"code":401,"error_code":"bad_jwt","msg":...} 또는 {"code":"bad_jwt","message":...} */
export function gotrueErrorCode(text: string): string | null {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!body || typeof body !== "object") return null;
  const b = body as { error_code?: unknown; code?: unknown };
  if (typeof b.error_code === "string") return b.error_code;
  if (typeof b.code === "string") return b.code;
  return null;
}

export type VerifyResult =
  | { status: "ok"; userId: string; isAnonymous: boolean }
  /** 서명 불일치·만료 등(jwt.ts), 401·403 + 토큰 오류 코드(INVALID_TOKEN_CODES), 또는 id 불일치 → AUTH_INVALID */
  | { status: "invalid"; message: string; detail?: string }
  /** auth 서버 네트워크 오류·5xx·429 등 확인할 수 없음 → 재시도 가능한 오류 */
  | { status: "unavailable"; message: string; detail?: string };

export interface VerifyDeps {
  supabaseUrl: string;
  anonKey: string;
  fetch: FetchLike;
  /** 전체 시간 상한. JWKS를 받느라 쓴 시간을 빼고 /auth/v1/user 에 준다 */
  timeoutMs?: number;
  /** 서명 키 (index.ts가 인스턴스마다 하나). 없으면 항상 /auth/v1/user 로 확인한다 */
  jwks?: JwksSource | null;
  nowMs?: () => number;
}

/** 사용자 토큰 검증: 서명 키로 판단하고, 판단할 수 없을 때만 auth 서버에 묻는다 */
export async function verifyUser(c: UserTokenCandidate, deps: VerifyDeps): Promise<VerifyResult> {
  if (!deps.jwks) return await verifyWithAuthServer(c, deps);
  const started = performance.now();
  const v = await verifyJwt(c.token, {
    jwks: deps.jwks,
    issuer: `${deps.supabaseUrl}/auth/v1`,
    nowMs: deps.nowMs?.() ?? Date.now(),
  });
  if (v.status !== "unknown") return v;
  const timeoutMs = Math.max(500, (deps.timeoutMs ?? AUTH_TIMEOUT_MS) - Math.round(performance.now() - started));
  const r = await verifyWithAuthServer(c, { ...deps, timeoutMs });
  return r.status === "ok" ? r : { ...r, message: `${r.message} (서명 확인 못 함: ${redact(v.message, [c.token, deps.anonKey])})` };
}

/** GET /auth/v1/user 로 토큰 검증. 200이고 id === sub 여야 ok */
async function verifyWithAuthServer(c: UserTokenCandidate, deps: VerifyDeps): Promise<VerifyResult> {
  const secrets = [c.token, deps.anonKey];
  let res: Response;
  try {
    res = await deps.fetch(`${deps.supabaseUrl}/auth/v1/user`, {
      method: "GET",
      headers: { apikey: deps.anonKey, Authorization: `Bearer ${c.token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(deps.timeoutMs ?? AUTH_TIMEOUT_MS),
    });
  } catch (e) {
    return { status: "unavailable", message: `auth 호출 실패 (${errorName(e)})`, detail: safeDetail(e, secrets) };
  }
  if (res.status === 401 || res.status === 403) {
    const text = await res.text().catch(() => "");
    const code = gotrueErrorCode(text);
    const message = `auth HTTP ${res.status}${code ? ` ${code}` : ""}`;
    if (code !== null && INVALID_TOKEN_CODES.has(code)) return { status: "invalid", message, detail: redact(text, secrets) };
    return { status: "unavailable", message: `${message} (토큰 오류 코드 아님 → 서버 설정 문제로 봄)`, detail: redact(text, secrets) };
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    return { status: "unavailable", message: `auth HTTP ${res.status}`, detail: redact(text, secrets) };
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch (e) {
    return { status: "unavailable", message: "auth 응답 JSON 파싱 실패", detail: safeDetail(e, secrets) };
  }
  const { id, is_anonymous } = (body ?? {}) as { id?: unknown; is_anonymous?: unknown };
  if (id !== c.sub) return { status: "invalid", message: "auth 사용자 id가 토큰 sub와 다름" };
  // Storage 경로({user_id}/...)에 쓰므로 uuid 모양만 받는다 (Supabase Auth id는 항상 uuid)
  if (!isUuid(id)) return { status: "unavailable", message: "auth 사용자 id가 uuid가 아님" };
  return { status: "ok", userId: id, isAnonymous: is_anonymous === true };
}
