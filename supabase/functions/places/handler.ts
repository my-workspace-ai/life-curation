// places 핸들러 본체 (장소 검색·추가·수정·주변 추천). Deno 의존 없음 → Node에서 테스트 가능.
// 계약: docs/api-contract.md "장소 편집 — places 함수". 마이그레이션: supabase/migrations/20261202110000_place_editing.sql
// 사용자 확인은 토큰 서명 검증(_shared/auth.ts, 판단할 수 없으면 GET /auth/v1/user), RPC는 사용자 토큰으로 호출한다 (service_role 미사용).
// nearby 조회도 사용자 토큰으로 PostgREST(RLS)를 부른다. 검색 호출 한도(search·nearby 공통)만 analyze와 같은 카운터 저장소(_shared/store.ts, service_role)를 키 접두사를 달리해 쓴다.
import { readBodyText } from "../_shared/body.ts";
import { AUTH_TIMEOUT_MS, INVALID_TOKEN_CODES, isUuid, userTokenCandidate, verifyUser } from "../_shared/auth.ts";
import type { JwksSource } from "../_shared/jwt.ts";
import { kstWindows } from "../_shared/guard.ts";
import type { AnalyzeStore } from "../_shared/guard.ts";
import { KAKAO_SEARCH_TIMEOUT_MS, KakaoError, SEARCH_RESULTS_MAX, searchCategory, searchKeyword, toNearbySuggestion, toSearchResult } from "../_shared/kakao.ts";
import type { KakaoCategoryCode, NearbySuggestion, SearchResult } from "../_shared/kakao.ts";
import { NEARBY_SAVED_RADIUS_M, boundingBox, haversineMeters, mergeSuggestions, pickNearbySaved, toPlaceRow } from "../_shared/nearby.ts";
import type { NearbyCenter, NearbySaved, PlaceRow } from "../_shared/nearby.ts";
import { buildMapLinks } from "../_shared/maps.ts";
import {
  BAR_WORDS, CAR_FIRST_RADIUS_M, COURSE_CANDIDATES_MAX, COURSE_FILL_CALLS_MAX, SLOT_FILL_CODES, SLOT_KIND, TRANSPORTS, TRANSPORT_RULES,
  arrangeSaved, centroid, fillAnchor, legDistances, neighbors, normalizeSlots, pickFill, walkGroupFor,
} from "../_shared/course.ts";
import type { CourseCandidate, CourseSlot, LatLng, StopKind, Transport } from "../_shared/course.ts";
import { DEFAULT_ANCHOR_SLOTS, KIND_CODES, alternativesOf, dedupe, parseAnchor, planAround, usablePlaces } from "../_shared/courseAround.ts";
import type { AroundInput, AroundPlace, AroundStop, CourseAnchor } from "../_shared/courseAround.ts";
import { DEFAULT_TASTE_LIMITS, applyTaste, normalizeTaste, withoutAvoided } from "../_shared/courseTaste.ts";
import { tasteEventRow } from "../_shared/events.ts";
import type { TasteLimits } from "../_shared/courseTaste.ts";
import { DEFAULT_PARKING_LIMITS, PARKING_KAKAO_SIZE, PARKING_QUOTA_PREFIX, PARKING_RADIUS_M, parkingCandidates, parseParkingPoints, pickParking, toParkingLotRow } from "../_shared/parking.ts";
import type { ParkingLotRow, ParkingPoint, ParkingSource, ParkingSpot } from "../_shared/parking.ts";
import {
  DEFAULT_NAVER_LIMITS, NAVER_QUOTA_PREFIX, NAVER_TIMEOUT_MS, NaverListError, describeFill, importPlaceInput, listPostKey, listSourceUrl,
  parseNaverListLink, planImport, readNaverList, resolveShortLink,
} from "../_shared/naverList.ts";
import type { NaverEvidenceSink, NaverFailCode, ParsedNaverList, SavedRef } from "../_shared/naverList.ts";
import { NAVER_UNAVAILABLE_MESSAGE, naverAvailability, noteNaverOutage } from "../_shared/naverGuard.ts";
import { applySearchSettings, applyTasteSettings, readSettings } from "../_shared/settings.ts";
import type { SettingsSource } from "../_shared/settings.ts";
import type { MapLinks } from "../_shared/maps.ts";
import { RPC_TIMEOUT_MS, SAVE_LIMITS } from "../_shared/posts.ts";
import { authHeaders, normalizeSupabaseUrl } from "../_shared/supabase.ts";
import type { SupabaseCtx } from "../_shared/supabase.ts";
import { charLength, errorName, redact, safeDetail, truncate } from "../_shared/types.ts";
import type { FetchLike } from "../_shared/types.ts";

export type PlacesErrorCode =
  | "BAD_REQUEST"
  | "AUTH_REQUIRED"
  | "NOT_FOUND"
  | "LIMIT_EXCEEDED"
  | "RATE_LIMITED"
  | "SEARCH_FAILED"
  | "CONFIG_MISSING"
  /** auth 서버·DB 일시 장애 */
  | "SERVICE_UNAVAILABLE"
  /** naver.me가 리스트가 아닌 곳을 가리킴 */
  | "NOT_A_LIST"
  /** 네이버 리스트가 없거나 비공개 */
  | "LIST_UNAVAILABLE"
  /** 네이버 호출 실패·시간 초과 */
  | "NAVER_FAILED"
  /** 네이버 리스트 가져오기를 지금 쓸 수 없음 (관리자 스위치 꺼짐·자동 차단·응답 형식 변경). 세부 원인은 로그에만 */
  | "NAVER_LIST_UNAVAILABLE";

export const PLACES_ERROR_STATUS: Record<PlacesErrorCode, number> = {
  BAD_REQUEST: 400,
  AUTH_REQUIRED: 401,
  NOT_FOUND: 404,
  LIMIT_EXCEEDED: 409,
  RATE_LIMITED: 429,
  SEARCH_FAILED: 502,
  CONFIG_MISSING: 500,
  SERVICE_UNAVAILABLE: 503,
  NOT_A_LIST: 400,
  LIST_UNAVAILABLE: 404,
  NAVER_FAILED: 502,
  NAVER_LIST_UNAVAILABLE: 503,
};

/** 사용자당 search 한도 (KST 고정 창). 0 이하 = 제한 없음 */
export interface SearchLimits {
  perHour: number;
  perDay: number;
}

export const DEFAULT_SEARCH_LIMITS: SearchLimits = { perHour: 60, perDay: 300 };

/** 카운터 키 접두사 (analyze의 ip:·global: 과 겹치지 않게) */
export const SEARCH_QUOTA_PREFIX = "places-search:user:";

/**
 * course 전용 사용자 한도 (search·nearby 버킷과 함께 센다). course 1회는 카카오를 최대 5번(약속 장소가 있으면
 * 최대 8번) 부르므로 search와 같은 시간 60회를 그대로 주면 카카오 호출이 시간 480번까지 늘 수 있다. 코스는 하루에 몇 번
 * 짜는 기능이라 시간 10회·하루 30회로 낮춘다 (사용자당 카카오 최대 하루 240번). 근거: docs/product/course-and-review.md 4-3.
 */
export const DEFAULT_COURSE_LIMITS: SearchLimits = { perHour: 10, perDay: 30 };
export const COURSE_QUOTA_PREFIX = "places-course:user:";

export const QUERY_MAX = 100;
/** 요청 본문 상한. 가장 큰 정상 본문은 장소 추가·수정(글자 수 상한을 4바이트 글자로 채우면 약 11KB)이다 */
export const PLACES_BODY_MAX_BYTES = 16 * 1024;
const LOG_TEXT_MAX = 300;

export interface PlacesDeps {
  fetch: FetchLike;
  /** SUPABASE_URL / SUPABASE_ANON_KEY (Edge Functions 자동 주입). 없으면 CONFIG_MISSING */
  supabaseUrl?: string | undefined;
  supabaseAnonKey?: string | undefined;
  /** 토큰 서명 키 (_shared/jwt.ts). 없으면 /auth/v1/user 로만 확인 */
  jwks?: JwksSource | null;
  /** KAKAO_REST_API_KEY. 없으면 search는 CONFIG_MISSING, nearby는 suggestions 빈 배열 */
  kakaoRestApiKey?: string | undefined;
  /** ANTHROPIC_API_KEY. 없으면 course의 취향 문장을 쓰지 않는다 (taste.reason = "off") */
  anthropicApiKey?: string | undefined;
  /** 취향 문장 한도 (기본 사용자당 하루 10회 + 전체 하루 100회). store가 없으면 취향 문장을 쓰지 않는다 */
  tasteLimits?: TasteLimits;
  /** 검색 호출 한도 저장소 (_shared/store.ts). 없으면 한도 없음 */
  store?: AnalyzeStore | null;
  searchLimits?: SearchLimits;
  /** course 전용 한도 (기본 시간 10회·하루 30회). search 버킷도 함께 1 쓴다 */
  courseLimits?: SearchLimits;
  /** parking 전용 한도 (기본 시간 30회·하루 120회). search 버킷과 따로 센다 */
  parkingLimits?: SearchLimits;
  /** parking_lots 조회 (service_role, _shared/parking.ts). 없거나 실패하면 요금 없이 카카오 위치만 준다 */
  parkingSource?: ParkingSource | null;
  /** 네이버 리스트 가져오기 전용 한도 (기본 시간 10회·하루 20회, 미리보기·가져오기 합산). 다른 버킷과 따로 센다 */
  naverLimits?: SearchLimits;
  /** 가져온 장소의 친구 겹침 증거 기록 (service_role, _shared/naverList.ts). 없거나 실패하면 저장만 하고 겹침 비교에서 빠진다 */
  naverEvidence?: NaverEvidenceSink | null;
  /** 관리자가 바꾼 한도 (app_settings, _shared/settings.ts). 값이 있으면 위 세 한도보다 우선. 못 읽으면 위 값 그대로 */
  settings?: SettingsSource | null;
  now?: () => Date;
  log?: (line: string) => void;
}

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Expose-Headers": "retry-after",
};

/** 계약 SavedPlace (My Page가 places에서 읽는 행과 같은 필드) */
export interface SavedPlace {
  id: string;
  post_id: string;
  position: number;
  place_name: string;
  address: string | null;
  category: string | null;
  recommended_menu: string[];
  mood: string | null;
  lat: number | null;
  lng: number | null;
  naver_map_url: string;
  kakao_map_url: string;
  origin: "ai" | "user" | "naver";
  created_at: string;
  updated_at: string;
}

