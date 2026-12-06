/**
 * My Page: Supabase `posts`(+ `places`) 행 → 화면 모델 — 순수 함수 (Node 테스트용)
 * 스키마: supabase/migrations/20261201100000_posts_places.sql
 */
import { isSavedPlatform, PLATFORM_LABEL, safeHttpsUrl, toPlace, type Place, type SavedPlatform } from './analyzeClient.ts';
import { readPlaceDeadline, type EndsReason } from './placeDeadline.ts';

export const THUMBNAIL_BUCKET = 'thumbnails';

const POST_COLUMNS = 'id, source_url, source_platform, caption, thumbnail_path, thumbnail_source_url, created_at';
const PLACE_COLUMNS = 'id, position, place_name, address, category, recommended_menu, mood, lat, lng, naver_map_url, kakao_map_url';

/**
 * supabase-js select 문 (places 는 position 순으로 다시 정렬한다).
 * origin·updated_at 은 장소 편집 마이그레이션(20261202110000), visited_at·visit_note 는 가 봤어요 마이그레이션(20261202120000),
 * ends_on·ends_reason 은 마감일 마이그레이션(20261202160000), fade_from·later_at·drawer_on 은 서랍 마이그레이션(20261202210000) 이후 컬럼
 */
export const POSTS_SELECT = `${POST_COLUMNS}, places(${PLACE_COLUMNS}, origin, updated_at, visited_at, visit_note, ends_on, ends_reason, created_at, fade_from, later_at, drawer_on)`;

/** 서랍 마이그레이션 전 서버용 (fade_from·later_at·drawer_on 없음) */
export const POSTS_SELECT_NO_DRAWER = `${POST_COLUMNS}, places(${PLACE_COLUMNS}, origin, updated_at, visited_at, visit_note, ends_on, ends_reason)`;

/** 마감일 마이그레이션 전 서버용 (ends_on·ends_reason 없음) */
export const POSTS_SELECT_NO_DEADLINE = `${POST_COLUMNS}, places(${PLACE_COLUMNS}, origin, updated_at, visited_at, visit_note)`;

/** 가 봤어요 마이그레이션 전 서버용 (visited_at·visit_note 없음) */
export const POSTS_SELECT_NO_VISITS = `${POST_COLUMNS}, places(${PLACE_COLUMNS}, origin, updated_at)`;

/** 장소 편집 마이그레이션 전 서버용 (origin·updated_at·visited_at·visit_note 없음) */
export const POSTS_SELECT_LEGACY = `${POST_COLUMNS}, places(${PLACE_COLUMNS})`;

/** 새 문 → 옛 문 순서 */
const POSTS_SELECTS = [POSTS_SELECT, POSTS_SELECT_NO_DRAWER, POSTS_SELECT_NO_DEADLINE, POSTS_SELECT_NO_VISITS, POSTS_SELECT_LEGACY] as const;

/** 마이그레이션으로 늘어난 컬럼 (오류 메시지에서 찾는다) */
const OPTIONAL_COLUMNS = ['origin', 'updated_at', 'visited_at', 'visit_note', 'ends_on', 'ends_reason', 'fade_from', 'later_at', 'drawer_on'] as const;
const MISSING = /does not exist|could not find/i;

const columnPattern = (col: string) => new RegExp(`\\b${col}\\b`);

/** 오류 메시지에 이름이 나온 마이그레이션 컬럼 */
function mentionedColumns(error: unknown): string[] {
  if (!isObject(error) || typeof error.message !== 'string') return [];
  const message = error.message;
  return OPTIONAL_COLUMNS.filter((col) => columnPattern(col).test(message));
}

/** select 실패가 "컬럼 없음"(마이그레이션 전 서버) 때문인지. PostgreSQL 42703 = undefined_column */
export function isMissingColumnError(error: unknown): boolean {
  if (!isObject(error)) return false;
  if (error.code === '42703') return true;
  const message = typeof error.message === 'string' ? error.message : '';
  return mentionedColumns(error).length > 0 && MISSING.test(message);
}

type SelectResult = { data: unknown; error: { message: string; code?: string } | null };

/**
 * 새 select 문으로 조회하고, 컬럼이 없어 실패하면 더 적은 컬럼으로 다시 조회한다.
 * - 없다는 컬럼 이름이 메시지에 있으면 그 컬럼이 빠진 첫 문으로 (예: origin 이면 바로 LEGACY, visited_at 이면 NO_VISITS)
 * - 이름이 없으면 한 단계씩 (NO_DRAWER → NO_DEADLINE → NO_VISITS → LEGACY)
 * `run` 은 select 문을 받아 supabase-js 쿼리를 실행하는 함수 (테스트에서는 가짜).
 */
