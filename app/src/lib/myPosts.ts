/**
 * My Page: Supabase `posts`(+ `places`) 행 → 화면 모델 — 순수 함수 (Node 테스트용)
 * 스키마: supabase/migrations/20261201100000_posts_places.sql
 */
import { isPlatform, safeHttpsUrl, toPlace, type Place, type Platform } from './analyzeClient.ts';

export const THUMBNAIL_BUCKET = 'thumbnails';

/** supabase-js select 문 (places 는 position 순으로 다시 정렬한다) */
export const POSTS_SELECT =
  'id, source_url, source_platform, caption, thumbnail_path, thumbnail_source_url, created_at, ' +
  'places(position, place_name, address, category, recommended_menu, mood, lat, lng, naver_map_url, kakao_map_url)';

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
  places: Place[];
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
    places: rawPlaces.map(toPlace).filter((p): p is Place => p !== null),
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