/** 검증·정리한 PlaceInput (rpc p_place로 보낸다) */
export interface PlaceInput {
  place_name: string;
  address: string | null;
  category: string | null;
  recommended_menu: string[];
  mood: string | null;
  lat: number | null;
  lng: number | null;
}

export interface NearbyBody {
  ok: true;
  center: { place_name: string; lat: number; lng: number };
  saved: NearbySaved[];
  suggestions: NearbySuggestion[];
}

/** 계약 CourseStop (코스 미리보기 한 칸) */
export interface CourseStop {
  slot: CourseSlot;
  source: "saved" | "suggested";
  place_id: string | null;
  place_name: string;
  address: string | null;
  category: string | null;
  lat: number;
  lng: number;
  naver_map_url: string;
  kakao_map_url: string;
  /** 바로 앞 칸에서 직선 거리 (m). 첫 칸은 null */
  leg_distance_m: number | null;
}

/** 취향 문장 적용 결과. applied=false면 reason: none(문장 없음)·off(키 없음)·limit(한도)·failed(호출 실패) */
export interface CourseTaste {
  applied: boolean;
  reason: "none" | "off" | "limit" | "failed" | null;
  summary: string | null;
}

export interface CourseBody {
  ok: true;
  course: {
    transport: Transport; stops: CourseStop[]; missing: CourseSlot[]; total_distance_m: number; taste: CourseTaste;
    /** 요청에 anchor가 있을 때만 */
    anchor_slot?: CourseSlot;
    alternatives?: Partial<Record<CourseSlot, CourseStop[]>>;
  };
}

type Body =
  | { ok: true; results: SearchResult[] }
  | CourseBody
  | { ok: true; place: SavedPlace }
  | NearbyBody
  | { ok: true; spots: ParkingSpot[] }
  | NaverPreviewBody
  | NaverImportBody
  | NaverStatusBody
  | { ok: false; error: { code: PlacesErrorCode; message: string } };

function json(body: Body, status: number, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json; charset=utf-8", ...extraHeaders },
  });
}

function oneLine(s: string): string {
  return s.replace(/[\r\n]+/g, " ");
}

/** 처리 중 실패: 응답 코드 + 사용자 메시지, 진단 정보는 로그 detail에만 */
class PlacesFailure extends Error {
  code: PlacesErrorCode;
  detail: string | undefined;
  headers: Record<string, string>;
  constructor(code: PlacesErrorCode, message: string, detail?: string, headers: Record<string, string> = {}) {
    super(message);
    this.name = "PlacesFailure";
    this.code = code;
    this.detail = detail;
    this.headers = headers;
  }
}

// ---------------------------------------------------------------- 입력 검증

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 선택 문자열: 없음·null·공백뿐 → null, 문자열이 아니거나 max자 초과 → 오류 */
function optionalText(raw: Record<string, unknown>, field: string, max: number): string | null {
  const v = raw[field];
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw new PlacesFailure("BAD_REQUEST", `place.${field}는 문자열이어야 합니다`);
  const t = v.trim();
  if (t === "") return null;
  if (charLength(t) > max) throw new PlacesFailure("BAD_REQUEST", `place.${field}는 ${max}자 이하여야 합니다`);
  return t;
}

function optionalCoord(raw: Record<string, unknown>, field: "lat" | "lng", limit: number): number | null {
  const v = raw[field];
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > limit) {
    throw new PlacesFailure("BAD_REQUEST", `place.${field}는 ${-limit}~${limit} 사이 숫자여야 합니다`);
  }
  return v;
}

/** 계약 PlaceInput 검증 + 정리 (앞뒤 공백 제거, 빈 값 → null·빈 배열). 형식·길이가 맞지 않으면 BAD_REQUEST */
export function parsePlaceInput(raw: unknown): PlaceInput {
  if (!isObject(raw)) throw new PlacesFailure("BAD_REQUEST", "place 객체가 필요합니다");
  const name = raw.place_name;
  if (typeof name !== "string" || name.trim() === "") throw new PlacesFailure("BAD_REQUEST", "place.place_name이 필요합니다");
  const placeName = name.trim();
  if (charLength(placeName) > SAVE_LIMITS.placeName) {
    throw new PlacesFailure("BAD_REQUEST", `place.place_name은 ${SAVE_LIMITS.placeName}자 이하여야 합니다`);
  }
  const lat = optionalCoord(raw, "lat", 90);
  const lng = optionalCoord(raw, "lng", 180);
  if ((lat === null) !== (lng === null)) throw new PlacesFailure("BAD_REQUEST", "place.lat·lng는 둘 다 있거나 둘 다 없어야 합니다");

  let menu: string[] = [];
  const rawMenu = raw.recommended_menu;
  if (rawMenu !== undefined && rawMenu !== null) {
    if (!Array.isArray(rawMenu) || rawMenu.some((m) => typeof m !== "string")) {
      throw new PlacesFailure("BAD_REQUEST", "place.recommended_menu는 문자열 배열이어야 합니다");
    }
    menu = (rawMenu as string[]).map((m) => m.trim()).filter((m) => m !== "");
    if (menu.length > SAVE_LIMITS.menuItems || menu.some((m) => charLength(m) > SAVE_LIMITS.menuItem)) {
      throw new PlacesFailure("BAD_REQUEST", `place.recommended_menu는 ${SAVE_LIMITS.menuItems}개×${SAVE_LIMITS.menuItem}자 이하여야 합니다`);
    }
  }
  return {
    place_name: placeName,
    address: optionalText(raw, "address", SAVE_LIMITS.address),
    category: optionalText(raw, "category", SAVE_LIMITS.category),
    recommended_menu: menu,
    mood: optionalText(raw, "mood", SAVE_LIMITS.mood),
    lat,
    lng,
  };
}

/** 지도 링크 (save와 같은 규칙: URL 상한을 넘으면 주소 없이 이름만으로) */
export function placeMapLinks(p: PlaceInput): MapLinks {
  const links = buildMapLinks(p.place_name, p.address, p.lat, p.lng);
  if (links.naver_map_url.length > SAVE_LIMITS.url || links.kakao_map_url.length > SAVE_LIMITS.url) {
    return buildMapLinks(p.place_name, null, p.lat, p.lng);
  }
  return links;
}

// ---------------------------------------------------------------- RPC 응답

const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** rpc 응답(places 행, 단일 객체 또는 1행 배열) → SavedPlace. 모양이 다르면 null */
export function rowToSavedPlace(body: unknown): SavedPlace | null {
  const row = Array.isArray(body) ? body[0] : body;
  if (!isObject(row)) return null;
  const r = row;
  if (typeof r.id !== "string" || typeof r.post_id !== "string" || typeof r.place_name !== "string") return null;
  if (typeof r.position !== "number" || typeof r.naver_map_url !== "string" || typeof r.kakao_map_url !== "string") return null;
  let lat = numOrNull(r.lat);
  let lng = numOrNull(r.lng);
  if (lat === null || lng === null) lat = lng = null;
  return {
    id: r.id,
    post_id: r.post_id,
    position: r.position,
    place_name: r.place_name,
    address: strOrNull(r.address),
    category: strOrNull(r.category),
    recommended_menu: Array.isArray(r.recommended_menu) ? r.recommended_menu.filter((m): m is string => typeof m === "string") : [],
    mood: strOrNull(r.mood),
    lat,
    lng,
    naver_map_url: r.naver_map_url,
    kakao_map_url: r.kakao_map_url,
    origin: r.origin === "ai" || r.origin === "naver" ? r.origin : "user",
    created_at: strOrNull(r.created_at) ?? "",
    updated_at: strOrNull(r.updated_at) ?? "",
  };
}

/**
 * 사용자 토큰이 잘못됐다는 오류 코드: GoTrue 코드(INVALID_TOKEN_CODES) + PostgREST JWT 오류
 * (PGRST301 JWT 형식·서명 오류, PGRST302 Bearer 없음, PGRST303 만료 등 클레임 검증 실패).
 */
const USER_TOKEN_ERROR_CODES: ReadonlySet<string> = new Set([...INVALID_TOKEN_CODES, "PGRST301", "PGRST302", "PGRST303"]);

/**
 * PostgREST 오류 → 계약 코드. 마이그레이션의 예외: 없음·남의 것 = errcode P0002 / message NOT_FOUND,
 * 20개 초과 = message LIMIT_EXCEEDED, 입력 형식 = 22023 (핸들러가 먼저 막으므로 여기 오면 버그).
 */
export function rpcErrorCode(status: number, bodyText: string): PlacesErrorCode {
  let code: unknown;
  let errorCode: unknown;
  let message: unknown;
  try {
    const b = JSON.parse(bodyText) as { code?: unknown; error_code?: unknown; message?: unknown };
    code = b?.code;
    errorCode = b?.error_code;
    message = b?.message;
  } catch {
    // 본문이 JSON이 아님 → 상태로만 판단
  }
  if (message === "LIMIT_EXCEEDED") return "LIMIT_EXCEEDED";
  if (code === "P0002" || message === "NOT_FOUND") return "NOT_FOUND";
  // 사용자 토큰 문제일 때만 AUTH_REQUIRED. 그 밖의 401·403(게이트웨이 "Invalid API key" = 서버 anon 키 문제)은 503
  if ((status === 401 || status === 403) && [code, errorCode].some((c) => typeof c === "string" && USER_TOKEN_ERROR_CODES.has(c))) {
    return "AUTH_REQUIRED";
  }
  if (code === "22023" || code === "22P02" || code === "22003") return "BAD_REQUEST";
  return "SERVICE_UNAVAILABLE";
}

const RPC_MESSAGES: Record<PlacesErrorCode, string> = {
  BAD_REQUEST: "장소 정보 형식이 올바르지 않습니다",
  AUTH_REQUIRED: "로그인이 필요합니다",
  NOT_FOUND: "게시물이나 장소를 찾을 수 없습니다",
  LIMIT_EXCEEDED: "게시물 하나에 장소는 20개까지 저장할 수 있어요",
  RATE_LIMITED: "",
  SEARCH_FAILED: "",
  CONFIG_MISSING: "",
  SERVICE_UNAVAILABLE: "잠시 후 다시 시도해 주세요",
  NOT_A_LIST: "",
  LIST_UNAVAILABLE: "",
  NAVER_FAILED: "",
  NAVER_LIST_UNAVAILABLE: NAVER_UNAVAILABLE_MESSAGE,
};

