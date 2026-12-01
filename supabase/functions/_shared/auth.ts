// 요청 토큰 판별 (계약 "저장 > 토큰 판별").
// JWT payload를 서명 검증 없이 읽어 사용자 토큰 "후보"만 고르고, 진짜 검증은 GET /auth/v1/user 가 한다.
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
  const seg = parts[1];
  if (!/^[A-Za-z0-9_-]+$/.test(seg)) return null;
  try {
    const b64 = seg.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (seg.length % 4)) % 4);
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const obj: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return obj && typeof obj === "object" && !Array.isArray(obj) ? (obj as Record<string, unknown>) : null;
  } catch {
    return null;
  }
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
 * unavailable(비로그인 진행 + 로그)로 본다. 그래야 서버 설정 실수로 모든 사용자가 로그아웃되지 않는다.
 */
export const INVALID_TOKEN_CODES: ReadonlySet<string> = new Set([
  "bad_jwt",
  "session_not_found",
  "session_expired",
  "user_not_found",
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
  | { status: "ok"; userId: string }
  /** 401·403 + 토큰 오류 코드(INVALID_TOKEN_CODES), 또는 id 불일치 → AUTH_INVALID */
  | { status: "invalid"; message: string; detail?: string }
  /** auth 서버 네트워크 오류·5xx 등 → 비로그인으로 진행 */
  | { status: "unavailable"; message: string; detail?: string };

export interface VerifyDeps {
  supabaseUrl: string;
  anonKey: string;
  fetch: FetchLike;
  timeoutMs?: number;
}

/** GET /auth/v1/user 로 토큰 검증. 200이고 id === sub 여야 ok */
export async function verifyUser(c: UserTokenCandidate, deps: VerifyDeps): Promise<VerifyResult> {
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
    return { status: "unavailable", message: `${message} (토큰 오류 코드 아님 → 서버 설정 문제로 보고 비로그인 처리)`, detail: redact(text, secrets) };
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
  const id = (body as { id?: unknown } | null)?.id;
  if (id !== c.sub) return { status: "invalid", message: "auth 사용자 id가 토큰 sub와 다름" };
  // Storage 경로({user_id}/...)에 쓰므로 uuid 모양만 받는다 (Supabase Auth id는 항상 uuid)
  if (!isUuid(id)) return { status: "unavailable", message: "auth 사용자 id가 uuid가 아님" };
  return { status: "ok", userId: id };
}
