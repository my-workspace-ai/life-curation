// Supabase REST(Auth·PostgREST·Storage) 호출 공통. supabase-js 없이 주입된 fetch로 직접 호출한다 (Node 테스트에서 가짜 fetch로 검증).
// 모든 호출은 사용자 토큰으로 한다 → RLS가 그대로 적용된다 (service_role 키 미사용).
import { errorName, redact, safeDetail } from "./types.ts";
import type { FetchLike } from "./types.ts";

/** 사용자 토큰으로 Supabase를 부르는 데 필요한 값 */
export interface SupabaseCtx {
  /** 끝 슬래시 없는 프로젝트 URL (normalizeSupabaseUrl) */
  url: string;
  anonKey: string;
  /** 검증된 사용자 access token */
  token: string;
  fetch: FetchLike;
}

/** 저장 흐름 단계 (로그 save_error=<stage>) */
export type SaveStage = "config" | "auth" | "lookup" | "thumbnail" | "upload" | "rpc" | "cleanup";

/**
 * 저장 흐름의 한 단계 실패. 응답은 ok:true 그대로 두고 로그에만 남긴다.
 * message: 짧은 설명 (URL·키·토큰 없음) / detail: 외부 응답 본문·예외 (redact 후, 300자)
 */
export class SaveStepError extends Error {
  stage: SaveStage;
  detail: string | undefined;
  constructor(stage: SaveStage, message: string, detail?: string) {
    super(message);
    this.name = "SaveStepError";
    this.stage = stage;
    this.detail = detail;
  }
}

/** SUPABASE_URL → 끝 슬래시 제거한 http(s) 주소. 해석할 수 없으면 null (저장 기능 끔) */
export function normalizeSupabaseUrl(raw: string | undefined): string | null {
  if (!raw || raw.trim() === "") return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return null; // 로컬 스택은 http
    if (u.username || u.password || u.search || u.hash) return null;
    return `${u.origin}${u.pathname}`.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/** 사용자 토큰 + anon 키 헤더 */
export function authHeaders(ctx: Pick<SupabaseCtx, "anonKey" | "token">, extra: Record<string, string> = {}): Record<string, string> {
  return { apikey: ctx.anonKey, Authorization: `Bearer ${ctx.token}`, ...extra };
}

/** 로그 마스킹 대상 (anon 키, 사용자 토큰) */
export function ctxSecrets(ctx: Pick<SupabaseCtx, "anonKey" | "token">): string[] {
  return [ctx.token, ctx.anonKey];
}

/**
 * fetch + 공통 실패 처리. 네트워크 오류·타임아웃·비 2xx 는 SaveStepError.
 * 성공 응답을 그대로 돌려준다 (본문은 호출한 쪽이 읽는다).
 */
export async function supabaseFetch(
  stage: SaveStage,
  what: string,
  ctx: SupabaseCtx,
  url: string,
  init: RequestInit,
  secrets: Array<string | undefined> = [],
): Promise<Response> {
  const masks = [...ctxSecrets(ctx), ...secrets];
  let res: Response;
  try {
    res = await ctx.fetch(url, init);
  } catch (e) {
    throw new SaveStepError(stage, `${what} 호출 실패 (${errorName(e)})`, safeDetail(e, masks));
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new SaveStepError(stage, `${what} HTTP ${res.status}`, redact(text, masks));
  }
  return res;
}
