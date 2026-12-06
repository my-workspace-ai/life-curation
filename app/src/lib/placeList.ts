/**
 * 게시물 카드 안 장소 목록의 요약·접힘 규칙 — 순수 함수 (Node 테스트용)
 * - 게시물(1단) 제목: 캡션 첫 줄(해시태그 뺌)
 * - 게시물 요약 줄: 장소 수 · 대표 지역 · 다녀온 수
 * - 장소(2단) 한 줄 요약: 카테고리 · 지역
 * - 장소가 많은 게시물은 처음 몇 곳만 보이고 "외 N곳"으로 접는다. 필터에 걸린 장소는 접혀 있어도 보인다.
 */
import type { SavedPlace, SavedPost } from './myPosts.ts';
import { categoryOf, isVisited, regionOf } from './postFilter.ts';

/** 접힌 상태에서 보여 줄 장소 수 */
export const PLACE_PREVIEW_LIMIT = 2;
/**
 * 이 수 이상일 때만 접는다. 3곳이면 "외 1곳"을 위해 한 줄을 접는 셈이라 접는 이득보다 한 번 더 누르는 수고가 크다.
 */
export const PLACE_COLLAPSE_MIN = 4;
/**
 * 내 장소 목록에서 "외 N곳 더 보기"를 펼쳐도 그리는 최대 장소 수. 네이버 지도 리스트는 한 게시물에 500곳까지 있어
 * 목록 한 칸에 다 그리면 느려진다. 넘는 곳은 게시물 상세에서 본다
 */
export const PLACE_EXPANDED_LIMIT = 20;
/** 게시물 상세에서 한 번에 더 그리는 장소 수 ("N곳 더 보기") */
export const POST_PLACE_PAGE = 30;
/** 장소가 이 수 이하면 장소 상세를 처음부터 펼쳐 둔다 (결과 화면·게시물 상세). 더 많으면 한 줄 요약으로 접어 둔다 */
export const OPEN_ALL_MAX = 2;

/** 해시태그·멘션 (공백 전까지) */
const TAG = /[#@][^\s#@]+/g;

/**
 * 캡션 → 게시물 제목 한 줄. 해시태그·멘션을 빼고 첫 번째로 글자가 남는 줄을 쓴다.
 * 남는 글자가 없으면 null (부른 쪽이 "YouTube 게시물" 같은 대체 제목을 쓴다).
 */
export function captionTitle(caption: string | null | undefined): string | null {
  if (!caption) return null;
  for (const line of caption.split(/\r?\n/)) {
    const text = line.replace(TAG, ' ').replace(/\s+/g, ' ').trim();
    // 구두점·이모지 장식만 남은 줄은 건너뛴다 (한글·영문·숫자가 하나는 있어야 제목)
    if (/[0-9A-Za-z가-힣ㄱ-ㆎ]/.test(text)) return text;
  }
  return null;
}

/** 장소 한 줄 요약: "카테고리 · 지역". 지역을 읽을 수 없으면 주소 원문, 둘 다 없으면 카테고리만. 아무것도 없으면 null */
export function placeSubtitle(place: Pick<SavedPlace, 'category' | 'address'>): string | null {
  const category = categoryOf(place.category);
  const address = place.address?.trim() || null;
  const area = regionOf(address) ?? address;
  const parts = [category, area].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/**
 * 게시물 요약 줄 조각: ["장소 8곳", "서울 성동구", "1곳 다녀옴"].
 * - 지역: 가장 많이 나온 지역. 여러 지역이면 "서울 성동구 외 1곳"처럼 나머지 지역 수를 붙인다. 지역을 하나도 못 읽으면 생략
 * - 다녀온 수: 1곳 이상일 때만
 */
export function postSummaryParts(post: Pick<SavedPost, 'places'>): string[] {
  const places = post.places;
  if (places.length === 0) return ['찾은 장소 없음'];
  const parts = [`장소 ${places.length}곳`];

  const counts = new Map<string, number>();
  for (const p of places) {
    const r = regionOf(p.address);
    if (r !== null) counts.set(r, (counts.get(r) ?? 0) + 1);
  }
  if (counts.size > 0) {
    // 많은 순, 같으면 먼저 나온 순 (Map 은 넣은 순서를 지킨다)
    const [top] = [...counts].sort((a, b) => b[1] - a[1]);
    parts.push(counts.size > 1 ? `${top[0]} 외 ${counts.size - 1}곳` : top[0]);
  }

  const visited = places.filter((p) => isVisited(p)).length;
  if (visited > 0) parts.push(`${visited}곳 다녀옴`);
  return parts;
}

export interface PlacePreview {
  /** 보여 줄 장소의 post.places 안 순서 (오름차순) */
  indices: number[];
  /** 접혀서 안 보이는 장소 수 (0 이면 "외 N곳" 줄이 없다) */
  hidden: number;
}

/**
 * 장소 목록 중 지금 보여 줄 장소.
 * - 장소가 collapseMin 곳보다 적거나, 펼쳤고 expandedLimit 곳 이하면 전부
 * - 펼쳤지만 expandedLimit 곳보다 많으면 걸린 장소 + 앞에서부터 expandedLimit 곳 (나머지는 게시물 상세에서)
 * - 접힌 상태: 필터에 걸린 장소(matched)를 먼저, 남는 자리는 앞에서부터 채워 limit 곳. 걸린 장소가 limit 보다 많으면 걸린 장소는 모두 보인다
 *   (검색·필터로 찾은 장소가 "외 N곳" 안에 숨지 않게)
 */
export function previewPlaces(
  total: number,
  {
    expanded,
    matched = [],
    limit = PLACE_PREVIEW_LIMIT,
    collapseMin = PLACE_COLLAPSE_MIN,
    expandedLimit = PLACE_EXPANDED_LIMIT,
  }: { expanded: boolean; matched?: readonly number[]; limit?: number; collapseMin?: number; expandedLimit?: number },
): PlacePreview {
  const all = Array.from({ length: Math.max(0, total) }, (_, i) => i);
  if (total < collapseMin || (expanded && total <= expandedLimit)) return { indices: all, hidden: 0 };

  const cap = expanded ? expandedLimit : limit;
  const shown = new Set(matched.filter((i) => Number.isInteger(i) && i >= 0 && i < total));
  for (const i of all) {
    if (shown.size >= cap) break;
    shown.add(i);
  }
  const indices = [...shown].sort((a, b) => a - b);
  // 걸린 장소를 다 보여 주느라 숨길 게 1곳만 남으면 그것까지 보여 준다 ("외 1곳" 줄은 장소 한 줄과 높이가 같다)
  if (total - indices.length === 1) return { indices: all, hidden: 0 };
  return { indices, hidden: total - indices.length };
}
