// analyze 핸들러 본체. Deno 의존 없음 → Node에서 테스트 가능.
// 계약: docs/api-contract.md
import { readBodyText } from "../_shared/body.ts";
import { detectPlatform } from "../_shared/platform.ts";
import type { PlatformInfo } from "../_shared/platform.ts";
import { fetchYoutubePost } from "../_shared/collectors/youtube.ts";
import { fetchTiktokPost } from "../_shared/collectors/tiktok.ts";
import { INSTAGRAM_TIMEOUT_MS, fetchInstagramPost } from "../_shared/collectors/instagram.ts";
import { CLAUDE_TIMEOUT_MS, extractPlaces } from "../_shared/claude.ts";
import { RPC_RESERVE_MS, createDeadline } from "../_shared/deadline.ts";
import type { JwksSource } from "../_shared/jwt.ts";
import type { Deadline } from "../_shared/deadline.ts";
import { attachLocation } from "../_shared/places.ts";
import { withMapLinks } from "../_shared/maps.ts";
import { GEOCODE_TIMEOUT_MS, geocodePlaces } from "../_shared/kakao.ts";
import {
  DEFAULT_RATE_LIMITS, INSTAGRAM_BLOCK_MESSAGE, INSTAGRAM_BLOCK_RETRY_AFTER_SECONDS, blockInstagram, cacheKey, consumeQuota, defaultBackground,
  isInstagramBlocked, rateLimitSubject, readCache, writeCache,
} from "../_shared/guard.ts";
import type { AnalyzeStore, Background, CachedAnalysis, RateLimits } from "../_shared/guard.ts";
import { AnalyzeError, DEFAULT_TIMEOUT_MS, ERROR_STATUS, charLength, safeDetail, truncate } from "../_shared/types.ts";
import type { CollectedPost, ErrorCode, FetchLike, LocatedPlace, Place, Platform, PlaceResult } from "../_shared/types.ts";
import { autoSave, findExisting, resolveUser } from "../_shared/save.ts";
import type { SaveResult } from "../_shared/posts.ts";
import { EventRecorder, recordEvent } from "../_shared/events.ts";
import { applyAnalyzeSettings, readSettings } from "../_shared/settings.ts";
import type { SettingsSource } from "../_shared/settings.ts";

export interface AnalyzeDeps {
  fetch: FetchLike;
  anthropicApiKey: string | undefined;
  youtubeApiKey: string | undefined;
  hikerapiKey: string | undefined;
  /** 좌표 보강용 카카오 REST API 키 (KAKAO_REST_API_KEY). 없으면 보강을 건너뛴다 */
  kakaoRestApiKey?: string | undefined;
  /** SUPABASE_URL / SUPABASE_ANON_KEY (Edge Functions 자동 주입). 둘 중 하나라도 없으면 저장 기능만 끈다 */
  supabaseUrl?: string | undefined;
  supabaseAnonKey?: string | undefined;
  /** 사용자 토큰 서명 키 (_shared/jwt.ts). 없으면 /auth/v1/user 로만 확인 */
  jwks?: JwksSource | null;
  log?: (line: string) => void;
  /** 결과 캐시 + 호출 제한 저장소 (_shared/store.ts). 없으면 둘 다 끈다 */
  store?: AnalyzeStore | null;
  /** 호출 한도 (기본 DEFAULT_RATE_LIMITS). settings에 값이 있으면 그 값이 우선 */
  limits?: RateLimits;
  /** 관리자가 바꾼 한도 (app_settings, _shared/settings.ts). 없거나 못 읽으면 limits 그대로 */
  settings?: SettingsSource | null;
  now?: () => Date;
  /** IP 해시용 HMAC 키 (ANALYZE_IP_SALT). 없으면 SHA-256 */
  ipSalt?: string;
  /** 응답을 막지 않는 작업(캐시 쓰기) 실행기. 기본: EdgeRuntime.waitUntil, 없으면 기다리지 않음. 테스트는 모아 두고 기다린다 */
  background?: Background;
}

/** 로그에 남기는 사용자 입력 url·캡션 최대 길이 */
export const LOG_TEXT_MAX = 300;
/** 요청 본문 상한. 정상 본문은 url 하나다 */
export const ANALYZE_BODY_MAX_BYTES = 8 * 1024;
/** 저장분 응답(X-Analyze-Cache: saved)의 places 최대 개수 = 게시물당 장소 상한 (add_place). 새 분석은 MAX_PLACES(10) */
export const SAVED_PLACES_MAX = 20;

