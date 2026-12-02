/**
 * My Page 목록 검색·필터 — 순수 함수 (Node 테스트용)
 * 검색어: 장소 이름·주소·캡션 / 카테고리 칩 / 지역 칩(주소의 시·도 + 시·군·구, 예: "서울 송파구")
 */
import type { SavedPost } from './myPosts.ts';

/** 시·도 정식 이름·약칭 → 짧은 이름 */
const SIDO_SHORT: Record<string, string> = {
  서울특별시: '서울',
  서울시: '서울',
  서울: '서울',
  부산광역시: '부산',
  부산시: '부산',
  부산: '부산',
  대구광역시: '대구',
  대구시: '대구',
  대구: '대구',
  인천광역시: '인천',
  인천시: '인천',
  인천: '인천',
  광주광역시: '광주',
  광주: '광주',
  대전광역시: '대전',
  대전시: '대전',
  대전: '대전',
  울산광역시: '울산',
  울산시: '울산',
  울산: '울산',
  세종특별자치시: '세종',
  세종시: '세종',
  세종: '세종',
  경기도: '경기',
  경기: '경기',
  강원특별자치도: '강원',
  강원도: '강원',
  강원: '강원',
  충청북도: '충북',
  충북: '충북',
  충청남도: '충남',
  충남: '충남',
  전북특별자치도: '전북',
  전라북도: '전북',
  전북: '전북',
  전라남도: '전남',
  전남: '전남',
  경상북도: '경북',
  경북: '경북',
  경상남도: '경남',
  경남: '경남',
  제주특별자치도: '제주',
  제주도: '제주',
  제주: '제주',
};

/**
 * 주소 → 지역 라벨 "시·도 시·군·구" (예: "서울특별시 송파구 올림픽로 300" → "서울 송파구").
 * 시·군·구가 없으면(세종 등) 시·도만. 시·도를 알아볼 수 없으면 null (해외·동네 이름만 있는 주소).
 * "광주"는 광주광역시로 본다 (경기 광주시는 "경기 광주시"로 쓰인다).
 */
export function regionOf(address: string | null | undefined): string | null {
  if (!address) return null;
  const tokens = address.trim().split(/\s+/);
  const sido = SIDO_SHORT[tokens[0] ?? ''];
  if (!sido) return null;
  const sigungu = tokens[1];
  if (sigungu && /^[가-힣]+(시|군|구)$/.test(sigungu)) return `${sido} ${sigungu}`;
  return sido;
}

/** 카테고리 표시·비교용 (앞뒤 공백 제거, 빈 값은 null) */
export function categoryOf(category: string | null | undefined): string | null {
  const c = category?.trim();
  return c ? c : null;
}

export interface FilterOption {
  label: string;
  /** 이 값을 가진 장소가 하나라도 있는 게시물 수 */
  count: number;
}

/** 게시물 수 많은 순, 같으면 가나다순 */
function optionsFrom(posts: readonly SavedPost[], pick: (p: SavedPost['places'][number]) => string | null): FilterOption[] {
  const counts = new Map<string, number>();
  for (const post of posts) {
    const seen = new Set<string>();
    for (const place of post.places) {
      const v = pick(place);
      if (v !== null) seen.add(v);
    }
    for (const v of seen) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return [...counts]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'ko'));
}

export function categoryOptions(posts: readonly SavedPost[]): FilterOption[] {
  return optionsFrom(posts, (p) => categoryOf(p.category));
}

export function regionOptions(posts: readonly SavedPost[]): FilterOption[] {
  return optionsFrom(posts, (p) => regionOf(p.address));
}

/** 다녀온 장소인지 (visitedAt 이 있으면) */
export function isVisited(place: Pick<SavedPost['places'][number], 'visitedAt'>): boolean {
  return typeof place.visitedAt === 'string' && place.visitedAt !== '';
}

/** 가 봤어요 상태 필터 값 (null·undefined = 전체) */
export type VisitStatus = 'unvisited' | 'visited';

export const VISIT_STATUS_LABEL: Record<VisitStatus, string> = {
  unvisited: '아직 안 간 곳',
  visited: '가 본 곳',
};

