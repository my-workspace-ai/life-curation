/**
 * 같은 장소인지 판정 — 순수 함수 (Node 테스트용).
 * 이름만 같은 다른 지점을 합치지 않게 좌표를 함께 비교한다.
 */

/** 이 거리 안이면 같은 위치로 판정한다 (m). 서비스마다 좌표가 건물 안에서 조금씩 다르다 */
export const SAME_PLACE_M = 100;

/**
 * 장소 이름 비교용: 공백·특수문자를 빼고 소문자로 (한글·영문·숫자·라틴 확장·가나·한자만 남김).
 * Hermes 호환을 위해 유니코드 속성 이스케이프(\p{L}) 대신 범위를 직접 쓴다.
 */
export function normalizePlaceName(name: string | null | undefined): string {
  return (name ?? '').toLowerCase().replace(/[^0-9a-zÀ-ɏ぀-ヿㄱ-ㆎ一-鿿가-힣]/g, '');
}

type Point = { lat: number | null; lng: number | null };

/** 두 좌표의 거리 (m). 한쪽이라도 좌표가 없으면 null */
export function metersBetween(a: Point, b: Point): number | null {
  if (a.lat === null || a.lng === null || b.lat === null || b.lng === null) return null;
  if (![a.lat, a.lng, b.lat, b.lng].every(Number.isFinite)) return null;
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

type Named = Point & { place_name: string | null };

/** 확실히 같은 가게: 이름이 같고 좌표가 둘 다 있으며 가깝다 */
export function surelySamePlace(a: Named, b: Named): boolean {
  const name = normalizePlaceName(a.place_name);
  if (name === '' || name !== normalizePlaceName(b.place_name)) return false;
  const m = metersBetween(a, b);
  return m !== null && m <= SAME_PLACE_M;
}

interface SavedPostLike<P> {
  id: string;
  createdAt: string | null;
  places: readonly P[];
}

export interface AlreadySaved<P> {
  postId: string;
  savedAt: string | null;
  place: P;
}

/** 방금 저장한 장소 가운데 다른 게시물에도 저장해 둔 가게 (장소마다 가장 최근 것 하나). 확실할 때만 */
export function alreadySaved<P extends Named>(places: readonly Named[], posts: ReadonlyArray<SavedPostLike<P>>, postId: string | null): AlreadySaved<P>[] {
  const out: AlreadySaved<P>[] = [];
  for (const place of places) {
    if (out.some((o) => surelySamePlace(o.place, place))) continue;
    for (const post of posts) {
      if (post.id === postId) continue;
      const found = post.places.find((p) => surelySamePlace(p, place));
      if (!found) continue;
      out.push({ postId: post.id, savedAt: post.createdAt, place: found });
      break;
    }
  }
  return out;
}
