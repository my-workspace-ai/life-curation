import { thumbnailPublicUrl } from './myPosts.ts';

/** 게시물 행 → 사진 주소 (게시물 id별). 저장한 사진이 없으면 원본 주소 */
export function toPostPhotos(rows: unknown, supabaseUrl: string | null | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of Array.isArray(rows) ? (rows as Array<Record<string, unknown> | null>) : []) {
    if (!r || typeof r.id !== 'string') continue;
    const source = typeof r.thumbnail_source_url === 'string' && r.thumbnail_source_url.startsWith('https://') ? r.thumbnail_source_url : null;
    const url = thumbnailPublicUrl(supabaseUrl, r.thumbnail_path) ?? source;
    if (url) out.set(r.id, url);
  }
  return out;
}