function matchesVisit(place: SavedPost['places'][number], visit: VisitStatus | null): boolean {
  if (visit === null) return true;
  return visit === 'visited' ? isVisited(place) : !isVisited(place);
}

export interface VisitOption extends FilterOption {
  value: VisitStatus;
}

/**
 * 상태 칩 (아직 안 간 곳 → 가 본 곳 순 고정). count = 그 상태의 장소가 하나라도 있는 게시물 수.
 * 장소가 하나도 없으면 빈 배열 (칩 줄을 숨긴다).
 */
export function visitOptions(posts: readonly SavedPost[]): VisitOption[] {
  if (!posts.some((p) => p.places.length > 0)) return [];
  return (['unvisited', 'visited'] as const).map((value) => ({
    value,
    label: VISIT_STATUS_LABEL[value],
    count: posts.filter((p) => p.places.some((pl) => matchesVisit(pl, value))).length,
  }));
}

export interface PostFilter {
  query?: string;
  /** 선택한 카테고리 칩 (null·undefined = 전체) */
  category?: string | null;
  /** 선택한 지역 칩 (null·undefined = 전체) */
  region?: string | null;
  /** 가 봤어요 상태 (null·undefined = 전체) */
  visit?: VisitStatus | null;
}

/** 대소문자·공백 차이를 무시한 비교용 */
function normalize(s: string): string {
  return s.toLowerCase().replace(/\s+/g, '');
}

/**
 * 조건에 맞는 게시물만 (순서 유지).
 * - 카테고리·지역·상태: 세 조건을 **한 장소가 함께** 만족해야 한다 (예: "서울 송파구"의 아직 안 간 "카페"). 장소 0곳 게시물은 빠진다.
 * - 검색어: 캡션이나 아무 장소의 이름·주소에 들어 있으면 된다 (공백·대소문자 무시).
 */
export function filterPosts(posts: readonly SavedPost[], filter: PostFilter): SavedPost[] {
  const q = normalize(filter.query ?? '');
  const category = filter.category ?? null;
  const region = filter.region ?? null;
  const visit = filter.visit ?? null;

  return posts.filter((post) => {
    if (category !== null || region !== null || visit !== null) {
      const hit = post.places.some(
        (p) =>
          (category === null || categoryOf(p.category) === category) &&
          (region === null || regionOf(p.address) === region) &&
          matchesVisit(p, visit),
      );
      if (!hit) return false;
    }
    if (q === '') return true;
    if (normalize(post.caption).includes(q)) return true;
    return post.places.some((p) => normalize(p.place_name ?? '').includes(q) || normalize(p.address ?? '').includes(q));
  });
}

/** 필터가 하나라도 걸려 있는지 ("조건에 맞는 게시물 없음" 안내용) */
export function isFiltering(filter: PostFilter): boolean {
  return (
    (filter.query ?? '').trim() !== '' ||
    (filter.category ?? null) !== null ||
    (filter.region ?? null) !== null ||
    (filter.visit ?? null) !== null
  );
}

/**
 * 게시물 안에서 필터에 걸린 장소의 순서 (접힌 카드에서도 보이게 할 장소).
 * 칩 조건(카테고리·지역·상태)은 한 장소가 함께 만족해야 하고, 검색어는 장소 이름·주소에 들어 있어야 한다 (캡션만 맞으면 걸린 장소 없음).
 * 필터가 없으면 빈 배열.
 */
export function matchedPlaceIndices(post: Pick<SavedPost, 'places'>, filter: PostFilter): number[] {
  if (!isFiltering(filter)) return [];
  const q = normalize(filter.query ?? '');
  const category = filter.category ?? null;
  const region = filter.region ?? null;
  const visit = filter.visit ?? null;
  const out: number[] = [];
  post.places.forEach((p, i) => {
    if (category !== null && categoryOf(p.category) !== category) return;
    if (region !== null && regionOf(p.address) !== region) return;
    if (!matchesVisit(p, visit)) return;
    if (q !== '' && !normalize(p.place_name ?? '').includes(q) && !normalize(p.address ?? '').includes(q)) return;
    out.push(i);
  });
  return out;
}
