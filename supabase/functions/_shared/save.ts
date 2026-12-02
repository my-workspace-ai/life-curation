// 저장 흐름 (계약 "저장"): 토큰 판별 → 저장분 조회 → (분석) → 썸네일 복사 → rpc/save_analysis.
// handler.ts는 여기 함수 몇 개만 부른다. 저장 단계 실패는 응답을 막지 않고 로그(save_error=<단계>)에만 남긴다.
import { AUTH_TIMEOUT_MS, userTokenCandidate, verifyUser } from "./auth.ts";
import { MIN_THUMBNAIL_STEP_MS, NO_DEADLINE, RPC_RESERVE_MS } from "./deadline.ts";
import type { Deadline } from "./deadline.ts";
import type { JwksSource } from "./jwt.ts";
import { LOOKUP_TIMEOUT_MS, RPC_TIMEOUT_MS, findSavedPost, publicThumbnailUrl, saveAnalysis } from "./posts.ts";
import type { SaveResult, SavedPost } from "./posts.ts";
import { SaveStepError, normalizeSupabaseUrl } from "./supabase.ts";
import type { SupabaseCtx } from "./supabase.ts";
import { UPLOAD_TIMEOUT_MS, copyThumbnail, deleteThumbnail } from "./thumbnail.ts";
import { redact, safeDetail } from "./types.ts";
import type { FetchLike, Place, Platform } from "./types.ts";

export interface SaveDeps {
  fetch: FetchLike;
  supabaseUrl?: string | undefined;
  supabaseAnonKey?: string | undefined;
  /** 로그에서 지울 비밀값 (API 키 등). anon 키·사용자 토큰은 여기서 추가한다 */
  secrets: Array<string | undefined>;
  log: (line: string) => void;
  /** 요청 전체 마감 (deadline.ts). 없으면 단계별 기본 타임아웃 */
  deadline?: Deadline;
  /** 토큰 서명 키 (jwt.ts). 없으면 /auth/v1/user 로만 확인 */
  jwks?: JwksSource | null;
  nowMs?: () => number;
}

/** 검증된 로그인 사용자 세션 */
export interface SaveSession {
  userId: string;
  /** Supabase 익명 로그인 (가입 없이 계정을 무한히 만들 수 있어 호출 한도에서는 비로그인으로 센다) */
  isAnonymous: boolean;
  ctx: SupabaseCtx;
  secrets: Array<string | undefined>;
  log: (line: string) => void;
  deadline: Deadline;
}

export type ResolveUserResult =
  | { status: "anon" }
  | { status: "user"; session: SaveSession }
  /** 사용자 토큰으로 보이지만 검증 실패 → AUTH_INVALID 401 */
  | { status: "invalid"; detail: string | undefined }
  /** 사용자 토큰인데 지금은 확인할 수 없음 → SERVICE_UNAVAILABLE 503 (비로그인으로 바꾸면 저장이 조용히 빠진다) */
  | { status: "unavailable" };

function oneLine(s: string): string {
  return s.replace(/[\r\n]+/g, " ");
}

/** [analyze] save_error=<단계> message=... detail="..." (비밀값·URL 제거) */
export function logSaveError(
  log: (line: string) => void,
  secrets: Array<string | undefined>,
  e: unknown,
  fallbackStage: string,
): void {
  const stage = e instanceof SaveStepError ? e.stage : fallbackStage;
  const message = e instanceof SaveStepError ? e.message : "예상 못 한 오류";
  const detail = e instanceof SaveStepError ? e.detail : safeDetail(e, secrets);
  const detailPart = detail ? ` detail=${JSON.stringify(redact(detail, secrets))}` : "";
  log(`[analyze] save_error=${stage} message=${oneLine(redact(message, secrets))}${detailPart}`);
}