/** 로그 한 줄에 줄바꿈이 섞이지 않게 */
function oneLine(s: string): string {
  return s.replace(/[\r\n]+/g, " ");
}

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Expose-Headers": "retry-after, x-analyze-cache",
};

export interface AnalyzeSuccess {
  ok: true;
  platform: Platform;
  sourceUrl: string;
  caption: string;
  /** 게시물 썸네일 (https, 없으면 null). 플랫폼 CDN 주소라 만료될 수 있다 */
  thumbnailUrl: string | null;
  /** 저장 결과 (계약 "저장"). 비로그인이거나 저장 실패면 null */
  saved: SaveResult | null;
  /** 캡션에서 찾은 장소들 (0개 이상, 등장 순) */
  places: Place[];
  /** @deprecated places[0] 의 PlaceResult 필드 (없으면 모두 null). 구버전 앱 호환용, 앱 재배포 후 제거 */
  result: PlaceResult;
}

const EMPTY_RESULT: PlaceResult = { place_name: null, address: null, category: null, recommended_menu: [], mood: null };

/** places[0] → 구 계약의 result */
export function legacyResult(places: Place[]): PlaceResult {
  const p = places[0];
  if (!p) return { ...EMPTY_RESULT, recommended_menu: [] };
  return { place_name: p.place_name, address: p.address, category: p.category, recommended_menu: p.recommended_menu, mood: p.mood };
}

export interface AnalyzeFailure {
  ok: false;
  platform: Platform | null;
  error: { code: ErrorCode; message: string };
}

function json(body: AnalyzeSuccess | AnalyzeFailure, status: number, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json; charset=utf-8", ...extraHeaders },
  });
}

/** 캐시 적중 여부 헤더 (본문 계약은 그대로). off = 저장소 없음, saved = 이미 저장한 게시물로 응답 */
type CacheStatus = "hit" | "miss" | "off" | "saved";

function success(
  info: PlatformInfo,
  data: CachedAnalysis,
  cache: CacheStatus,
  mapped?: Place[],
  save: { saved: SaveResult | null; thumbnailUrl: string | null } = { saved: null, thumbnailUrl: data.thumbnailUrl },
): Response {
  const places = mapped ?? withMapLinks(data.places);
  return json(
    { ok: true, platform: info.platform, sourceUrl: info.url, caption: data.caption, thumbnailUrl: save.thumbnailUrl, saved: save.saved, places, result: legacyResult(places) },
    200,
    { "X-Analyze-Cache": cache },
  );
}

/** 캡션 수집 단계가 Claude 호출 몫으로 남겨 두는 최소 시간 */
export const CLAUDE_RESERVE_MS = 8_000;

/** 로그인 토큰을 확인할 수 없을 때의 문구. 구버전 앱(빌드 3~7)도 이 문구와 "다시 시도" 버튼을 그대로 보여 준다 */
export const AUTH_UNAVAILABLE_MESSAGE = "지금은 로그인을 확인할 수 없어 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.";

/** 플랫폼별 수집기 기본 타임아웃 (마감까지 남은 시간이 더 짧으면 그쪽) */
export function collectorTimeoutMs(platform: Platform): number {
  return platform === "instagram" ? INSTAGRAM_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;
}

export async function collectPost(info: PlatformInfo, deps: AnalyzeDeps, timeoutMs?: number): Promise<CollectedPost> {
  switch (info.platform) {
    case "youtube":
      return await fetchYoutubePost(info.id ?? "", { apiKey: deps.youtubeApiKey, fetch: deps.fetch, timeoutMs });
    case "tiktok":
      return await fetchTiktokPost(info.url, { fetch: deps.fetch, timeoutMs });
    case "instagram":
      return await fetchInstagramPost(info, { apiKey: deps.hikerapiKey, fetch: deps.fetch, timeoutMs });
  }
}