export async function selectPostsWithFallback(run: (select: string) => PromiseLike<SelectResult>): Promise<SelectResult> {
  let i = 0;
  for (;;) {
    const result = await run(POSTS_SELECTS[i]);
    if (!result.error || !isMissingColumnError(result.error)) return result;
    const missing = mentionedColumns(result.error);
    let next = i + 1;
    while (next < POSTS_SELECTS.length && missing.some((col) => columnPattern(col).test(POSTS_SELECTS[next]))) next += 1;
    if (next >= POSTS_SELECTS.length) return result;
    i = next;
  }
}

/** 'ai' = 분석으로 찾음, 'user' = 사용자가 추가·수정, 'naver' = 네이버 지도 리스트에서 가져옴 */
export type PlaceOrigin = 'ai' | 'user' | 'naver';

function isPlaceOrigin(v: unknown): v is PlaceOrigin {
  return v === 'ai' || v === 'user' || v === 'naver';
}

/** 저장된 장소 (편집용 id·출처 포함). id 가 없는 행은 편집 버튼을 숨긴다 */
export interface SavedPlace extends Place {
  id: string | null;
  /** 장소를 얻은 경로 (PlaceOrigin). 마이그레이션 전 서버면 null */
  origin: PlaceOrigin | null;
  updatedAt: string | null;
  /**
   * 다녀온 시각(ISO). null = 아직 안 감. 가 봤어요 마이그레이션 전 서버면 null.
   * toSavedPlace 는 항상 채운다 (선택 필드인 것은 테스트·다른 화면에서 만든 객체와의 호환 때문)
   */
  visitedAt?: string | null;
  /** 한 줄 기록. 없으면 null */
  visitNote?: string | null;
  /** 마감일 'YYYY-MM-DD' (팝업·기간 한정). 없거나 마이그레이션 전 서버면 null */
  endsOn?: string | null;
  endsReason?: EndsReason | null;
  /** 장소를 저장한 시각(ISO). 서랍 마이그레이션 전 서버용 조회에는 없다 */
  savedAt?: string | null;
  /** 시듦을 다시 센 시각(ISO). null 이면 저장 시각부터 센다 */
  fadeFrom?: string | null;
  /** 나중에 갈 곳으로 표시한 시각(ISO) */
  laterAt?: string | null;
  /** 서랍으로 내려갈 예정일 'YYYY-MM-DD' (한국 날짜). null = 예정 없음 */
  drawerOn?: string | null;
  /** 약속(코스·투표)에 들어가 시듦을 멈춘 정보. 앱이 drawer_holds 결과를 합쳐 넣는다 (drawer.ts) */
  hold?: { kind: string; until: string } | null;
  /** 약속을 조회하지 못해 hold 를 모른다. 이때는 서랍으로 내리지 않는다 */
  holdUnknown?: boolean;
}

/** places 행(또는 places 함수 응답의 place) → SavedPlace. 이름이 없으면 null */
export function toSavedPlace(raw: unknown): SavedPlace | null {
  const base = toPlace(raw);
  if (base === null || !isObject(raw)) return null;
  const deadline = readPlaceDeadline(raw);
  return {
    ...base,
    id: typeof raw.id === 'string' && raw.id !== '' ? raw.id : null,
    origin: isPlaceOrigin(raw.origin) ? raw.origin : null,
    updatedAt: typeof raw.updated_at === 'string' ? raw.updated_at : null,
    visitedAt: typeof raw.visited_at === 'string' && raw.visited_at !== '' ? raw.visited_at : null,
    visitNote: typeof raw.visit_note === 'string' && raw.visit_note.trim() !== '' ? raw.visit_note : null,
    endsOn: deadline?.endsOn ?? null,
    endsReason: deadline?.endsReason ?? null,
    savedAt: typeof raw.created_at === 'string' && raw.created_at !== '' ? raw.created_at : null,
    fadeFrom: typeof raw.fade_from === 'string' && raw.fade_from !== '' ? raw.fade_from : null,
    laterAt: typeof raw.later_at === 'string' && raw.later_at !== '' ? raw.later_at : null,
    drawerOn: typeof raw.drawer_on === 'string' && raw.drawer_on !== '' ? raw.drawer_on : null,
  };
}

