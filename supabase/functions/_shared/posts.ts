// posts·places 테이블 (마이그레이션 supabase/migrations/20261201100000_posts_places.sql) 조회·저장.
// PostgREST를 사용자 토큰으로 직접 호출한다 (RLS로 본인 행만).
import { readStoredDeadline } from "./endsOn.ts";
import { buildMapLinks } from "./maps.ts";
import { DEFAULT_TIMEOUT_MS, safeDetail, truncate } from "./types.ts";
import type { Place, Platform } from "./types.ts";
import { SaveStepError, authHeaders, supabaseFetch } from "./supabase.ts";
import type { SupabaseCtx } from "./supabase.ts";

export const LOOKUP_TIMEOUT_MS = 5_000;
export const RPC_TIMEOUT_MS = DEFAULT_TIMEOUT_MS;
export const THUMBNAIL_BUCKET = "thumbnails";

/**
 * save_analysis 입력 상한. 마이그레이션(20261201100000_posts_places.sql)의 검증과 같은 값이어야 한다.
 * 백엔드가 먼저 이 길이로 잘라 보내므로 DB 검증에 걸리면 버그다.
 */
export const SAVE_LIMITS = {
  caption: 6_000,
  places: 10,
  placeName: 200,
  address: 300,
  category: 50,
  mood: 100,
  menuItems: 20,
  menuItem: 100,
  url: 2_048,
} as const;

/**
 * 저장분 조회 select (DB 전용 id·user_id·is_public 등은 읽지 않음, position은 정렬 확인용).
 * ends_on·ends_reason은 마감일 마이그레이션(20261202130000) 이후 컬럼 → 함수보다 마이그레이션을 먼저 반영한다
 */
export const SAVED_POST_SELECT =
  "id,caption,thumbnail_path,thumbnail_source_url,places(position,place_name,address,category,recommended_menu,mood,lat,lng,naver_map_url,kakao_map_url,ends_on,ends_reason)";

export interface SavedPost {
  postId: string;
  caption: string;
  thumbnailPath: string | null;
  /** 원본 CDN 썸네일 (복사 실패 시 대체). 만료될 수 있음 */
  thumbnailSourceUrl: string | null;
  places: Place[];
}

export interface SaveResult {
  postId: string;
  existing: boolean;
}

/** 공개 버킷 객체 URL: {SUPABASE_URL}/storage/v1/object/public/thumbnails/{path} */
export function publicThumbnailUrl(supabaseUrl: string, path: string): string {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return `${supabaseUrl}/storage/v1/object/public/${THUMBNAIL_BUCKET}/${encoded}`;
}

