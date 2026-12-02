/**
 * 내 장소 묶음 — 순수 함수 (Node 테스트용)
 * - 여러 번 본 곳: 서로 다른 게시물에서 같은 장소를 저장한 경우 ("영상 N개에서 본 곳", N ≥ 2)
 * - 동네 묶음: 주소의 시·도 + 시·군·구 (postFilter.regionOf 와 같은 규칙), 장소 2곳 이상
 * - 카테고리 묶음: 장소 2곳 이상
 * - 상태 묶음: 아직 안 간 곳·가 본 곳 (각 1곳 이상)
 * - 시기 묶음: 곧 끝나요(마감 7일 이내)·곧 잊힐 곳(저장 후 31일 이상), 안 간 곳만 (각 1곳 이상). 목록 맨 앞에 둔다
 * 장소 수는 "서로 다른 장소" 기준이다 (여러 영상에서 저장한 같은 장소는 1곳으로 센다).
 */
import type { SavedPlace, SavedPost } from './myPosts.ts';
import {
  categoryOf,
  isVisited,
  matchesTiming,
  regionOf,
  TIMING_STATUS_LABEL,
  VISIT_STATUS_LABEL,
  type TimingStatus,
  type VisitStatus,
} from './postFilter.ts';

/**
 * 장소 이름 비교용: 공백·특수문자를 빼고 소문자로 (한글·영문·숫자·라틴 확장·가나·한자만 남김).
 * Hermes 호환을 위해 유니코드 속성 이스케이프(\p{L}) 대신 범위를 직접 쓴다.
 */
export function normalizePlaceName(name: string | null | undefined): string {
  return (name ?? '').toLowerCase().replace(/[^0-9a-z\u00C0-\u024F\u3040-\u30FF\u3131-\u318E\u4E00-\u9FFF\uAC00-\uD7A3]/g, '');
}

/** 게시물 안 장소 하나의 위치 (배지 표시용) */
export interface PlaceRef {
  postId: string;
  /** post.places 안의 순서 */
  index: number;
}

export interface RepeatedPlace {
  /** 묶음 식별자 (필터 상태 저장용) */
  key: string;
  /** 대표 이름 (가장 최근 게시물에 저장된 표기) */
  name: string;
  /** 지역 라벨. 어느 쪽도 지역을 읽을 수 없으면 null */
  region: string | null;
  /** 이 장소가 들어 있는 게시물 (목록 순서, 중복 없음) */
  postIds: string[];
  /** 서로 다른 게시물 수 (= postIds.length) */
  count: number;
  /** 이 장소에 해당하는 모든 항목 (같은 게시물 안 중복 포함) */
  refs: PlaceRef[];
}

interface Occurrence {
  postId: string;
  index: number;
  name: string;
  region: string | null;
}

/**
 * 서로 다른 게시물에서 같은 장소를 저장한 묶음 (게시물 2개 이상만).
 * 같은 장소 = 정규화한 이름이 같고, 둘 다 지역을 읽을 수 있으면 지역도 같다.
 * 지역을 모르는 항목은 같은 이름의 지역이 한 곳뿐일 때만 그 지역에 붙인다 (여러 곳이면 어느 쪽인지 몰라 뺀다).
 * 게시물 수 많은 순, 같으면 가장 최근 게시물 순서(목록 순서).
 */
export function repeatedPlaces(posts: readonly SavedPost[]): RepeatedPlace[] {
  const byName = new Map<string, Occurrence[]>();
  posts.forEach((post) => {
    post.places.forEach((place, index) => {
      const norm = normalizePlaceName(place.place_name);
      if (norm === '') return;
      const list = byName.get(norm) ?? [];
      list.push({ postId: post.id, index, name: place.place_name ?? '', region: regionOf(place.address) });
      byName.set(norm, list);
    });
  });

  const order = new Map(posts.map((p, i) => [p.id, i]));
  const groups: Array<RepeatedPlace & { first: number }> = [];

  for (const [norm, occurrences] of byName) {
    const regions = [...new Set(occurrences.map((o) => o.region).filter((r): r is string => r !== null))];
    const buckets = new Map<string | null, Occurrence[]>();
    for (const o of occurrences) {
      let region = o.region;
      if (region === null) {
        if (regions.length > 1) continue;
        region = regions[0] ?? null;
      }
      const list = buckets.get(region) ?? [];
      list.push(o);
      buckets.set(region, list);
    }
    for (const [region, list] of buckets) {
      const postIds = [...new Set(list.map((o) => o.postId))];
      if (postIds.length < 2) continue;
      postIds.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
      groups.push({
        key: `${norm}|${region ?? ''}`,
        name: list.reduce((best, o) => ((order.get(o.postId) ?? 0) < (order.get(best.postId) ?? 0) ? o : best)).name,
        region,
        postIds,
        count: postIds.length,
        refs: list.map((o) => ({ postId: o.postId, index: o.index })),
        first: order.get(postIds[0]) ?? 0,
      });
    }
  }

  return groups
    .sort((a, b) => b.count - a.count || a.first - b.first)
    .map(({ first: _first, ...g }) => g);
}