async function callPlaceRpc(ctx: SupabaseCtx, fn: "add_place" | "update_place", body: Record<string, unknown>): Promise<SavedPlace> {
  const secrets = [ctx.token, ctx.anonKey];
  let res: Response;
  try {
    res = await ctx.fetch(`${ctx.url}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: authHeaders(ctx, { "Content-Type": "application/json", Accept: "application/json" }),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
  } catch (e) {
    throw new PlacesFailure("SERVICE_UNAVAILABLE", RPC_MESSAGES.SERVICE_UNAVAILABLE, `${fn} 호출 실패 (${errorName(e)}): ${safeDetail(e, secrets)}`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const code = rpcErrorCode(res.status, text);
    throw new PlacesFailure(code, RPC_MESSAGES[code], `${fn} HTTP ${res.status}: ${redact(text, secrets)}`);
  }
  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch (e) {
    throw new PlacesFailure("SERVICE_UNAVAILABLE", RPC_MESSAGES.SERVICE_UNAVAILABLE, `${fn} 응답 JSON 파싱 실패: ${safeDetail(e, secrets)}`);
  }
  const place = rowToSavedPlace(parsed);
  if (!place) throw new PlacesFailure("SERVICE_UNAVAILABLE", RPC_MESSAGES.SERVICE_UNAVAILABLE, `${fn} 응답 모양이 다름`);
  return place;
}

// ---------------------------------------------------------------- 검색 한도

export interface SearchQuotaItem {
  kind: "hour" | "day";
  /** 어느 한도인지 (안내 문구용). 기본 search */
  scope?: QuotaScope;
  key: string;
  limit: number;
  ttlSeconds: number;
  retryAfterSeconds: number;
}

type QuotaScope = "search" | "course" | "parking" | "naver";

/** 사용자 검색 카운터 (KST 고정 창, 하루 → 시간 순). 한도 0 이하는 뺀다 */
export function searchQuotaPlan(userId: string, limits: SearchLimits, now: Date, prefix = SEARCH_QUOTA_PREFIX, scope: QuotaScope = "search"): SearchQuotaItem[] {
  const w = kstWindows(now);
  const subject = `${prefix}${userId}`;
  const plan: SearchQuotaItem[] = [
    { kind: "day", scope, key: `${subject}:d:${w.dayId}`, limit: limits.perDay, ttlSeconds: 2 * 86400, retryAfterSeconds: w.untilNextDay },
    { kind: "hour", scope, key: `${subject}:h:${w.hourId}`, limit: limits.perHour, ttlSeconds: 2 * 3600, retryAfterSeconds: w.untilNextHour },
  ];
  return plan.filter((p) => p.limit > 0);
}

/** course 카운터: course 전용(하루 → 시간) 다음에 search 공통 버킷(하루 → 시간). 한 번에 모두 쓰거나 하나도 안 쓴다 */
export function courseQuotaPlan(userId: string, courseLimits: SearchLimits, searchLimits: SearchLimits, now: Date): SearchQuotaItem[] {
  return [
    ...searchQuotaPlan(userId, courseLimits, now, COURSE_QUOTA_PREFIX, "course"),
    ...searchQuotaPlan(userId, searchLimits, now),
  ];
}

export function searchLimitMessage(kind: "hour" | "day", retryAfterSeconds: number, scope: QuotaScope = "search"): string {
  const what = scope === "course" ? "코스 짜기" : scope === "parking" ? "주차장 찾기" : scope === "naver" ? "리스트 가져오기" : "검색";
  return kind === "hour"
    ? `${what}가 너무 많아요. ${Math.max(1, Math.ceil(retryAfterSeconds / 60))}분 뒤에 다시 시도해 주세요`
    : `오늘 ${what} 한도를 다 썼어요. 내일 다시 시도해 주세요`;
}

/** 한도 1 사용. 저장소 오류면 허용(fail-open, 로그만) — analyze와 같은 정책 */
async function consumeSearchQuota(store: AnalyzeStore, plan: SearchQuotaItem[], log: (l: string) => void): Promise<void> {
  if (plan.length === 0) return;
  let hit: number;
  try {
    hit = await store.consumeQuota(plan.map(({ key, limit, ttlSeconds }) => ({ key, limit, ttlSeconds })));
  } catch (e) {
    log(`[places] quota=error detail=${JSON.stringify(safeDetail(e))}`);
    return;
  }
  const item = hit > 0 ? plan[hit - 1] : undefined;
  if (!item) return;
  log(`[places] quota=exceeded scope=${item.scope ?? "search"} limit=${item.kind}`);
  throw new PlacesFailure("RATE_LIMITED", searchLimitMessage(item.kind, item.retryAfterSeconds, item.scope), undefined, {
    "Retry-After": String(item.retryAfterSeconds),
  });
}

/** search·nearby 공통 한도 (같은 버킷, 1회 = 1회). 저장소가 없으면 한도 없음 */
async function consumeUserQuota(deps: PlacesDeps, userId: string, log: (l: string) => void): Promise<void> {
  if (!deps.store) return;
  const now = (deps.now ?? (() => new Date()))();
  const v = await readSettings(deps.settings);
  await consumeSearchQuota(deps.store, searchQuotaPlan(userId, applySearchSettings(deps.searchLimits ?? DEFAULT_SEARCH_LIMITS, v, "search"), now), log);
}

/** course 한도: course 전용 + search 공통 버킷을 함께 1씩 쓴다 */
async function consumeCourseQuota(deps: PlacesDeps, userId: string, log: (l: string) => void): Promise<void> {
  if (!deps.store) return;
  const now = (deps.now ?? (() => new Date()))();
  const v = await readSettings(deps.settings);
  const plan = courseQuotaPlan(
    userId,
    applySearchSettings(deps.courseLimits ?? DEFAULT_COURSE_LIMITS, v, "course"),
    applySearchSettings(deps.searchLimits ?? DEFAULT_SEARCH_LIMITS, v, "search"),
    now,
  );
  await consumeSearchQuota(deps.store, plan, log);
}

/** parking 한도: 전용 버킷만 1 쓴다 (search·nearby·course와 따로) */
async function consumeParkingQuota(deps: PlacesDeps, userId: string, log: (l: string) => void): Promise<void> {
  if (!deps.store) return;
  const now = (deps.now ?? (() => new Date()))();
  await consumeSearchQuota(deps.store, searchQuotaPlan(userId, deps.parkingLimits ?? DEFAULT_PARKING_LIMITS, now, PARKING_QUOTA_PREFIX, "parking"), log);
}

// ---------------------------------------------------------------- 핸들러

export async function handlePlaces(req: Request, deps: PlacesDeps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  const log = deps.log ?? ((line: string) => console.log(line));
  const secrets = [deps.supabaseAnonKey, deps.kakaoRestApiKey, deps.anthropicApiKey];
  try {
    return await runPlaces(req, deps, log, secrets);
  } catch (e) {
    const f = e instanceof PlacesFailure
      ? e
      : new PlacesFailure("SERVICE_UNAVAILABLE", RPC_MESSAGES.SERVICE_UNAVAILABLE, safeDetail(e, secrets));
    const detailPart = f.detail ? ` detail=${JSON.stringify(redact(f.detail, secrets))}` : "";
    log(`[places] error=${f.code} message=${oneLine(f.message)}${detailPart}`);
    return json({ ok: false, error: { code: f.code, message: f.message } }, PLACES_ERROR_STATUS[f.code], f.headers);
  }
}

async function runPlaces(req: Request, deps: PlacesDeps, log: (l: string) => void, secrets: Array<string | undefined>): Promise<Response> {
  if (req.method !== "POST") throw new PlacesFailure("BAD_REQUEST", `POST만 지원합니다 (받은 메서드: ${req.method})`);

  // 0. 요청 본문을 먼저 읽는다. naver-list-status만 로그인 없이 받고, 나머지 액션의 본문 오류는 사용자 확인 뒤에 낸다 (예전 오류 순서 유지)
  let body: unknown;
  let text: string | null = null;
  let bodyError: PlacesFailure | null = null;
  try {
    text = await readBodyText(req, PLACES_BODY_MAX_BYTES);
    body = text === null ? null : JSON.parse(text);
  } catch {
    bodyError = new PlacesFailure("BAD_REQUEST", "요청 body가 올바른 JSON이 아닙니다");
  }
  if (!bodyError && text === null) bodyError = new PlacesFailure("BAD_REQUEST", "요청 body가 너무 큽니다");
  if (!bodyError && !isObject(body)) bodyError = new PlacesFailure("BAD_REQUEST", "요청 body는 객체여야 합니다");
  if (!bodyError && isObject(body) && body.action === "naver-list-status") return await naverListStatus(deps, log);

  // 1. 사용자 확인 (사용자 토큰이 아니면 AUTH_REQUIRED)
  const supabaseUrl = normalizeSupabaseUrl(deps.supabaseUrl);
  const anonKey = deps.supabaseAnonKey;
  if (!supabaseUrl || !anonKey) throw new PlacesFailure("CONFIG_MISSING", "서버 설정이 없습니다", "SUPABASE_URL 또는 SUPABASE_ANON_KEY 없음");
  const candidate = userTokenCandidate(req.headers.get("authorization"));
  if (!candidate) throw new PlacesFailure("AUTH_REQUIRED", "로그인이 필요합니다");
  secrets.push(candidate.token);
  const v = await verifyUser(candidate, { supabaseUrl, anonKey, fetch: deps.fetch, timeoutMs: AUTH_TIMEOUT_MS, jwks: deps.jwks, nowMs: () => (deps.now?.() ?? new Date()).getTime() });
  if (v.status === "invalid") throw new PlacesFailure("AUTH_REQUIRED", "로그인 세션이 만료되었거나 올바르지 않습니다", v.detail ? `${v.message}: ${v.detail}` : v.message);
  if (v.status === "unavailable") {
    // 서버 설정·auth 장애를 사용자 탓(401)으로 돌리지 않는다 (analyze의 AUTH_INVALID 규칙과 같은 이유)
    throw new PlacesFailure("SERVICE_UNAVAILABLE", RPC_MESSAGES.SERVICE_UNAVAILABLE, v.detail ? `${v.message}: ${v.detail}` : v.message);
  }
  const userId = v.userId;
  const ctx: SupabaseCtx = { url: supabaseUrl, anonKey, token: candidate.token, fetch: deps.fetch };

  // 2. 요청 본문 (0에서 읽은 것)
  if (bodyError) throw bodyError;
  if (!isObject(body)) throw new PlacesFailure("BAD_REQUEST", "요청 body는 객체여야 합니다");
  const action = body.action;
  log(`[places] action=${typeof action === "string" ? JSON.stringify(truncate(action, 20)) : "null"} user=${userId}`);

  switch (action) {
    case "search":
      return await search(body, deps, log, userId);
    case "add": {
      if (!isUuid(body.postId)) throw new PlacesFailure("BAD_REQUEST", "postId(uuid)가 필요합니다");
      const place = parsePlaceInput(body.place);
      const links = placeMapLinks(place);
      const saved = await callPlaceRpc(ctx, "add_place", {
        p_post_id: body.postId,
        p_place: place,
        p_naver_map_url: links.naver_map_url,
        p_kakao_map_url: links.kakao_map_url,
      });
      log(`[places] added place=${saved.id} post=${saved.post_id} position=${saved.position}`);
      return json({ ok: true, place: saved }, 200);
    }
    case "update": {
      if (!isUuid(body.placeId)) throw new PlacesFailure("BAD_REQUEST", "placeId(uuid)가 필요합니다");
      const place = parsePlaceInput(body.place);
      const links = placeMapLinks(place);
      const saved = await callPlaceRpc(ctx, "update_place", {
        p_place_id: body.placeId,
        p_place: place,
        p_naver_map_url: links.naver_map_url,
        p_kakao_map_url: links.kakao_map_url,
      });
      log(`[places] updated place=${saved.id}`);
      return json({ ok: true, place: saved }, 200);
    }
    case "nearby":
      return await nearby(body, deps, log, userId, ctx);
    case "course":
      return await course(body, deps, log, userId, ctx);
    case "parking":
      return await parking(body, deps, log, userId);
    case "naver-list-preview":
    case "naver-list-import":
      return await naverList(action, body, deps, log, userId, ctx, secrets);
    default:
      throw new PlacesFailure("BAD_REQUEST", "action은 search·add·update·nearby·course·parking·naver-list-preview·naver-list-import·naver-list-status 중 하나여야 합니다");
  }
}

async function search(body: Record<string, unknown>, deps: PlacesDeps, log: (l: string) => void, userId: string): Promise<Response> {
  const raw = body.query;
  const query = typeof raw === "string" ? raw.trim() : "";
  if (query === "" || charLength(query) > QUERY_MAX) throw new PlacesFailure("BAD_REQUEST", `query는 1~${QUERY_MAX}자여야 합니다`);
  log(`[places] query=${JSON.stringify(truncate(query, LOG_TEXT_MAX))}`);
  const apiKey = deps.kakaoRestApiKey;
  if (!apiKey) throw new PlacesFailure("CONFIG_MISSING", "서버 설정이 없습니다", "KAKAO_REST_API_KEY 없음");

  await consumeUserQuota(deps, userId, log);

  let docs: unknown[];
  try {
    docs = await searchKeyword(query, { apiKey, fetch: deps.fetch, size: SEARCH_RESULTS_MAX, timeoutMs: KAKAO_SEARCH_TIMEOUT_MS });
  } catch (e) {
    const detail = e instanceof KakaoError ? `${e.message}${e.detail ? `: ${e.detail}` : ""}` : safeDetail(e, [apiKey]);
    throw new PlacesFailure("SEARCH_FAILED", "장소 검색에 실패했어요. 잠시 후 다시 시도해 주세요", detail);
  }
  const results = docs.map(toSearchResult).filter((r): r is SearchResult => r !== null).slice(0, SEARCH_RESULTS_MAX);
  log(`[places] results=${results.length}`);
  return json({ ok: true, results }, 200);
}

// ---------------------------------------------------------------- nearby

/** nearby 사각형 조회 상한 (한 사용자의 1km 사각형 안 장소 수. 넘으면 일부만 보고 고른다) */
export const NEARBY_BOX_ROWS_MAX = 1000;
const PLACE_ROW_COLUMNS = "id,post_id,place_name,address,category,lat,lng";

/** 사용자 토큰으로 PostgREST GET → 행 배열. 오류는 add/update RPC와 같은 규칙(rpcErrorCode) */
async function restSelect(ctx: SupabaseCtx, what: string, params: URLSearchParams, table: "places" | "posts" = "places"): Promise<unknown[]> {
  const secrets = [ctx.token, ctx.anonKey];
  let res: Response;
  try {
    res = await ctx.fetch(`${ctx.url}/rest/v1/${table}?${params}`, {
      method: "GET",
      headers: authHeaders(ctx, { Accept: "application/json" }),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
  } catch (e) {
    throw new PlacesFailure("SERVICE_UNAVAILABLE", RPC_MESSAGES.SERVICE_UNAVAILABLE, `${what} 호출 실패 (${errorName(e)}): ${safeDetail(e, secrets)}`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const code = rpcErrorCode(res.status, text);
    // 조회에서 NOT_FOUND·LIMIT_EXCEEDED가 나올 일은 없다. 입력 형식 오류(22P02 등)도 핸들러가 먼저 막으므로 서버 문제로 본다
    const mapped: PlacesErrorCode = code === "AUTH_REQUIRED" ? "AUTH_REQUIRED" : "SERVICE_UNAVAILABLE";
    throw new PlacesFailure(mapped, RPC_MESSAGES[mapped], `${what} HTTP ${res.status}: ${redact(text, secrets)}`);
  }
  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch (e) {
    throw new PlacesFailure("SERVICE_UNAVAILABLE", RPC_MESSAGES.SERVICE_UNAVAILABLE, `${what} 응답 JSON 파싱 실패: ${safeDetail(e, secrets)}`);
  }
  if (!Array.isArray(parsed)) throw new PlacesFailure("SERVICE_UNAVAILABLE", RPC_MESSAGES.SERVICE_UNAVAILABLE, `${what} 응답이 배열이 아님`);
  return parsed;
}

const rows = (raw: unknown[]): PlaceRow[] => raw.map(toPlaceRow).filter((r): r is PlaceRow => r !== null);

type KakaoOutcome = { ok: true; items: NearbySuggestion[] } | { ok: false; detail: string };

async function nearbyKakao(code: KakaoCategoryCode, center: NearbyCenter, apiKey: string, fetch: FetchLike): Promise<KakaoOutcome> {
  try {
    const docs = await searchCategory(code, center, { apiKey, fetch, timeoutMs: KAKAO_SEARCH_TIMEOUT_MS });
    const items = docs
      .map((d) => toNearbySuggestion(d, (lat, lng) => haversineMeters(center.lat, center.lng, lat, lng)))
      .filter((s): s is NearbySuggestion => s !== null);
    return { ok: true, items };
  } catch (e) {
    const detail = e instanceof KakaoError ? `${e.message}${e.detail ? `: ${e.detail}` : ""}` : safeDetail(e, [apiKey]);
    return { ok: false, detail: redact(`${code} ${detail}`, [apiKey]) };
  }
}

async function nearby(body: Record<string, unknown>, deps: PlacesDeps, log: (l: string) => void, userId: string, ctx: SupabaseCtx): Promise<Response> {
  const placeId = body.placeId;
  if (!isUuid(placeId)) throw new PlacesFailure("BAD_REQUEST", "placeId(uuid)가 필요합니다");
  await consumeUserQuota(deps, userId, log);

  // 1. 기준 장소 (RLS + user_id 조건: 남의 것은 없는 것과 같이 404)
  const centerRaw = await restSelect(ctx, "nearby center", new URLSearchParams({
    select: PLACE_ROW_COLUMNS,
    id: `eq.${placeId}`,
    user_id: `eq.${userId}`,
    limit: "1",
  }));
  const centerRow = rows(centerRaw)[0];
  if (!centerRow) {
    if (centerRaw.length > 0) throw new PlacesFailure("SERVICE_UNAVAILABLE", RPC_MESSAGES.SERVICE_UNAVAILABLE, "nearby center 응답 모양이 다름");
    throw new PlacesFailure("NOT_FOUND", "장소를 찾을 수 없습니다");
  }
  if (centerRow.lat === null || centerRow.lng === null) throw new PlacesFailure("BAD_REQUEST", "이 장소에는 좌표가 없어 주변을 찾을 수 없어요 (좌표 없음)");
  const center: NearbyCenter = { id: centerRow.id, post_id: centerRow.post_id, place_name: centerRow.place_name, lat: centerRow.lat, lng: centerRow.lng };

  // 2. 저장한 근처 장소(사각형) · 같은 게시물 장소 이름 · 카카오 음식점·카페를 병렬로
  const box = boundingBox(center.lat, center.lng, NEARBY_SAVED_RADIUS_M);
  const boxParams = new URLSearchParams({ select: PLACE_ROW_COLUMNS, user_id: `eq.${userId}` });
  boxParams.append("id", `neq.${center.id}`);
  boxParams.append("post_id", `neq.${center.post_id}`);
  boxParams.append("lat", `gte.${box.minLat}`);
  boxParams.append("lat", `lte.${box.maxLat}`);
  boxParams.append("lng", `gte.${box.minLng}`);
  boxParams.append("lng", `lte.${box.maxLng}`);
  boxParams.append("limit", String(NEARBY_BOX_ROWS_MAX));
  const siblingParams = new URLSearchParams({ select: "place_name", user_id: `eq.${userId}`, post_id: `eq.${center.post_id}` });

  const apiKey = deps.kakaoRestApiKey;
  const kakaoMissing: KakaoOutcome = { ok: false, detail: "KAKAO_REST_API_KEY 없음" };
  const [boxRaw, siblingRaw, food, cafe] = await Promise.all([
    restSelect(ctx, "nearby saved", boxParams),
    restSelect(ctx, "nearby siblings", siblingParams),
    apiKey ? nearbyKakao("FD6", center, apiKey, deps.fetch) : Promise.resolve(kakaoMissing),
    apiKey ? nearbyKakao("CE7", center, apiKey, deps.fetch) : Promise.resolve(kakaoMissing),
  ]);

  const saved = pickNearbySaved(rows(boxRaw), center);
  // 추천 제외는 saved 상위 5곳이 아니라 사각형 안 저장 장소 전체 이름으로 한다 (6번째부터 다시 '담기'로 나오지 않게)
  const placeNames = (raw: unknown[]): string[] =>
    raw
      .map((r) => (r && typeof r === "object" ? (r as Record<string, unknown>).place_name : null))
      .filter((n): n is string => typeof n === "string");
  const excludeNames = [center.place_name, ...placeNames(boxRaw), ...placeNames(siblingRaw)];
  const suggestions = mergeSuggestions(food.ok ? food.items : [], cafe.ok ? cafe.items : [], excludeNames);

  const kakaoState = food.ok && cafe.ok ? "ok" : food.ok || cafe.ok ? "partial" : "fail";
  const failDetail = [food, cafe].filter((o): o is { ok: false; detail: string } => !o.ok).map((o) => o.detail).join(" / ");
  log(
    `[places] nearby place=${center.id} saved=${saved.length} suggestions=${suggestions.length} kakao=${kakaoState}` +
      (failDetail ? ` detail=${JSON.stringify(truncate(redact(failDetail, [apiKey, ctx.token, ctx.anonKey]), LOG_TEXT_MAX))}` : ""),
  );
  return json({ ok: true, center: { place_name: center.place_name, lat: center.lat, lng: center.lng }, saved, suggestions }, 200);
}

// ---------------------------------------------------------------- course

export interface CourseRequest {
  placeIds: string[];
  slots: CourseSlot[];
  transport: Transport;
  taste: string | null;
  anchor: CourseAnchor | null;
}

/** course 요청 본문 검증 → 후보 id·칸·이동수단. anchor가 있으면 후보 0곳과 slots 생략을 허용한다 */
export function parseCourseRequest(body: Record<string, unknown>): CourseRequest {
  const parsedAnchor = parseAnchor(body.anchor);
  if (!parsedAnchor.ok) throw new PlacesFailure("BAD_REQUEST", parsedAnchor.message);
  const anchor = parsedAnchor.value;
  const ids = body.placeIds ?? (anchor ? [] : undefined);
  const min = anchor ? 0 : 1;
  if (!Array.isArray(ids) || ids.length < min || ids.length > COURSE_CANDIDATES_MAX || !ids.every(isUuid)) {
    throw new PlacesFailure("BAD_REQUEST", `placeIds는 ${min}~${COURSE_CANDIDATES_MAX}개의 uuid 배열이어야 합니다`);
  }
  const rawSlots = body.slots ?? (anchor ? DEFAULT_ANCHOR_SLOTS : undefined);
  const slots = Array.isArray(rawSlots) ? normalizeSlots(rawSlots) : [];
  if (!Array.isArray(rawSlots) || slots.length === 0 || slots.length !== rawSlots.length) {
    throw new PlacesFailure("BAD_REQUEST", "slots는 lunch·sight·cafe·dinner 중 1~4개(중복 없이)여야 합니다");
  }
  const transport = body.transport;
  if (typeof transport !== "string" || !(TRANSPORTS as readonly string[]).includes(transport)) {
    throw new PlacesFailure("BAD_REQUEST", "transport는 walk·transit·car 중 하나여야 합니다");
  }
  const taste = normalizeTaste(body.taste);
  if (!taste.ok) throw new PlacesFailure("BAD_REQUEST", taste.message);
  return { placeIds: [...new Set(ids as string[])], slots, transport: transport as Transport, taste: taste.taste, anchor };
}

type FillOutcome = { ok: true; results: SearchResult[] } | { ok: false; detail: string };

const isBarDoc = (doc: unknown): boolean => isObject(doc) && [doc.category_name, doc.place_name].some((v) => typeof v === "string" && BAR_WORDS.test(v));

/** 카카오 documents → 칸에 넣을 수 있는 결과. 술집은 식사 칸에 넣지 않는다 (카테고리 전체와 이름을 본다) */
function slotResults(slot: CourseSlot, docs: readonly unknown[]): SearchResult[] {
  const usable = SLOT_KIND[slot] === "meal" ? docs.filter((d) => !isBarDoc(d)) : docs;
  return usable.map(toSearchResult).filter((r): r is SearchResult => r !== null);
}

/** 빈 칸 하나의 카카오 후보: 코드 순서대로 시도해 결과가 있는 첫 코드 (실패는 detail만 남기고 다음 코드) */
async function fillCandidates(slot: CourseSlot, anchor: LatLng, radiusM: number, apiKey: string, fetch: FetchLike): Promise<FillOutcome> {
  const details: string[] = [];
  for (const code of SLOT_FILL_CODES[slot]) {
    try {
      const docs = await searchCategory(code, anchor, { apiKey, fetch, timeoutMs: KAKAO_SEARCH_TIMEOUT_MS }, radiusM);
      const results = slotResults(slot, docs);
      if (results.length > 0) return { ok: true, results };
    } catch (e) {
      const detail = e instanceof KakaoError ? `${e.message}${e.detail ? `: ${e.detail}` : ""}` : safeDetail(e, [apiKey]);
      details.push(redact(`${code} ${detail}`, [apiKey]));
    }
  }
  return details.length > 0 ? { ok: false, detail: details.join(" / ") } : { ok: true, results: [] };
}

type FillDraft = LatLng & { place_name: string };

/** i번째 빈 칸에 results 중 하나를 고른다 (앞뒤 채운 칸 기준, 후보·코스 장소 이름은 뺀다). 고르면 true */
function pickInto(
  drafts: ReadonlyArray<FillDraft | null>, i: number, results: readonly SearchResult[], fallback: LatLng | null,
  excludeNames: readonly string[], put: (i: number, r: SearchResult) => void,
): boolean {
  const isDraft = (d: FillDraft | null): d is FillDraft => d !== null;
  const before = drafts.slice(0, i).filter(isDraft);
  const after = drafts.slice(i + 1).filter(isDraft);
  const anchor = fillAnchor(drafts, i, fallback) as LatLng;
  const r = pickFill(results, before, after, anchor, [...excludeNames, ...before.map((d) => d.place_name), ...after.map((d) => d.place_name)]);
  if (!r) return false;
  put(i, r);
  return true;
}

/**
 * 차로 다니는 코스의 빈 칸 채우기 (설계 4-5). 저장 장소에 이웃한 빈 칸(앞뒤에 채운 칸이 있음)만 첫 카테고리를 CAR_FIRST_RADIUS_M(1km) 안에서 찾고,
 * 기준점이 후보 중심점인 칸(채운 칸이 하나도 없음)은 1km 단계를 건너뛴다(그 칸에 1km로 걸어서 묶을 이웃이 없다).
 * 고를 곳이 없는 칸은 widenRadiusM(5km)으로 넓혀 카테고리 순서대로 다시 찾는다. 넓히는 검색은 칸 순서로 상한 안에서만 한다.
 * 카카오 호출은 코스당 COURSE_FILL_CALLS_MAX번, 합쳐 KAKAO_SEARCH_TIMEOUT_MS 안이다. 실패한 카테고리는 다시 부르지 않는다.
 */
async function fillCar(
  drafts: ReadonlyArray<FillDraft | null>, slots: readonly CourseSlot[], fallback: LatLng | null, excludeNames: readonly string[],
  put: (i: number, r: SearchResult) => void, apiKey: string, fetch: FetchLike, widenRadiusM: number,
): Promise<{ failDetails: string[]; calls: number }> {
  const startedMs = Date.now();
  const failed = new Set<KakaoCategoryCode>();
  const failDetails: string[] = [];
  let calls = 0;
  const empty = () => drafts.map((d, i) => (d ? -1 : i)).filter((i) => i >= 0);

  const round = async (jobs: Array<{ i: number; code: KakaoCategoryCode }>, radiusM: number, timeoutMs: number) => {
    const picked = jobs.slice(0, COURSE_FILL_CALLS_MAX - calls);
    calls += picked.length;
    const outcomes = await Promise.all(picked.map(async ({ i, code }) => {
      const anchor = fillAnchor(drafts, i, fallback) as LatLng;
      try {
        return slotResults(slots[i], await searchCategory(code, anchor, { apiKey, fetch, timeoutMs }, radiusM));
      } catch (e) {
        failed.add(code);
        const detail = e instanceof KakaoError ? `${e.message}${e.detail ? `: ${e.detail}` : ""}` : safeDetail(e, [apiKey]);
        failDetails.push(redact(`${code} ${detail}`, [apiKey]));
        return null;
      }
    }));
    // 고르기는 칸 순서대로 (앞서 채운 곳을 이웃·제외에 반영)
    picked.forEach(({ i }, k) => {
      const results = outcomes[k];
      if (results && drafts[i] === null) pickInto(drafts, i, results, fallback, excludeNames, put);
    });
  };

  const hasNeighbor = (i: number) => {
    const { prev, next } = neighbors(drafts, i);
    return prev !== null || next !== null;
  };
  const nearJobs = empty().filter(hasNeighbor).map((i) => ({ i, code: SLOT_FILL_CODES[slots[i]][0] }));
  if (nearJobs.length > 0) await round(nearJobs, CAR_FIRST_RADIUS_M, KAKAO_SEARCH_TIMEOUT_MS);
  const maxCodes = Math.max(...slots.map((s) => SLOT_FILL_CODES[s].length));
  for (let k = 0; k < maxCodes; k++) {
    const left = KAKAO_SEARCH_TIMEOUT_MS - (Date.now() - startedMs);
    if (calls >= COURSE_FILL_CALLS_MAX || left < WIDEN_MIN_MS) break;
    const jobs = empty()
      .map((i) => ({ i, code: SLOT_FILL_CODES[slots[i]][k] }))
      .filter((j): j is { i: number; code: KakaoCategoryCode } => j.code !== undefined && !failed.has(j.code));
    if (jobs.length > 0) await round(jobs, widenRadiusM, left);
  }
  return { failDetails, calls };
}

/** 후보 (본인 장소만, RLS + user_id 조건). 남의 id·없는 id는 조용히 빠진다 */
async function ownPlaces(ctx: SupabaseCtx, userId: string, ids: readonly string[], limit: number): Promise<PlaceRow[]> {
  const raw = await restSelect(ctx, "course candidates", new URLSearchParams({
    select: PLACE_ROW_COLUMNS,
    id: `in.(${ids.join(",")})`,
    user_id: `eq.${userId}`,
    limit: String(limit),
  }));
  return rows(raw);
}

const withCoords = (list: readonly PlaceRow[]): CourseCandidate[] =>
  list
    .filter((r): r is PlaceRow & { lat: number; lng: number } => r.lat !== null && r.lng !== null)
    .map((r) => ({ id: r.id, place_name: r.place_name, address: r.address, category: r.category, lat: r.lat, lng: r.lng }));

interface TasteApplied {
  pool: CourseCandidate[];
  preferred: ReadonlySet<string>;
  taste: CourseTaste;
}

/** 취향 문장 (있을 때만 Claude Haiku. 실패·한도면 취향 없이) */
async function tasteOf(sentence: string | null, candidates: CourseCandidate[], deps: PlacesDeps, log: (l: string) => void, userId: string): Promise<TasteApplied> {
  let pool = candidates;
  let preferred: ReadonlySet<string> = new Set();
  const taste: CourseTaste = { applied: false, reason: "none", summary: null };
  if (sentence) {
    const now = (deps.now ?? (() => new Date()))();
    const startedMs = Date.now();
    const t = await applyTaste(userId, sentence, candidates, {
      apiKey: deps.anthropicApiKey, fetch: deps.fetch, store: deps.store,
      limits: applyTasteSettings(deps.tasteLimits ?? DEFAULT_TASTE_LIMITS, await readSettings(deps.settings)), now,
    });
    // Claude 토큰을 관리자 비용 화면(analyze_events)에 남긴다. 기록 실패는 로그만 (코스 응답은 막지 않는다)
    const usage = t.usage;
    if (usage && deps.store?.insertEvent) {
      try {
        await deps.store.insertEvent(tasteEventRow(userId, usage, Date.now() - startedMs));
      } catch (e) {
        log(`[places] taste_event=error detail=${JSON.stringify(safeDetail(e))}`);
      }
    }
    if (t.applied) {
      pool = withoutAvoided(candidates, t.result.avoid);
      preferred = t.result.preferred;
      taste.applied = true;
      taste.reason = null;
      taste.summary = t.result.summary;
      log(`[places] taste=applied preferred=${t.result.preferred.size} avoid=${t.result.avoid.size} in_tokens=${t.usage.inputTokens} out_tokens=${t.usage.outputTokens}`);
    } else {
      taste.reason = t.reason;
      log(`[places] taste=${t.reason}` + (t.detail ? ` detail=${JSON.stringify(truncate(redact(t.detail, [deps.anthropicApiKey]), LOG_TEXT_MAX))}` : ""));
    }
  }
  return { pool, preferred, taste };
}

const linksOf = (d: { place_name: string; address: string | null; category: string | null; lat: number; lng: number }): MapLinks =>
  placeMapLinks({ place_name: d.place_name, address: d.address, category: d.category, recommended_menu: [], mood: null, lat: d.lat, lng: d.lng });

type CodeOutcome = { ok: true; docs: unknown[] } | { ok: false; detail: string };

/** 약속 장소 주변 카테고리 검색 한 번 (정확도순) */
async function aroundDocs(code: KakaoCategoryCode, anchor: LatLng, radiusM: number, apiKey: string, fetch: FetchLike, timeoutMs: number): Promise<CodeOutcome> {
  try {
    return { ok: true, docs: await searchCategory(code, anchor, { apiKey, fetch, timeoutMs }, radiusM, "accuracy") };
  } catch (e) {
    const detail = e instanceof KakaoError ? `${e.message}${e.detail ? `: ${e.detail}` : ""}` : safeDetail(e, [apiKey]);
    return { ok: false, detail: redact(`${code} ${detail}`, [apiKey]) };
  }
}

/** 남은 시간이 이보다 짧으면 넓혀서 다시 찾지 않는다 */
const WIDEN_MIN_MS = 300;

/** 약속 장소(anchor)를 한 칸에 놓고 주변으로 채운 코스 (설계 4-4). anchor의 값은 저장하거나 로그로 남기지 않는다 */
async function courseAround(
  req: CourseRequest, anchor: CourseAnchor, deps: PlacesDeps, log: (l: string) => void, userId: string, ctx: SupabaseCtx,
): Promise<Response> {
  const rule = TRANSPORT_RULES[req.transport];
  const ids = [...new Set([...req.placeIds.map((id) => id.toLowerCase()), ...(anchor.place_id ? [anchor.place_id] : [])])];
  const own = ids.length > 0 ? await ownPlaces(ctx, userId, ids, COURSE_CANDIDATES_MAX + 1) : [];
  const ownAnchor = anchor.place_id === null ? undefined : own.find((r) => r.id.toLowerCase() === anchor.place_id);
  const others = own.filter((r) => r !== ownAnchor);
  const target: CourseAnchor = { ...anchor, category: anchor.category ?? ownAnchor?.category ?? null };
  const candidates = withCoords(others);

  const { pool, preferred, taste } = candidates.length > 0
    ? await tasteOf(req.taste, candidates, deps, log, userId)
    : { pool: candidates, preferred: new Set<string>(), taste: { applied: false, reason: req.taste ? "off" : "none", summary: null } as CourseTaste };

  const pools: Record<StopKind, AroundPlace[]> = { meal: [], cafe: [], sight: [] };
  const input: AroundInput = {
    anchor: target, anchorPlaceId: ownAnchor?.id ?? null, slots: req.slots, saved: pool, preferred, pools,
    legMaxM: rule.legMaxM, radiusM: rule.fillRadiusM, walkGroupM: walkGroupFor(req.transport),
  };
  let plan = planAround(input);

  // 카카오: 저장 장소로 채우지 못한 종류만 찾고, 모자란 종류는 이동수단 상한까지 한 번 넓힌다. 두 번을 합쳐 3초 안에 끝낸다
  const apiKey = deps.kakaoRestApiKey;
  const savedNames = others.map((r) => r.place_name);
  const failDetails: string[] = [];
  const failed = new Set<KakaoCategoryCode>();
  let calls = 0;
  const startedMs = Date.now();
  const look = async (kinds: readonly StopKind[], radiusM: number, timeoutMs: number, key: string) => {
    const jobs = kinds.flatMap((kind) => KIND_CODES[kind].map((code) => ({ kind, code }))).filter((j) => !failed.has(j.code));
    calls += jobs.length;
    const outcomes = await Promise.all(jobs.map((j) => aroundDocs(j.code, target, radiusM, key, deps.fetch, timeoutMs)));
    outcomes.forEach((o, i) => {
      const { kind, code } = jobs[i];
      if (o.ok) pools[kind] = dedupe([...pools[kind], ...usablePlaces(o.docs, kind, target, savedNames, rule.legMaxM)]);
      else {
        failed.add(code);
        failDetails.push(o.detail);
      }
    });
    plan = planAround(input);
  };
  if (apiKey && plan.weak.length > 0) {
    await look(plan.weak, rule.fillRadiusM, KAKAO_SEARCH_TIMEOUT_MS, apiKey);
    const left = KAKAO_SEARCH_TIMEOUT_MS - (Date.now() - startedMs);
    if (plan.weak.length > 0 && left >= WIDEN_MIN_MS) await look(plan.weak, rule.legMaxM, left, apiKey);
  }

  const filled = plan.stops.filter((s): s is AroundStop => s !== null);
  const missing = plan.slots.filter((_, i) => plan.stops[i] === null);
  const { legs, total } = legDistances(filled);
  const stops: CourseStop[] = filled.map((s, i) => ({ ...s, ...linksOf(s), leg_distance_m: legs[i] }));
  const alternatives: Partial<Record<CourseSlot, CourseStop[]>> = {};
  for (const [slot, list] of Object.entries(alternativesOf(plan, input)) as Array<[CourseSlot, AroundStop[]]>) {
    const i = plan.slots.indexOf(slot);
    const prev = plan.stops.slice(0, i).filter((s): s is AroundStop => s !== null).pop();
    alternatives[slot] = list.map((s) => ({ ...s, ...linksOf(s), leg_distance_m: prev ? Math.round(haversineMeters(prev.lat, prev.lng, s.lat, s.lng)) : null }));
  }
  const kakaoState = !apiKey ? "off" : failDetails.length > 0 ? (failed.size === calls ? "fail" : "partial") : "ok";
  log(
    `[places] course anchor=${ownAnchor ? "saved" : "suggested"} candidates=${candidates.length} slots=${plan.slots.join(",")} transport=${req.transport} ` +
      `saved=${stops.filter((s) => s.source === "saved").length} suggested=${stops.filter((s) => s.source === "suggested").length} ` +
      `missing=${missing.length} kakao=${kakaoState} kakao_calls=${calls}` +
      (failDetails.length ? ` detail=${JSON.stringify(truncate(redact(failDetails.join(" / "), [apiKey, ctx.token, ctx.anonKey]), LOG_TEXT_MAX))}` : ""),
  );
  return json({ ok: true, course: { transport: req.transport, stops, missing, total_distance_m: total, taste, anchor_slot: plan.anchorSlot, alternatives } }, 200);
}

async function course(body: Record<string, unknown>, deps: PlacesDeps, log: (l: string) => void, userId: string, ctx: SupabaseCtx): Promise<Response> {
  const req = parseCourseRequest(body);
  await consumeCourseQuota(deps, userId, log);
  if (req.anchor) return await courseAround(req, req.anchor, deps, log, userId, ctx);
  const rule = TRANSPORT_RULES[req.transport];

  // 1. 후보 (본인 장소만)
  const candidates = withCoords(await ownPlaces(ctx, userId, req.placeIds, COURSE_CANDIDATES_MAX));
  if (candidates.length === 0) {
    throw new PlacesFailure("BAD_REQUEST", "지도 위치가 있는 저장 장소가 없어 코스를 짤 수 없어요 (좌표 없음)");
  }

  // 2. 취향 문장
  const { pool, preferred, taste } = await tasteOf(req.taste, candidates, deps, log, userId);

  // 3. 저장 장소 배치
  const walkGroupM = walkGroupFor(req.transport);
  const arranged = arrangeSaved(pool, req.slots, rule.legMaxM, preferred, null, { walkGroupM });
  type Draft = Omit<CourseStop, "leg_distance_m" | "naver_map_url" | "kakao_map_url">;
  const drafts: Array<Draft | null> = arranged.map((c, i) =>
    c ? { slot: req.slots[i], source: "saved", place_id: c.id, place_name: c.place_name, address: c.address, category: c.category, lat: c.lat, lng: c.lng } : null
  );

  // 4. 빈 칸 채우기: 카카오 후보는 저장 장소 배치 기준점으로 병렬 조회, 고르기는 앞에서부터 (앞서 채운 곳을 이웃·제외에 반영)
  const apiKey = deps.kakaoRestApiKey;
  const fallback = centroid(candidates);
  const emptyIdx = drafts.map((d, i) => (d ? -1 : i)).filter((i) => i >= 0);
  const fetched = new Map<number, FillOutcome>();
  const excludeNames = candidates.map((c) => c.place_name);
  const failDetails: string[] = [];
  let kakaoCalls = 0;
  if (apiKey && emptyIdx.length > 0 && walkGroupM !== null) {
    // 차: 이미 채운 장소 근처(걸어서 묶일 거리)를 먼저 보고, 쓸 곳이 없는 칸만 넓힌다 (설계 4-5)
    const put = (i: number, r: SearchResult) => {
      drafts[i] = { slot: req.slots[i], source: "suggested", place_id: null, place_name: r.place_name, address: r.address, category: r.category, lat: r.lat, lng: r.lng };
    };
    const r = await fillCar(drafts, req.slots, fallback, excludeNames, put, apiKey, deps.fetch, rule.fillRadiusM);
    failDetails.push(...r.failDetails);
    kakaoCalls = r.calls;
  } else if (apiKey && emptyIdx.length > 0) {
    const outcomes = await Promise.all(emptyIdx.map((i) => {
      const anchor = fillAnchor(drafts, i, fallback) as LatLng;
      return fillCandidates(req.slots[i], anchor, rule.fillRadiusM, apiKey, deps.fetch);
    }));
    emptyIdx.forEach((i, k) => fetched.set(i, outcomes[k]));
  }
  for (const i of emptyIdx) {
    const outcome = fetched.get(i);
    if (!outcome) continue;
    if (!outcome.ok) {
      failDetails.push(outcome.detail);
      continue;
    }
    const isDraft = (d: Draft | null): d is Draft => d !== null;
    const before = drafts.slice(0, i).filter(isDraft);
    const after = drafts.slice(i + 1).filter(isDraft);
    const anchor = fillAnchor(drafts, i, fallback) as LatLng;
    const taken = [...before, ...after].map((d) => d.place_name);
    const r = pickFill(outcome.results, before, after, anchor, [...excludeNames, ...taken]);
    if (r) drafts[i] = { slot: req.slots[i], source: "suggested", place_id: null, place_name: r.place_name, address: r.address, category: r.category, lat: r.lat, lng: r.lng };
  }

  // 5. 거리·지도 링크
  const filled = drafts.filter((d): d is Draft => d !== null);
  const missing = req.slots.filter((_, i) => drafts[i] === null);
  const { legs, total } = legDistances(filled);
  const stops: CourseStop[] = filled.map((d, i) => ({
    ...d,
    ...linksOf(d),
    leg_distance_m: legs[i],
  }));
  const kakaoState = !apiKey ? "off" : failDetails.length === 0 ? "ok" : "partial";
  log(
    `[places] course candidates=${candidates.length} slots=${req.slots.join(",")} transport=${req.transport} ` +
      `saved=${stops.filter((s) => s.source === "saved").length} suggested=${stops.filter((s) => s.source === "suggested").length} ` +
      `missing=${missing.length} total_m=${total} kakao=${kakaoState}${apiKey && walkGroupM !== null ? ` kakao_calls=${kakaoCalls}` : ""}` +
      (failDetails.length ? ` detail=${JSON.stringify(truncate(redact(failDetails.join(" / "), [apiKey, ctx.token, ctx.anonKey]), LOG_TEXT_MAX))}` : ""),
  );
  return json({ ok: true, course: { transport: req.transport, stops, missing, total_distance_m: total, taste } }, 200);
}

// ---------------------------------------------------------------- parking

type PointKakao = { ok: true; docs: unknown[] } | { ok: false; detail: string };
type PointTable = { ok: true; rows: ParkingLotRow[] } | { ok: false; detail: string };

/**
 * 장소 근처 주차장 (계약 "주차장 — parking action"). 좌표마다 카카오 PK6(500m, 거리순 15개)와 표(parking_lots)를 함께 읽어
 * best·cheaper를 고른다. 카카오·표 어느 쪽이 실패해도 남은 것으로 200. 좌표는 로그로 남기지 않는다.
 */
async function parking(body: Record<string, unknown>, deps: PlacesDeps, log: (l: string) => void, userId: string): Promise<Response> {
  const parsed = parseParkingPoints(body.points);
  if (!parsed.ok) throw new PlacesFailure("BAD_REQUEST", parsed.message);
  await consumeParkingQuota(deps, userId, log);
  const apiKey = deps.kakaoRestApiKey;
  const source = deps.parkingSource ?? null;

  const kakaoOf = async (p: ParkingPoint): Promise<PointKakao> => {
    if (!apiKey) return { ok: false, detail: "off" };
    try {
      return { ok: true, docs: await searchCategory("PK6", p, { apiKey, fetch: deps.fetch, timeoutMs: KAKAO_SEARCH_TIMEOUT_MS, size: PARKING_KAKAO_SIZE }, PARKING_RADIUS_M) };
    } catch (e) {
      const detail = e instanceof KakaoError ? `${e.message}${e.detail ? `: ${e.detail}` : ""}` : safeDetail(e, [apiKey]);
      return { ok: false, detail: redact(detail, [apiKey]) };
    }
  };
  const tableOf = async (p: ParkingPoint): Promise<PointTable> => {
    if (!source) return { ok: false, detail: "off" };
    try {
      const raw = await source.near(boundingBox(p.lat, p.lng, PARKING_RADIUS_M + 100));
      return { ok: true, rows: raw.map(toParkingLotRow).filter((r): r is ParkingLotRow => r !== null) };
    } catch (e) {
      // 메시지에 좌표가 들어가지 않게 이름과 HTTP 상태만
      return { ok: false, detail: `${errorName(e)} ${e instanceof Error ? truncate(e.message.replace(/[0-9]+\.[0-9]+/g, "#"), 80) : ""}` };
    }
  };

  const results = await Promise.all(parsed.points.map((p) => Promise.all([kakaoOf(p), tableOf(p)])));
  const spots = results.map(([k, t], i) => pickParking(parkingCandidates(parsed.points[i], k.ok ? k.docs : [], t.ok ? t.rows : [])));

  const state = (list: Array<{ ok: boolean; detail?: string }>) =>
    list.every((x) => x.ok) ? "ok" : list.every((x) => !x.ok && x.detail === "off") ? "off" : list.some((x) => x.ok) ? "partial" : "fail";
  const kakaoList = results.map(([k]) => k);
  const tableList = results.map(([, t]) => t);
  const fails = [...kakaoList, ...tableList].filter((x): x is { ok: false; detail: string } => !x.ok && x.detail !== "off").map((x) => x.detail);
  log(
    `[places] parking points=${parsed.points.length} best=${spots.filter((s) => s.best).length} priced=${spots.filter((s) => s.best?.fee).length} ` +
      `cheaper=${spots.filter((s) => s.cheaper).length} kakao=${state(kakaoList)} table=${state(tableList)}` +
      (fails.length ? ` detail=${JSON.stringify(truncate(redact(fails.join(" / "), [apiKey]), LOG_TEXT_MAX))}` : ""),
  );
  return json({ ok: true, spots }, 200);
}

// ---------------------------------------------------------------- 네이버 지도 리스트 가져오기

export interface NaverPreviewBody {
  ok: true;
  list: { name: string; total: number; importable: number; already_saved: number; skipped: number };
}

/** naver-list-status 응답 (다른 액션처럼 ok: true) */
export interface NaverStatusBody {
  ok: true;
  enabled: boolean;
}

export interface NaverImportBody {
  ok: true;
  /** 새 리스트인데 저장한 곳이 없으면 null (게시물을 만들지 않는다) */
  postId: string | null;
  added: number;
  already_saved: number;
  skipped: number;
  truncated: number;
}

/** 이미 저장한 장소를 읽는 쪽수 (PostgREST 최대 1,000행 × 10쪽). 넘으면 앞부분만 보고, 나머지 중복은 import_naver_list가 거른다 */
export const NAVER_SAVED_PAGE_ROWS = 1000;
export const NAVER_SAVED_PAGES_MAX = 10;

const NAVER_MESSAGES: Record<Exclude<NaverFailCode, "FORMAT_CHANGED">, string> = {
  NOT_A_LIST: "리스트 공유 링크만 가져올 수 있어요",
  LIST_UNAVAILABLE: "리스트를 열 수 없어요. 네이버 지도에서 전체 공개로 바꿨는지 확인해 주세요",
  NAVER_FAILED: "네이버 지도에서 리스트를 읽지 못했어요. 잠시 후 다시 시도해 주세요",
};

/**
 * naver-list-status (계약 "네이버 지도 리스트 가져오기"). 로그인 없이(apikey만) 받는다. 네이버를 부르지 않고 스위치와 자동 차단만 본다.
 * 차단 여부는 인스턴스 메모리에 30초 기억한다 (DB 읽기만 하므로 호출 한도는 두지 않는다).
 */
async function naverListStatus(deps: PlacesDeps, log: (l: string) => void): Promise<Response> {
  const now = (deps.now ?? (() => new Date()))();
  const a = await naverAvailability(deps, now, log, { cached: true });
  log(`[places] action="naver-list-status" enabled=${a.enabled}${a.enabled ? "" : ` reason=${a.reason}`}`);
  return json({ ok: true, enabled: a.enabled }, 200);
}

/** 회원당 naver_list 게시물 상한 (import_naver_list가 확인한다). 넘으면 SQLSTATE NAVER_LIST_LIMIT_SQLSTATE */
export const NAVER_LIST_POSTS_MAX = 50;
export const NAVER_LIST_LIMIT_SQLSTATE = "NLLIM";
export const NAVER_LIST_LIMIT_MESSAGE = "가져온 리스트가 너무 많아요. 안 쓰는 리스트를 지운 뒤 다시 해 주세요";

/** 네이버 리스트 한도: 전용 버킷만 1 쓴다 (미리보기·가져오기 합산, 다른 액션과 따로) */
async function consumeNaverQuota(deps: PlacesDeps, userId: string, log: (l: string) => void): Promise<void> {
  if (!deps.store) return;
  const now = (deps.now ?? (() => new Date()))();
  await consumeSearchQuota(deps.store, searchQuotaPlan(userId, deps.naverLimits ?? DEFAULT_NAVER_LIMITS, now, NAVER_QUOTA_PREFIX, "naver"), log);
}

/** 내 장소 중 중복 판정에 필요한 열 (RLS + user_id 조건). complete=false면 상한까지만 읽었다 */
async function readSavedRefs(ctx: SupabaseCtx, userId: string): Promise<{ refs: SavedRef[]; complete: boolean }> {
  const refs: SavedRef[] = [];
  for (let page = 0; page < NAVER_SAVED_PAGES_MAX; page++) {
    const raw = await restSelect(ctx, "naver saved", new URLSearchParams({
      select: "post_id,naver_place_id,place_name,lat,lng",
      user_id: `eq.${userId}`,
      order: "id",
      limit: String(NAVER_SAVED_PAGE_ROWS),
      offset: String(page * NAVER_SAVED_PAGE_ROWS),
    }));
    for (const r of raw) {
      if (!isObject(r) || typeof r.place_name !== "string") continue;
      let lat = numOrNull(r.lat);
      let lng = numOrNull(r.lng);
      if (lat === null || lng === null) lat = lng = null;
      refs.push({ post_id: strOrNull(r.post_id), naver_place_id: strOrNull(r.naver_place_id), place_name: r.place_name, lat, lng });
    }
    if (raw.length < NAVER_SAVED_PAGE_ROWS) return { refs, complete: true };
  }
  return { refs, complete: false };
}

/** 이 리스트를 전에 가져온 게시물 id (없으면 null) */
async function findListPost(ctx: SupabaseCtx, userId: string, shareId: string): Promise<string | null> {
  const raw = await restSelect(ctx, "naver post", new URLSearchParams({
    select: "id",
    user_id: `eq.${userId}`,
    post_key: `eq.${listPostKey(shareId)}`,
    limit: "1",
  }), "posts");
  const row = raw[0];
  return isObject(row) && typeof row.id === "string" ? row.id : null;
}

interface ImportRpcResult {
  post_id: string | null;
  added: number;
  already_saved: number;
  truncated: number;
}

const count = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);

/** import_naver_list 응답 → 결과. 모양이 다르면 null. post_id는 저장한 곳이 없는 새 리스트면 null */
export function parseImportResult(body: unknown): ImportRpcResult | null {
  const row = Array.isArray(body) ? body[0] : body;
  if (!isObject(row) || !(row.post_id === null || isUuid(row.post_id))) return null;
  const added = count(row.added);
  const already = count(row.already_saved);
  const truncated = count(row.truncated);
  if (added === null || already === null || truncated === null) return null;
  // 게시물 없이 저장했다는 응답은 모양이 다르다
  if (row.post_id === null && added > 0) return null;
  return { post_id: row.post_id as string | null, added, already_saved: already, truncated };
}

/** PostgREST 오류 본문의 SQLSTATE (없으면 null) */
function errorSqlState(bodyText: string): string | null {
  try {
    const b = JSON.parse(bodyText) as { code?: unknown };
    return typeof b?.code === "string" ? b.code : null;
  } catch {
    return null;
  }
}

async function callImportRpc(ctx: SupabaseCtx, body: Record<string, unknown>): Promise<ImportRpcResult> {
  const secrets = [ctx.token, ctx.anonKey];
  let res: Response;
  try {
    res = await ctx.fetch(`${ctx.url}/rest/v1/rpc/import_naver_list`, {
      method: "POST",
      headers: authHeaders(ctx, { "Content-Type": "application/json", Accept: "application/json" }),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
  } catch (e) {
    throw new PlacesFailure("SERVICE_UNAVAILABLE", RPC_MESSAGES.SERVICE_UNAVAILABLE, `import_naver_list 호출 실패 (${errorName(e)}): ${safeDetail(e, secrets)}`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    // 회원당 리스트 상한 (고유 SQLSTATE)
    if (errorSqlState(text) === NAVER_LIST_LIMIT_SQLSTATE) {
      throw new PlacesFailure("LIMIT_EXCEEDED", NAVER_LIST_LIMIT_MESSAGE, `import_naver_list HTTP ${res.status}: naver_list 게시물 ${NAVER_LIST_POSTS_MAX}개`);
    }
    const code = rpcErrorCode(res.status, text);
    // 22023(입력 형식)은 핸들러가 같은 상한으로 먼저 거르므로 버그다. 없음 오류는 이 RPC에 없다
    const mapped: PlacesErrorCode = code === "AUTH_REQUIRED" || code === "BAD_REQUEST" ? code : "SERVICE_UNAVAILABLE";
    throw new PlacesFailure(mapped, RPC_MESSAGES[mapped], `import_naver_list HTTP ${res.status}: ${redact(text, secrets)}`);
  }
  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch (e) {
    throw new PlacesFailure("SERVICE_UNAVAILABLE", RPC_MESSAGES.SERVICE_UNAVAILABLE, `import_naver_list 응답 JSON 파싱 실패: ${safeDetail(e, secrets)}`);
  }
  const result = parseImportResult(parsed);
  if (!result) throw new PlacesFailure("SERVICE_UNAVAILABLE", RPC_MESSAGES.SERVICE_UNAVAILABLE, "import_naver_list 응답 모양이 다름");
  return result;
}

/**
 * naver-list-preview·naver-list-import (계약 "네이버 지도 리스트 가져오기"). 링크 형식 검증(BAD_REQUEST, 한도 안 씀) → 한도 → 네이버 호출(합쳐 8초)
 * → 내 장소와 비교 → (가져오기) 증거 기록 → import_naver_list. 로그에는 수만 남긴다 (링크·공유 ID·리스트 주인·장소 이름 없음).
 */
async function naverList(
  action: "naver-list-preview" | "naver-list-import", body: Record<string, unknown>, deps: PlacesDeps, log: (l: string) => void,
  userId: string, ctx: SupabaseCtx, secrets: Array<string | undefined>,
): Promise<Response> {
  const link = parseNaverListLink(body.url);
  if (!link) throw new PlacesFailure("BAD_REQUEST", "url은 naver.me 또는 map.naver.com 리스트 링크(500자 이하)여야 합니다");
  if (link.kind === "short") secrets.push(link.code);
  else secrets.push(link.shareId);
  // 스위치·자동 차단: 네이버를 부르지 않고 한도도 쓰지 않는다
  const now = (deps.now ?? (() => new Date()))();
  const avail = await naverAvailability(deps, now, log);
  if (!avail.enabled) throw new PlacesFailure("NAVER_LIST_UNAVAILABLE", NAVER_UNAVAILABLE_MESSAGE, `naver_list ${avail.reason}`);
  await consumeNaverQuota(deps, userId, log);

  // 내 장소는 네이버 호출과 함께 읽는다 (네이버가 실패하면 결과를 버린다)
  const savedP = readSavedRefs(ctx, userId);
  savedP.catch(() => {});
  const signal = AbortSignal.timeout(NAVER_TIMEOUT_MS);
  let shareId: string;
  let list: ParsedNaverList;
  let fillLog: string;
  let postP: Promise<string | null> | null = null;
  try {
    shareId = link.kind === "share" ? link.shareId : await resolveShortLink(link, deps.fetch, signal);
    secrets.push(shareId);
    postP = findListPost(ctx, userId, shareId);
    postP.catch(() => {});
    // 형식 검사(fail-closed) → 좌표만 빠진 곳은 카카오 키워드 검색으로 보충 (상한 20곳·3초)
    const read = await readNaverList(shareId, { fetch: deps.fetch, signal, kakaoApiKey: deps.kakaoRestApiKey });
    list = read.list;
    fillLog = describeFill(read.fill, read.gaps);
  } catch (e) {
    if (!(e instanceof NaverListError)) throw e;
    // 네이버 쪽 장애·형식 변경만 센다 (10분 안에 서로 다른 회원 3명이면 6시간 자동 차단, 한 회원은 한 창에서 한 번).
    // 링크·비공개(본문 없는 403 포함) 같은 사용자 쪽 오류는 세지 않는다
    if (e.outage) await noteNaverOutage(deps.store, now, log, userId);
    if (e.code === "FORMAT_CHANGED") throw new PlacesFailure("NAVER_LIST_UNAVAILABLE", NAVER_UNAVAILABLE_MESSAGE, `format_changed ${e.detail}`);
    throw new PlacesFailure(e.code, NAVER_MESSAGES[e.code], e.detail);
  }
  const [saved, postId] = await Promise.all([savedP, postP]);
  const postPlaceCount = postId ? saved.refs.filter((r) => r.post_id === postId).length : 0;
  const plan = planImport(list.items, saved.refs, postPlaceCount);
  const skipped = list.skipped + plan.duplicates;
  const counts = `total=${list.total} skipped=${skipped} ${fillLog} saved_rows=${saved.refs.length}${saved.complete ? "" : "+"}`;

  if (action === "naver-list-preview") {
    log(`[places] naver preview link=${link.kind} ${counts} importable=${plan.toImport.length} already=${plan.alreadySaved} truncated=${plan.truncated}`);
    return json({
      ok: true,
      list: { name: list.name, total: list.total, importable: plan.toImport.length, already_saved: plan.alreadySaved, skipped },
    }, 200);
  }

  const places = plan.toImport.map(importPlaceInput);
  // 새로 저장할 곳이 없으면 RPC를 부르지 않는다 (장소 없는 게시물을 만들지 않는다). 전에 가져온 게시물이 있으면 그 게시물
  if (places.length === 0) {
    log(`[places] naver import link=${link.kind} ${counts} sent=0 added=0 already=${plan.alreadySaved} truncated=${plan.truncated} post=${postId ?? "none"}`);
    return json({ ok: true, postId, added: 0, already_saved: plan.alreadySaved, skipped, truncated: plan.truncated }, 200);
  }
  // 친구 겹침 증거는 저장보다 먼저 남긴다 (저장 직후의 비교가 증거를 찾을 수 있게). 실패해도 저장은 한다
  let evidence = "off";
  if (deps.naverEvidence && places.length > 0) {
    try {
      await deps.naverEvidence.add(shareId, places);
      evidence = "ok";
    } catch (e) {
      evidence = `error(${errorName(e)})`;
    }
  }
  const result = await callImportRpc(ctx, {
    p_share_id: shareId,
    p_name: list.name,
    p_source_url: listSourceUrl(shareId),
    p_places: places,
  });
  const alreadySaved = plan.alreadySaved + result.already_saved;
  const truncated = plan.truncated + result.truncated;
  log(
    `[places] naver import link=${link.kind} ${counts} sent=${places.length} added=${result.added} already=${alreadySaved} ` +
      `truncated=${truncated} evidence=${evidence} post=${result.post_id ?? "none"}`,
  );
  return json({ ok: true, postId: result.post_id, added: result.added, already_saved: alreadySaved, skipped, truncated }, 200);
}