/** 같은 post_key(= 캐시 키, 예: youtube:VIDEOID) 저장분 조회 URL (사용자 토큰 → RLS로 본인 것만) */
export function savedPostQueryUrl(supabaseUrl: string, postKey: string): string {
  return (
    `${supabaseUrl}/rest/v1/posts?select=${SAVED_POST_SELECT}` +
    `&post_key=eq.${encodeURIComponent(postKey)}&places.order=position.asc&limit=1`
  );
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function httpsOr(v: unknown, fallback: string): string {
  return typeof v === "string" && v.startsWith("https://") ? v : fallback;
}

/** places 행 → 응답 Place (position·id 등 DB 전용 필드 제외). place_name 없으면 null */
export function rowToPlace(row: unknown): Place | null {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const r = row as Record<string, unknown>;
  const placeName = str(r.place_name);
  if (placeName === null) return null;
  const address = str(r.address);
  let lat = num(r.lat);
  let lng = num(r.lng);
  if (lat === null || lng === null) lat = lng = null; // 둘 중 하나만 채우지 않음
  const menu = Array.isArray(r.recommended_menu)
    ? r.recommended_menu.filter((m): m is string => typeof m === "string" && m.trim() !== "")
    : [];
  const links = buildMapLinks(placeName, address, lat, lng);
  return {
    place_name: placeName,
    address,
    category: str(r.category),
    recommended_menu: menu,
    mood: str(r.mood),
    lat,
    lng,
    naver_map_url: httpsOr(r.naver_map_url, links.naver_map_url),
    kakao_map_url: httpsOr(r.kakao_map_url, links.kakao_map_url),
    ...readStoredDeadline(r),
  };
}

/** posts 행(+ places 임베드) → SavedPost. 모양이 다르면 null */
export function rowToSavedPost(row: unknown): SavedPost | null {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const r = row as Record<string, unknown>;
  if (typeof r.id !== "string" || r.id === "" || typeof r.caption !== "string") return null;
  const rows = Array.isArray(r.places) ? [...r.places] : [];
  // places.order로 정렬해 받지만, 혹시 몰라 position으로 한 번 더 (안정 정렬)
  rows.sort((a, b) => (num((a as { position?: unknown })?.position) ?? 0) - (num((b as { position?: unknown })?.position) ?? 0));
  return {
    postId: r.id,
    caption: r.caption,
    thumbnailPath: str(r.thumbnail_path),
    thumbnailSourceUrl: typeof r.thumbnail_source_url === "string" && r.thumbnail_source_url.startsWith("https://") ? r.thumbnail_source_url : null,
    places: rows.map(rowToPlace).filter((p): p is Place => p !== null),
  };
}

/** 같은 post_key 저장분. 없으면 null, 실패하면 SaveStepError("lookup") */
export async function findSavedPost(ctx: SupabaseCtx, postKey: string, timeoutMs = LOOKUP_TIMEOUT_MS): Promise<SavedPost | null> {
  const res = await supabaseFetch("lookup", "posts 조회", ctx, savedPostQueryUrl(ctx.url, postKey), {
    method: "GET",
    headers: authHeaders(ctx, { Accept: "application/json" }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  let body: unknown;
  try {
    body = await res.json();
  } catch (e) {
    throw new SaveStepError("lookup", "posts 조회 응답 JSON 파싱 실패", safeDetail(e, [ctx.token, ctx.anonKey]));
  }
  if (!Array.isArray(body)) throw new SaveStepError("lookup", "posts 조회 응답이 배열이 아님");
  if (body.length === 0) return null;
  const saved = rowToSavedPost(body[0]);
  if (!saved) throw new SaveStepError("lookup", "posts 조회 행 모양이 다름");
  return saved;
}

export interface SaveAnalysisArgs {
  /** 같은 게시물 판별 키 (guard.ts cacheKey) */
  postKey: string;
  sourceUrl: string;
  platform: Platform;
  caption: string;
  thumbnailPath: string | null;
  /** 원본 CDN 썸네일 URL (https만, 아니면 null로 보냄) */
  thumbnailSourceUrl: string | null;
  places: Place[];
}

const clip = (s: string | null, n: number): string | null => (s === null ? null : truncate(s, n));

/**
 * 장소 하나를 DB 상한(SAVE_LIMITS)에 맞게 자른다.
 * 지도 링크는 잘린 이름·주소로 다시 만든다(withMapLinks와 같은 규칙). 그래도 URL 상한을 넘으면(주소 덩어리가 아주 긴 경우)
 * 주소 없이 이름만으로 만든다 — 이름 200자는 인코딩해도 상한 안이다.
 */
export function clampPlaceForSave(p: Place): Place {
  const placeName = clip(p.place_name, SAVE_LIMITS.placeName);
  const address = clip(p.address, SAVE_LIMITS.address);
  let links = buildMapLinks(placeName ?? "", address, p.lat, p.lng);
  if (links.naver_map_url.length > SAVE_LIMITS.url || links.kakao_map_url.length > SAVE_LIMITS.url) {
    links = buildMapLinks(placeName ?? "", null, p.lat, p.lng);
  }
  return {
    ...p,
    place_name: placeName,
    address,
    category: clip(p.category, SAVE_LIMITS.category),
    mood: clip(p.mood, SAVE_LIMITS.mood),
    recommended_menu: p.recommended_menu.slice(0, SAVE_LIMITS.menuItems).map((m) => truncate(m, SAVE_LIMITS.menuItem)),
    naver_map_url: links.naver_map_url,
    kakao_map_url: links.kakao_map_url,
  };
}

/** rpc/save_analysis 요청 body (마이그레이션의 파라미터 이름 그대로). DB 상한에 맞게 자른다 */
export function saveAnalysisBody(a: SaveAnalysisArgs): Record<string, unknown> {
  const thumbSrc = a.thumbnailSourceUrl && a.thumbnailSourceUrl.startsWith("https://") && a.thumbnailSourceUrl.length <= SAVE_LIMITS.url
    ? a.thumbnailSourceUrl
    : null;
  return {
    p_post_key: a.postKey,
    p_source_url: a.sourceUrl,
    p_platform: a.platform,
    p_caption: truncate(a.caption, SAVE_LIMITS.caption),
    p_thumbnail_path: a.thumbnailPath,
    p_thumbnail_source_url: thumbSrc,
    p_places: a.places.filter((p) => p.place_name !== null).slice(0, SAVE_LIMITS.places).map(clampPlaceForSave),
  };
}

/** returns table → [{post_id, existing}] */
export function parseSaveResult(body: unknown): SaveResult | null {
  const row = Array.isArray(body) ? body[0] : body; // 혹시 단일 객체로 와도 받는다
  if (!row || typeof row !== "object") return null;
  const r = row as { post_id?: unknown; existing?: unknown };
  if (typeof r.post_id !== "string" || r.post_id === "" || typeof r.existing !== "boolean") return null;
  return { postId: r.post_id, existing: r.existing };
}

/** 게시물 + 장소를 한 트랜잭션으로 저장. 실패하면 SaveStepError("rpc") */
export async function saveAnalysis(ctx: SupabaseCtx, args: SaveAnalysisArgs, timeoutMs = RPC_TIMEOUT_MS): Promise<SaveResult> {
  const res = await supabaseFetch("rpc", "save_analysis", ctx, `${ctx.url}/rest/v1/rpc/save_analysis`, {
    method: "POST",
    headers: authHeaders(ctx, { "Content-Type": "application/json", Accept: "application/json" }),
    body: JSON.stringify(saveAnalysisBody(args)),
    signal: AbortSignal.timeout(timeoutMs),
  });
  let body: unknown;
  try {
    body = await res.json();
  } catch (e) {
    throw new SaveStepError("rpc", "save_analysis 응답 JSON 파싱 실패", safeDetail(e, [ctx.token, ctx.anonKey]));
  }
  const out = parseSaveResult(body);
  if (!out) throw new SaveStepError("rpc", "save_analysis 응답 모양이 다름");
  return out;
}