/** 배지용: `${postId}:${index}` → 이 장소를 본 게시물 수 (2 이상만 들어 있음) */
export function repeatCountByRef(groups: readonly RepeatedPlace[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const g of groups) for (const r of g.refs) map.set(refKey(r.postId, r.index), g.count);
  return map;
}

export function refKey(postId: string, index: number): string {
  return `${postId}:${index}`;
}

/** 배지 문구 */
export function repeatBadgeLabel(count: number): string {
  return `영상 ${count}개에서 본 곳`;
}

export interface GroupCollection {
  /** 필터 값 (지역 칩·카테고리 칩의 label 과 같음) */
  value: string;
  /** 서로 다른 장소 수 */
  placeCount: number;
}

/** 같은 장소를 한 번만 세기 위한 키. 이름이 없으면 그 항목 자체를 한 곳으로 본다 */
function placeIdentity(post: SavedPost, place: SavedPlace, index: number, region: string | null): string {
  const norm = normalizePlaceName(place.place_name);
  return norm === '' ? `#${post.id}:${index}` : `${norm}|${region ?? ''}`;
}

function groupBy(posts: readonly SavedPost[], pick: (p: SavedPlace) => string | null, minCount: number): GroupCollection[] {
  const sets = new Map<string, Set<string>>();
  for (const post of posts) {
    post.places.forEach((place, index) => {
      const value = pick(place);
      if (value === null) return;
      const set = sets.get(value) ?? new Set<string>();
      set.add(placeIdentity(post, place, index, regionOf(place.address)));
      sets.set(value, set);
    });
  }
  return [...sets]
    .map(([value, set]) => ({ value, placeCount: set.size }))
    .filter((g) => g.placeCount >= minCount)
    .sort((a, b) => b.placeCount - a.placeCount || a.value.localeCompare(b.value, 'ko'));
}

/** 동네 묶음 (장소 2곳 이상, 장소 수 많은 순) */
export function regionCollections(posts: readonly SavedPost[]): GroupCollection[] {
  return groupBy(posts, (p) => regionOf(p.address), 2);
}

/** 카테고리 묶음 (장소 2곳 이상, 장소 수 많은 순) */
export function categoryCollections(posts: readonly SavedPost[]): GroupCollection[] {
  return groupBy(posts, (p) => categoryOf(p.category), 2);
}

export interface VisitCollection {
  status: VisitStatus;
  /** 서로 다른 장소 수 */
  placeCount: number;
}

/**
 * 상태 묶음: 아직 안 간 곳 → 가 본 곳 순, 1곳 이상인 것만.
 * 같은 장소를 여러 게시물에 저장했다면 한 곳이라도 다녀왔으면 "가 본 곳"으로 센다 (두 묶음에 겹치지 않게).
 */
export function visitCollections(posts: readonly SavedPost[]): VisitCollection[] {
  const visitedById = new Map<string, boolean>();
  for (const post of posts) {
    post.places.forEach((place, index) => {
      const id = placeIdentity(post, place, index, regionOf(place.address));
      visitedById.set(id, (visitedById.get(id) ?? false) || isVisited(place));
    });
  }
  let visited = 0;
  for (const v of visitedById.values()) if (v) visited += 1;
  const unvisited = visitedById.size - visited;
  const result: VisitCollection[] = [];
  if (unvisited > 0) result.push({ status: 'unvisited', placeCount: unvisited });
  if (visited > 0) result.push({ status: 'visited', placeCount: visited });
  return result;
}

const VISIT_SUBTITLE: Record<VisitStatus, string> = {
  unvisited: '가 보고 싶어 모아 둔 곳',
  visited: '다녀와서 표시한 곳',
};

/** "서울 성동구" → "성동구". 다른 시·도에 같은 이름이 있으면(중구 등) 전체 라벨 */
export function shortRegionLabels(regions: readonly string[]): Map<string, string> {
  const tail = (r: string) => {
    const parts = r.split(' ');
    return parts[parts.length - 1] || r;
  };
  const counts = new Map<string, number>();
  for (const r of regions) counts.set(tail(r), (counts.get(tail(r)) ?? 0) + 1);
  return new Map(regions.map((r) => [r, (counts.get(tail(r)) ?? 0) > 1 ? r : tail(r)]));
}