export async function handleAnalyze(req: Request, deps: AnalyzeDeps): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  const log = deps.log ?? ((line: string) => console.log(line));
  const now = deps.now ?? (() => new Date());
  // 요청 기록(관리자 사용 현황·비용 추정): 처리하며 채우고 응답 뒤 백그라운드로 쓴다 (_shared/events.ts)
  const ev = new EventRecorder(() => now().getTime());
  const res = await runAnalyze(req, deps, log, now, ev);
  recordEvent(deps.store ?? null, ev, deps.background ?? defaultBackground(log), log);
  return res;
}

async function runAnalyze(
  req: Request,
  deps: AnalyzeDeps,
  log: (line: string) => void,
  now: () => Date,
  ev: EventRecorder,
): Promise<Response> {
  // 요청 전체 마감 40초 (앱 45초 안). 외부 호출 타임아웃 = min(단계 기본값, 남은 시간)
  const deadline = createDeadline(() => now().getTime());

  let platform: Platform | null = null;
  const fail = (code: ErrorCode, message: string, detail?: string, headers?: Record<string, string>): Response => {
    ev.outcome = code;
    // detail(외부 응답 본문·예외 메시지)은 로그에만. 응답 error.message에는 싣지 않는다.
    const detailPart = detail ? ` detail=${JSON.stringify(detail)}` : "";
    log(`[analyze] error=${code} message=${oneLine(message)}${detailPart}`);
    return json({ ok: false, platform, error: { code, message } }, ERROR_STATUS[code], headers);
  };

  if (req.method !== "POST") {
    return fail("BAD_REQUEST", `POST만 지원합니다 (받은 메서드: ${req.method})`);
  }

  // 1. 요청 검증
  let body: unknown;
  try {
    const text = await readBodyText(req, ANALYZE_BODY_MAX_BYTES);
    if (text === null) return fail("BAD_REQUEST", "요청 body가 너무 큽니다");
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
  ev.platform = info.platform;
  log(`[analyze] platform=${info.platform} url=${info.url}`);

  // 2-1. 로그인 사용자 판별 + 이미 저장한 게시물이면 외부 호출 없이 그대로 (_shared/save.ts)
  const user = await resolveUser(req.headers.get("authorization"), {
    fetch: deps.fetch,
    supabaseUrl: deps.supabaseUrl,
    supabaseAnonKey: deps.supabaseAnonKey,
    secrets: [deps.anthropicApiKey, deps.youtubeApiKey, deps.hikerapiKey],
    log,
    deadline,
    jwks: deps.jwks,
    nowMs: () => now().getTime(),
  });
  if (user.status === "invalid") return fail("AUTH_INVALID", "로그인 세션이 만료되었거나 올바르지 않습니다", user.detail);
  if (user.status === "unavailable") {
    const res = fail("SERVICE_UNAVAILABLE", AUTH_UNAVAILABLE_MESSAGE, undefined, { "Retry-After": "30" });
    // 분석을 시작하지 않았으므로 요청 기록(분석 실패율)에 넣지 않는다. 원인은 save_error=auth 로그에 있다
    ev.outcome = null;
    return res;
  }
  const session = user.status === "user" ? user.session : null;
  ev.userId = session?.userId ?? null;
  // 같은 게시물 판별 키: 캐시와 저장이 같은 키를 쓴다 (shorts/ID 와 youtu.be/ID 가 같은 게시물)
  const key = cacheKey(info);
  const existing = session ? await findExisting(session, key) : null;
  if (existing) {
    // 편집으로 게시물당 최대 20곳까지 늘 수 있다 (add_place 상한). 응답·이벤트(places_count 0~20)도 20개로 자른다
    const savedPlaces = existing.places.slice(0, SAVED_PLACES_MAX);
    ev.cache = "saved";
    ev.outcome = "ok";
    ev.placesCount = savedPlaces.length;
    return json(
      { ok: true, platform: info.platform, sourceUrl: info.url, ...existing, places: savedPlaces, result: legacyResult(savedPlaces) },
      200,
      { "X-Analyze-Cache": "saved" },
    );
  }

  // 2-2. 캐시 적중이면 외부 호출 없이 결과를 얻는다 (호출 한도도 쓰지 않음). 2-3. 아니면 호출 한도 1 사용 (_shared/guard.ts)
  const store = deps.store ?? null;
  let outcome: Analysis | null = null;
  let cacheStatus: CacheStatus = store ? "miss" : "off";
  ev.cache = cacheStatus;
  if (store) {
    const cached = await readCache(store, key, now(), log);
    if (cached) {
      try {
        outcome = { data: cached, places: withMapLinks(cached.places) };
        cacheStatus = "hit";
        ev.cache = "hit";
        log(`[analyze] cache=hit key=${key} places=${cached.places.length}`);
      } catch (e) {
        // 캐시 행이 지도 링크 생성 중 예외를 내면 미스로 보고 새로 분석한다 (덮어써짐)
        log(`[analyze] cache=invalid key=${key} detail=${JSON.stringify(safeDetail(e))}`);
      }
    }
    if (!outcome) {
      if (info.platform === "instagram" && (await isInstagramBlocked(store, now(), log))) {
        const res = fail("SERVICE_UNAVAILABLE", INSTAGRAM_BLOCK_MESSAGE, undefined, { "Retry-After": String(INSTAGRAM_BLOCK_RETRY_AFTER_SECONDS) });
        // 한도를 쓰지 않는 응답이라 기록하면 무제한으로 쌓인다. 막게 된 첫 402·429 요청만 기록한다
        ev.outcome = null;
        return res;
      }
      const limits = applyAnalyzeSettings(deps.limits ?? DEFAULT_RATE_LIMITS, await readSettings(deps.settings));
      const quota = await consumeQuota(store, () => rateLimitSubject(req, deps.ipSalt, session && !session.isAnonymous ? session.userId : null), limits, now(), log);
      if (!quota.ok) return fail("RATE_LIMITED", quota.message, undefined, { "Retry-After": String(quota.retryAfterSeconds) });
    }
  }

  // 3~6. 새로 분석 (캡션 수집 → Claude → 위치 태그 → 지도 링크). 7. 성공만 캐시 (장소 0개도 성공, 실패는 일시적일 수 있어 캐시 안 함)
  if (!outcome) {
    const fresh = await analyzeFresh(info, deps, log, fail, deadline, ev);
    if (fresh instanceof Response) return fresh;
    outcome = fresh;
    // 캐시 쓰기는 응답을 막지 않는다 (실패해도 로그만)
    if (store) (deps.background ?? defaultBackground(log))(writeCache(store, key, info.platform, outcome.data, now(), log));
  }

  // 8. 자동 저장 (로그인 사용자만, 실패해도 ok:true) — 캐시 적중·새 분석이 같은 경로를 탄다
  const { saved, thumbnailUrl } = await autoSave(session, {
    postKey: key,
    sourceUrl: info.url, platform: info.platform, caption: outcome.data.caption, thumbnailUrl: outcome.data.thumbnailUrl, places: outcome.places,
  });

  // 9. 응답
  ev.outcome = "ok";
  ev.placesCount = outcome.places.length;
  return success(info, outcome.data, cacheStatus, outcome.places, { saved, thumbnailUrl });
}

/** 캐시에 넣는 결과(data) + 지도 링크까지 붙인 응답용 장소(places) */
interface Analysis {
  data: CachedAnalysis;
  places: Place[];
}

/** 외부 호출을 하는 분석 본체. 실패하면 계약 형식의 에러 Response */
async function analyzeFresh(
  info: PlatformInfo,
  deps: AnalyzeDeps,
  log: (line: string) => void,
  fail: (code: ErrorCode, message: string, detail?: string, headers?: Record<string, string>) => Response,
  deadline: Deadline,
  ev: EventRecorder,
): Promise<Analysis | Response> {
  // 3. 캡션 수집: Claude 몫 최소 CLAUDE_RESERVE_MS(8초)는 남긴다 → 타임아웃 = min(수집 기본값, 남은 시간 - 8초)
  const collectMs = deadline.budget(collectorTimeoutMs(info.platform), CLAUDE_RESERVE_MS);
  if (collectMs === null) return fail("CAPTION_FETCH_FAILED", "처리 시간이 부족해 캡션을 가져오지 못했습니다");
  let post: CollectedPost;
  // 비용 근거: 키가 있으면 수집기가 외부 API를 한 번 부른다 (HikerAPI media/by/code 1회, YouTube videos.list 1 unit)
  if (info.platform === "instagram" && deps.hikerapiKey) ev.hikerapiCalls += 1;
  if (info.platform === "youtube" && deps.youtubeApiKey) ev.youtubeUnits += 1;
  try {
    post = await collectPost(info, deps, collectMs);
  } catch (e) {
    if (e instanceof AnalyzeError) {
      const seconds = e.retryAfterSeconds;
      if (info.platform !== "instagram" || seconds === undefined) return fail(e.code, e.message, e.detail);
      // HikerAPI가 거절(402·429)한 호출은 과금되지 않는다
      ev.hikerapiCalls = 0;
      if (deps.store) (deps.background ?? defaultBackground(log))(blockInstagram(deps.store, seconds, (deps.now ?? (() => new Date()))(), log));
      return fail(e.code, e.message, e.detail, { "Retry-After": String(seconds) });
    }
    return fail("CAPTION_FETCH_FAILED", "캡션 수집 중 오류", safeDetail(e, [deps.youtubeApiKey, deps.hikerapiKey]));
  }
  const { caption } = post;
  log(`[analyze] caption=${JSON.stringify(truncate(caption, LOG_TEXT_MAX))} length=${charLength(caption)}`);

  // 4. Claude 추출
  let extracted: PlaceResult[];
  try {
    const claudeMs = deadline.budget(CLAUDE_TIMEOUT_MS);
    if (claudeMs === null) return fail("LLM_FAILED", "처리 시간이 부족해 캡션을 분석하지 못했습니다");
    extracted = await extractPlaces(caption, {
      apiKey: deps.anthropicApiKey,
      fetch: deps.fetch,
      timeoutMs: claudeMs,
      now: deps.now?.(),
      onUsage: (u) => {
        ev.claudeInputTokens += u.inputTokens;
        ev.claudeOutputTokens += u.outputTokens;
      },
    });
  } catch (e) {
    if (e instanceof AnalyzeError) return fail("LLM_FAILED", e.message, e.detail);
    return fail("LLM_FAILED", "Claude 처리 중 오류", safeDetail(e, [deps.anthropicApiKey]));
  }
  // 5. 위치 태그(Instagram) → 이름이 맞는 장소에 주소·좌표
  let located: LocatedPlace[];
  try {
    located = attachLocation(extracted, post.location);
  } catch (e) {
    // 정규화 단계에서 막지만, 예상 못 한 예외도 계약 밖 500 대신 LLM_FAILED 로
    return fail("LLM_FAILED", "장소 정리 중 오류", safeDetail(e));
  }
  // 5-1. 좌표 없는 장소는 카카오 키워드 검색으로 보강 (실패해도 그대로 진행, 예외 없음)
  located = await enrichCoordinates(located, deps, log, deadline);
  // 6. 장소마다 지도 링크 (보강한 좌표로)
  let data: CachedAnalysis;
  let places: Place[];
  try {
    data = { caption, thumbnailUrl: post.thumbnailUrl, places: located };
    places = withMapLinks(data.places);
  } catch (e) {
    return fail("LLM_FAILED", "장소 정리 중 오류", safeDetail(e));
  }
  log(`[analyze] places=${JSON.stringify(places)}`);
  return { data, places };
}

/**
 * 좌표 보강 (계약 "좌표 보강"). 시간 = min(2초, 남은 마감 - RPC 몫 3초) — 보강 때문에 자동 저장이 밀리지 않게.
 * 키 없음·좌표 없는 장소 없음이면 호출·로그 없이 그대로. 시간이 모자라면 건너뛰고 로그만.
 */
async function enrichCoordinates(
  located: LocatedPlace[],
  deps: AnalyzeDeps,
  log: (line: string) => void,
  deadline: Deadline,
): Promise<LocatedPlace[]> {
  const targets = located.filter((p) => p.place_name && (p.lat === null || p.lng === null)).length;
  if (!deps.kakaoRestApiKey || targets === 0) return located;
  const ms = deadline.budget(GEOCODE_TIMEOUT_MS, RPC_RESERVE_MS);
  if (ms === null) {
    log(`[analyze] geocode=0/${targets} skip=deadline`);
    return located;
  }
  const g = await geocodePlaces(located, { apiKey: deps.kakaoRestApiKey, fetch: deps.fetch, timeoutMs: ms });
  const errorPart = g.failures > 0 || g.timedOut
    ? ` failures=${g.failures}${g.timedOut ? " timeout=true" : ""}${g.detail ? ` detail=${JSON.stringify(g.detail)}` : ""}`
    : "";
  log(`[analyze] geocode=${g.filled}/${g.targets}${errorPart}`);
  return g.places;
}