/**
 * Authorization 헤더 → 비로그인 / 로그인 사용자 / 검증 실패.
 * 토큰을 확인할 수 없으면(auth 서버 오류·호출 한도) unavailable. SUPABASE_URL·ANON_KEY 없음(저장 기능 꺼짐) → 비로그인(로그만).
 * `[analyze] user=<uuid>|anon` 로그를 남긴다.
 */
export async function resolveUser(authorization: string | null, deps: SaveDeps): Promise<ResolveUserResult> {
  const secrets = [...deps.secrets, deps.supabaseAnonKey];
  const candidate = userTokenCandidate(authorization);
  const anon = (): ResolveUserResult => {
    deps.log("[analyze] user=anon");
    return { status: "anon" };
  };
  if (!candidate) return anon();
  secrets.push(candidate.token);

  const supabaseUrl = normalizeSupabaseUrl(deps.supabaseUrl);
  const anonKey = deps.supabaseAnonKey;
  if (!supabaseUrl || !anonKey) {
    logSaveError(deps.log, secrets, new SaveStepError("config", "SUPABASE_URL 또는 SUPABASE_ANON_KEY 없음 → 저장 안 함"), "config");
    return anon();
  }
  const deadline = deps.deadline ?? NO_DEADLINE;
  const authMs = deadline.budget(AUTH_TIMEOUT_MS);
  if (authMs === null) {
    logSaveError(deps.log, secrets, new SaveStepError("auth", "시간 부족으로 토큰 확인 못 함"), "auth");
    return { status: "unavailable" };
  }
  const v = await verifyUser(candidate, { supabaseUrl, anonKey, fetch: deps.fetch, timeoutMs: authMs, jwks: deps.jwks, nowMs: deps.nowMs });
  if (v.status === "invalid") {
    return { status: "invalid", detail: v.detail ? redact(`${v.message}: ${v.detail}`, secrets) : v.message };
  }
  if (v.status === "unavailable") {
    logSaveError(deps.log, secrets, new SaveStepError("auth", v.message, v.detail), "auth");
    return { status: "unavailable" };
  }
  deps.log(`[analyze] user=${v.userId}`);
  return {
    status: "user",
    session: {
      userId: v.userId,
      isAnonymous: v.isAnonymous,
      ctx: { url: supabaseUrl, anonKey, token: candidate.token, fetch: deps.fetch },
      secrets,
      log: deps.log,
      deadline,
    },
  };
}

/** 이미 저장한 게시물을 응답 필드 모양으로 */
export interface SavedAnalysis {
  caption: string;
  thumbnailUrl: string | null;
  saved: SaveResult;
  places: Place[];
}

export function savedToAnalysis(supabaseUrl: string, s: SavedPost): SavedAnalysis {
  return {
    caption: s.caption,
    // Storage 복사본 우선, 없으면 원본 CDN URL (만료됐을 수 있음 → 앱은 로드 실패 시 숨김)
    thumbnailUrl: s.thumbnailPath ? publicThumbnailUrl(supabaseUrl, s.thumbnailPath) : s.thumbnailSourceUrl,
    saved: { postId: s.postId, existing: true },
    places: s.places,
  };
}

/** 같은 postKey(캐시 키) 저장분. 없거나 조회 실패(로그만)·시간 부족이면 null → 일반 분석으로 */
export async function findExisting(session: SaveSession, postKey: string): Promise<SavedAnalysis | null> {
  const ms = session.deadline.budget(LOOKUP_TIMEOUT_MS);
  if (ms === null) {
    logSaveError(session.log, session.secrets, new SaveStepError("lookup", "시간 부족으로 저장분 조회 건너뜀"), "lookup");
    return null;
  }
  let s: SavedPost | null;
  try {
    s = await findSavedPost(session.ctx, postKey, ms);
  } catch (e) {
    logSaveError(session.log, session.secrets, e, "lookup");
    return null;
  }
  if (!s) return null;
  session.log(`[analyze] places=${JSON.stringify(s.places)}`);
  session.log(`[analyze] saved post=${s.postId} existing=true thumbnail=${s.thumbnailPath ?? "null"}`);
  return savedToAnalysis(session.ctx.url, s);
}