export interface SavedPost {
  id: string;
  platform: SavedPlatform;
  /** 원본 영상 링크 (https 일 때만) */
  sourceUrl: string | null;
  caption: string;
  /** 썸네일 storage 경로 (삭제용). 없으면 null */
  thumbnailPath: string | null;
  /** Storage 공개 URL, 없으면 원본 CDN URL(thumbnail_source_url, 만료됐을 수 있음), 둘 다 없으면 null */
  thumbnailUrl: string | null;
  createdAt: string | null;
  places: SavedPlace[];
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * 버킷 경로 → 공개 URL `{SUPABASE_URL}/storage/v1/object/public/thumbnails/{path}`.
 * 빈 조각·`.`/`..`·역슬래시가 있으면 null. 각 조각은 encodeURIComponent.
 */
export function thumbnailPublicUrl(supabaseUrl: string | null | undefined, path: unknown): string | null {
  if (!supabaseUrl || typeof path !== 'string' || path === '') return null;
  if (path.includes('\\')) return null;
  const parts = path.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null;
  const base = supabaseUrl.replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) return null;
  return `${base}/storage/v1/object/public/${THUMBNAIL_BUCKET}/${parts.map(encodeURIComponent).join('/')}`;
}

function positionOf(v: unknown): number {
  return isObject(v) && typeof v.position === 'number' && Number.isFinite(v.position) ? v.position : Number.MAX_SAFE_INTEGER;
}

/** 행 하나 → SavedPost. id·플랫폼이 없으면 null (목록에서 뺌) */
export function toSavedPost(row: unknown, supabaseUrl: string | null | undefined): SavedPost | null {
  if (!isObject(row)) return null;
  if (typeof row.id !== 'string' || row.id === '') return null;
  if (!isSavedPlatform(row.source_platform)) return null;
  const thumbnailPath = typeof row.thumbnail_path === 'string' && row.thumbnail_path !== '' ? row.thumbnail_path : null;
  const rawPlaces = Array.isArray(row.places) ? [...row.places] : [];
  // 같은 position 이면 원래 순서 유지 (Array.prototype.sort 는 안정 정렬)
  rawPlaces.sort((a, b) => positionOf(a) - positionOf(b));
  return {
    id: row.id,
    platform: row.source_platform,
    sourceUrl: safeHttpsUrl(row.source_url),
    caption: typeof row.caption === 'string' ? row.caption : '',
    thumbnailPath,
    thumbnailUrl: thumbnailPublicUrl(supabaseUrl, thumbnailPath) ?? safeHttpsUrl(row.thumbnail_source_url),
    createdAt: typeof row.created_at === 'string' ? row.created_at : null,
    places: rawPlaces.map(toSavedPlace).filter((p): p is SavedPlace => p !== null),
  };
}

/** 행 목록 → 화면 목록 (최신순. 서버도 created_at desc 로 주지만 한 번 더 보장) */
export function toSavedPosts(rows: unknown, supabaseUrl: string | null | undefined): SavedPost[] {
  if (!Array.isArray(rows)) return [];
  const posts = rows.map((r) => toSavedPost(r, supabaseUrl)).filter((p): p is SavedPost => p !== null);
  return posts.sort((a, b) => timeOf(b.createdAt) - timeOf(a.createdAt));
}

function timeOf(iso: string | null): number {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : 0;
}

/** 캡션이 없는 게시물의 제목 (네이버 리스트는 caption 이 리스트 이름이라 보통 쓰이지 않는다) */
export function postHeading(platform: SavedPlatform): string {
  if (platform === 'friend') return '친구 초대에서 저장한 곳';
  if (platform === 'naver_list') return '네이버 지도 리스트';
  return `${PLATFORM_LABEL[platform]} 게시물`;
}

/** 원본 링크 버튼 글자. 네이버 리스트는 영상이 아니라 네이버 지도의 리스트를 연다 */
export function sourceLinkText(platform: SavedPlatform): { short: string; long: string } {
  if (platform === 'naver_list') return { short: '네이버 지도', long: '네이버 지도에서 리스트 열기' };
  return { short: '원본 영상', long: '원본 영상 열기' };
}

/** 저장 날짜 표시 `2026.12.01` (기기 시간대). 읽을 수 없으면 null */
export function formatSavedDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
}

/**
 * 직접 넣거나 고친 장소(origin 'user')의 표시. 저장한 뒤 바뀐 적이 없으면 추가한 장소다.
 * 바뀐 시각은 가 봤어요로도 바뀌어 고친 장소인지까지는 구분할 수 없다.
 */
export function userPlaceLabel(place: Pick<SavedPlace, 'updatedAt' | 'savedAt'>): string {
  return place.savedAt && place.updatedAt === place.savedAt ? '직접 추가한 장소' : '직접 넣거나 고친 장소';
}
