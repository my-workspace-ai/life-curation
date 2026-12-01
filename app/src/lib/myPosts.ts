/**
 * My Page: Supabase `posts`(+ `places`) 행 → 화면 모델 — 순수 함수 (Node 테스트용)
 * 스키마: supabase/migrations/20261201100000_posts_places.sql
 */
import { isPlatform, safeHttpsUrl, toPlace, type Place, type Platform } from './analyzeClient.ts';

export const THUMBNAIL_BUCKET = 'thumbnails';

const POST_COLUMNS = 'id, source_url, source_platform, caption, thumbnail_path, thumbnail_source_url, created_at';
const PLACE_COLUMNS = 'id, position, place_name, address, category, recommended_menu, mood, lat, lng, naver_map_url, kakao_map_url';

/** supabase-js select 문 (places 는 position 순으로 다시 정렬한다). origin·updated_at 은 장소 편집 마이그레이션(20261202110000) 이후 컬럼 */
export const POSTS_SELECT = `${POST_COLUMNS}, places(${PLACE_COLUMNS}, origin, updated_at)`;

/** 장소 편집 마이그레이션 전 서버용 (origin·updated_at 없음) */
export const POSTS_SELECT_LEGACY = `${POST_COLUMNS}, places(${PLACE_COLUMNS})`;

/** select 실패가 "컬럼 없음"(마이그레이션 전 서버) 때문인지. PostgreSQL 42703 = undefined_column */
export function isMissingColumnError(error: unknown): boolean {
  if (!isObject(error)) return false;
  if (error.code === '42703') return true;
  const message = typeof error.message === 'string' ? error.message : '';
  return /\b(origin|updated_at)\b/.test(message) && /does not exist|could not find/i.test(message);
}

type SelectResult = { data: unknown; error: { message: string; code?: string } | null };

/**
 * 새 select 문으로 조회하고, 컬럼이 없어 실패하면 기존 컬럼만으로 한 번 더 조회한다.
 * `run` 은 select 문을 받아 supabase-js 쿼리를 실행하는 함수 (테스트에서는 가짜).
 */
export async function selectPostsWithFallback(run: (select: string) => PromiseLike<SelectResult>): Promise<SelectResult> {
  const first = await run(POSTS_SELECT);
  if (!first.error || !isMissingColumnError(first.error)) return first;
  return run(POSTS_SELECT_LEGACY);
}

export type PlaceOrigin = 'ai' | 'user';

/** 저장된 장소 (편집용 id·출처 포함). id 가 없는 행은 편집 버튼을 숨긴다 */
export interface SavedPlace extends Place {
  id: string | null;
  /** 'ai' = 분석으로 찾음, 'user' = 사용자가 추가·수정. 마이그레이션 전 서버면 null */
  origin: PlaceOrigin | null;
  updatedAt: string | null;
}

/** places 행(또는 places 함수 응답의 place) → SavedPlace. 이름이 없으면 null */
export function toSavedPlace(raw: unknown): SavedPlace | null {
  const base = toPlace(raw);
  if (base === null || !isObject(raw)) return null;
  return {
    ...base,
    id: typeof raw.id === 'string' && raw.id !== '' ? raw.id : null,
    origin: raw.origin === 'ai' || raw.origin === 'user' ? raw.origin : null,
    updatedAt: typeof raw.updated_at === 'string' ? raw.updated_at : null,
  };
}

export interface SavedPost {
  id: string;
  platform: Platform;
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
  if (!isPlatform(row.source_platform)) return null;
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

/** 저장 날짜 표시 `2026.12.01` (기기 시간대). 읽을 수 없으면 null */
export function formatSavedDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
}