export interface AutoSaveInput {
  /** 같은 게시물 판별 키 (guard.ts cacheKey) */
  postKey: string;
  sourceUrl: string;
  platform: Platform;
  caption: string;
  /** 수집기가 준 CDN 썸네일 (https 또는 null) */
  thumbnailUrl: string | null;
  places: Place[];
}

export interface AutoSaveOutput {
  saved: SaveResult | null;
  /** 응답 thumbnailUrl: 복사·저장 성공이면 Storage 공개 URL, 아니면 원본 그대로 */
  thumbnailUrl: string | null;
}

/**
 * 썸네일 복사 → rpc/save_analysis. 비로그인(session null)이면 아무것도 안 하고 saved:null.
 * 실패는 로그만 (saved:null 또는 원본 썸네일). 저장에 쓰이지 않은 업로드 파일은 지운다.
 * 마감(deadline)이 가까우면 RPC 몫(RPC_RESERVE_MS)을 남기고 썸네일 복사를 건너뛴다 — 저장(RPC)이 우선.
 */
export async function autoSave(session: SaveSession | null, input: AutoSaveInput): Promise<AutoSaveOutput> {
  if (!session) return { saved: null, thumbnailUrl: input.thumbnailUrl };
  const { ctx, userId, secrets, log, deadline } = session;

  let thumbnailPath: string | null = null;
  if (input.thumbnailUrl) {
    try {
      thumbnailPath = await copyThumbnail(ctx, userId, input.thumbnailUrl, (ms) => {
        const b = deadline.budget(ms, RPC_RESERVE_MS);
        return b !== null && b >= MIN_THUMBNAIL_STEP_MS ? b : null;
      });
    } catch (e) {
      logSaveError(log, secrets, e, "thumbnail"); // 원본 CDN URL 그대로, thumbnail_path null
    }
  }

  let saved: SaveResult | null = null;
  const rpcMs = deadline.budget(RPC_TIMEOUT_MS);
  if (rpcMs === null) {
    logSaveError(log, secrets, new SaveStepError("rpc", "시간 부족으로 저장 건너뜀"), "rpc");
  } else {
    try {
      saved = await saveAnalysis(
        ctx,
        {
          postKey: input.postKey,
          sourceUrl: input.sourceUrl,
          platform: input.platform,
          caption: input.caption,
          thumbnailPath,
          thumbnailSourceUrl: input.thumbnailUrl,
          places: input.places,
        },
        rpcMs,
      );
    } catch (e) {
      logSaveError(log, secrets, e, "rpc");
    }
  }

  let thumbnailUrl = input.thumbnailUrl;
  if (thumbnailPath && saved && !saved.existing) {
    thumbnailUrl = publicThumbnailUrl(ctx.url, thumbnailPath);
  } else if (thumbnailPath) {
    // 저장 실패, 또는 그 사이 다른 요청이 먼저 저장(existing) → 방금 올린 파일은 어디서도 안 쓰임
    const cleanupMs = deadline.budget(UPLOAD_TIMEOUT_MS);
    if (cleanupMs === null) {
      logSaveError(log, secrets, new SaveStepError("cleanup", `시간 부족으로 업로드 파일 정리 못 함 (남은 파일: ${thumbnailPath})`), "cleanup");
    } else {
      try {
        await deleteThumbnail(ctx, thumbnailPath, cleanupMs);
      } catch (e) {
        logSaveError(log, secrets, e, "cleanup");
      }
    }
    thumbnailPath = null;
  }
  if (saved) log(`[analyze] saved post=${saved.postId} existing=${saved.existing} thumbnail=${thumbnailPath ?? "null"}`);
  return { saved, thumbnailUrl };
}
