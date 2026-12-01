// analyze 핸들러 본체. Deno 의존 없음 → Node에서 테스트 가능.
// 계약: docs/api-contract.md
import { detectPlatform } from "../_shared/platform.ts";
import type { PlatformInfo } from "../_shared/platform.ts";
import { fetchYoutubeCaption } from "../_shared/collectors/youtube.ts";
import { fetchTiktokCaption } from "../_shared/collectors/tiktok.ts";
import { fetchInstagramCaption } from "../_shared/collectors/instagram.ts";
import { extractPlace } from "../_shared/claude.ts";
import { AnalyzeError, ERROR_STATUS, charLength, safeDetail, truncate } from "../_shared/types.ts";
import type { ErrorCode, FetchLike, Platform, PlaceResult } from "../_shared/types.ts";

export interface AnalyzeDeps {
  fetch: FetchLike;
  anthropicApiKey: string | undefined;
  youtubeApiKey: string | undefined;
  hikerapiKey: string | undefined;
  log?: (line: string) => void;
}

/** 로그에 남기는 사용자 입력 url·캡션 최대 길이 */
export const LOG_TEXT_MAX = 300;

/** 로그 한 줄에 줄바꿈이 섞이지 않게 */
function oneLine(s: string): string {
  return s.replace(/[\r\n]+/g, " ");
}

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export interface AnalyzeSuccess {
  ok: true;
  platform: Platform;
  sourceUrl: string;
  caption: string;
  result: PlaceResult;
}

export interface AnalyzeFailure {
  ok: false;
  platform: Platform | null;
  error: { code: ErrorCode; message: string };
}

function json(body: AnalyzeSuccess | AnalyzeFailure, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json; charset=utf-8" },
  });
}

export async function collectCaption(info: PlatformInfo, deps: AnalyzeDeps): Promise<string> {
  switch (info.platform) {
    case "youtube":
      return await fetchYoutubeCaption(info.id ?? "", { apiKey: deps.youtubeApiKey, fetch: deps.fetch });
    case "tiktok":
      return await fetchTiktokCaption(info.url, { fetch: deps.fetch });
    case "instagram":
      return await fetchInstagramCaption(info, { apiKey: deps.hikerapiKey, fetch: deps.fetch });
  }
}

export async function handleAnalyze(req: Request, deps: AnalyzeDeps): Promise<Response> {
  const log = deps.log ?? ((line: string) => console.log(line));

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  let platform: Platform | null = null;
  const fail = (code: ErrorCode, message: string, detail?: string): Response => {
    // detail(외부 응답 본문·예외 메시지)은 로그에만. 응답 error.message에는 싣지 않는다.
    const detailPart = detail ? ` detail=${JSON.stringify(detail)}` : "";
    log(`[analyze] error=${code} message=${oneLine(message)}${detailPart}`);
    return json({ ok: false, platform, error: { code, message } }, ERROR_STATUS[code]);
  };

  if (req.method !== "POST") {
    return fail("BAD_REQUEST", `POST만 지원합니다 (받은 메서드: ${req.method})`);
  }

  // 1. 요청 검증
  let body: unknown;
  try {
    const text = await req.text();
    if (!text.trim()) return fail("BAD_REQUEST", "요청 body가 비어 있습니다");
    body = JSON.parse(text);
  } catch {
    return fail("BAD_REQUEST", "요청 body가 올바른 JSON이 아닙니다");
  }
  const rawUrl = (body as { url?: unknown } | null)?.url;
  if (typeof rawUrl !== "string" || rawUrl.trim() === "") {
    return fail("BAD_REQUEST", "url 필드가 필요합니다");
  }

  // 2. 플랫폼 판별 + 정규화
  const info = detectPlatform(rawUrl);
  if (!info) {
    log(`[analyze] platform=null url=${JSON.stringify(truncate(rawUrl.trim(), LOG_TEXT_MAX))}`);
    return fail("UNSUPPORTED_URL", "YouTube·TikTok·Instagram 영상 URL만 지원합니다");
  }
  platform = info.platform;
  log(`[analyze] platform=${info.platform} url=${info.url}`);

  // 3. 캡션 수집
  let caption: string;
  try {
    caption = await collectCaption(info, deps);
  } catch (e) {
    if (e instanceof AnalyzeError) return fail("CAPTION_FETCH_FAILED", e.message, e.detail);
    return fail("CAPTION_FETCH_FAILED", "캡션 수집 중 오류", safeDetail(e, [deps.youtubeApiKey, deps.hikerapiKey]));
  }
  log(`[analyze] caption=${JSON.stringify(truncate(caption, LOG_TEXT_MAX))} length=${charLength(caption)}`);

  // 4. Claude 추출
  let result: PlaceResult;
  try {
    result = await extractPlace(caption, { apiKey: deps.anthropicApiKey, fetch: deps.fetch });
  } catch (e) {
    if (e instanceof AnalyzeError) return fail("LLM_FAILED", e.message, e.detail);
    return fail("LLM_FAILED", "Claude 처리 중 오류", safeDetail(e, [deps.anthropicApiKey]));
  }
  log(`[analyze] result=${JSON.stringify(result)}`);

  return json({ ok: true, platform: info.platform, sourceUrl: info.url, caption, result }, 200);
}