/** 화면에 그릴 묶음 카드 한 장 */
export type CollectionCard =
  | { kind: 'repeat'; key: string; title: string; subtitle: string; a11yLabel: string; repeatKey: string }
  | { kind: 'region'; key: string; title: string; subtitle: string; a11yLabel: string; region: string }
  | { kind: 'category'; key: string; title: string; subtitle: string; a11yLabel: string; category: string }
  | { kind: 'visit'; key: string; title: string; subtitle: string; a11yLabel: string; status: VisitStatus }
  | { kind: 'timing'; key: string; title: string; subtitle: string; a11yLabel: string; timing: TimingStatus };

const TIMING_SUBTITLE: Record<TimingStatus, string> = {
  endingSoon: '일주일 안에 끝나는 곳',
  soonForgotten: '저장하고 한 달 넘게 안 간 곳',
};

/**
 * 시기 묶음 카드: 곧 끝나요 → 곧 잊힐 곳 순, 해당 장소가 1곳 이상인 것만 (서로 다른 장소 수).
 * 지금 시각에 따라 달라지므로 buildCollectionCards 와 따로 두고, 화면이 앞에 붙인다.
 */
export function timingCollectionCards(posts: readonly SavedPost[], now: Date, offsetMinutes?: number): CollectionCard[] {
  return (['endingSoon', 'soonForgotten'] as const).flatMap((timing): CollectionCard[] => {
    const ids = new Set<string>();
    for (const post of posts) {
      post.places.forEach((place, index) => {
        if (matchesTiming(post, place, timing, now, offsetMinutes)) ids.add(placeIdentity(post, place, index, regionOf(place.address)));
      });
    }
    if (ids.size === 0) return [];
    const label = TIMING_STATUS_LABEL[timing];
    return [
      {
        kind: 'timing',
        key: `timing:${timing}`,
        title: `${label} · ${ids.size}곳`,
        subtitle: TIMING_SUBTITLE[timing],
        a11yLabel: `${label} ${ids.size}곳, ${TIMING_SUBTITLE[timing]}. 이 장소만 보기`,
        timing,
      },
    ];
  });
}

export interface CollectionLimits {
  repeat: number;
  region: number;
  category: number;
}

export const COLLECTION_LIMITS: CollectionLimits = { repeat: 3, region: 6, category: 6 };

/**
 * 내 장소 상단 묶음 카드 줄: 여러 번 본 곳 → 동네 → 카테고리 → 상태(아직 안 간 곳·가 본 곳) 순.
 * 묶음이 하나도 없으면 빈 배열 (줄을 숨긴다).
 */
export function buildCollectionCards(posts: readonly SavedPost[], limits: CollectionLimits = COLLECTION_LIMITS): CollectionCard[] {
  const repeats = repeatedPlaces(posts).slice(0, limits.repeat);
  const regions = regionCollections(posts).slice(0, limits.region);
  const categories = categoryCollections(posts).slice(0, limits.category);
  const short = shortRegionLabels(regions.map((r) => r.value));

  return [
    ...repeats.map((r): CollectionCard => ({
      kind: 'repeat',
      key: `repeat:${r.key}`,
      title: r.name,
      subtitle: repeatBadgeLabel(r.count),
      a11yLabel: `${r.name}, ${repeatBadgeLabel(r.count)}. 이 장소가 나온 영상만 보기`,
      repeatKey: r.key,
    })),
    ...regions.map((g): CollectionCard => {
      const label = short.get(g.value) ?? g.value;
      return {
        kind: 'region',
        key: `region:${g.value}`,
        title: `${label} · ${g.placeCount}곳`,
        subtitle: '이 동네에 저장해 둔 곳',
        a11yLabel: `${g.value}에 저장해 둔 곳 ${g.placeCount}곳. 이 동네만 보기`,
        region: g.value,
      };
    }),
    ...categories.map((g): CollectionCard => ({
      kind: 'category',
      key: `category:${g.value}`,
      title: `${g.value} · ${g.placeCount}곳`,
      subtitle: '같은 종류로 모아 둔 곳',
      a11yLabel: `${g.value} ${g.placeCount}곳. 이 카테고리만 보기`,
      category: g.value,
    })),
    ...visitCollections(posts).map((g): CollectionCard => {
      const label = VISIT_STATUS_LABEL[g.status];
      return {
        kind: 'visit',
        key: `visit:${g.status}`,
        title: `${label} · ${g.placeCount}곳`,
        subtitle: VISIT_SUBTITLE[g.status],
        a11yLabel: `${label} ${g.placeCount}곳. ${label}만 보기`,
        status: g.status,
      };
    }),
  ];
}
