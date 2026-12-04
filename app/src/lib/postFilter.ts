/**
 * My Page 목록 검색·필터 — 순수 함수 (Node 테스트용)
 * 목록·칩·묶음은 모두 서로 다른 장소(SavedSpot) 단위로 집계해 어디서나 같은 수를 표시한다.
 * 검색어: 장소 이름·주소·캡션 / 카테고리 칩 / 지역 칩(주소의 시·도 + 시·군·구, 예: "서울 송파구")
 * 시기 칩: 곧 끝나요(마감 7일 이내, 안 간 곳) / 곧 잊힐 곳(저장 후 31일 이상, 안 간 곳. fading.ts)
 */
import { placeFadeStage, SOON_FORGOTTEN_LABEL } from './fading.ts';
import type { SavedPost } from './myPosts.ts';
import { isDeadlinePassed, isDeadlineUrgent } from './placeDeadline.ts';
import { metersBetween, normalizePlaceName, SAME_PLACE_M } from './samePlace.ts';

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

/** 서로 다른 장소 하나. 여러 게시물에 저장한 같은 장소를 한 곳으로 본다 */
export interface SavedSpot {
  key: string;
  refs: Array<{ post: SavedPost; place: Place; index: number }>;
  /** 한 번이라도 다녀왔으면 가 본 곳 */
  visited: boolean;
}

/**
 * 게시물 목록 → 서로 다른 장소 (목록 순서). 이름과 지역이 같으면 같은 장소로 보되, 좌표가 둘 다 있고 멀면 다른 지점으로 본다.
 * 이름이 없는 장소는 저마다 한 곳이다.
 */
export function savedSpots(posts: readonly SavedPost[]): SavedSpot[] {
  const out: SavedSpot[] = [];
  const byName = new Map<string, SavedSpot[]>();
  for (const post of posts) {
    post.places.forEach((place, index) => {
      const norm = normalizePlaceName(place.place_name);
      const base = norm === '' ? `#${post.id}:${index}` : `${norm}|${regionOf(place.address) ?? ''}`;
      const same = byName.get(base) ?? [];
      const spot = same.find((s) => s.refs.every((r) => (metersBetween(r.place, place) ?? 0) <= SAME_PLACE_M));
      if (spot) {
        spot.refs.push({ post, place, index });
        spot.visited = spot.visited || isVisited(place);
        return;
      }
      const made: SavedSpot = { key: `${base}${same.length > 0 ? `#${same.length}` : ''}`, refs: [{ post, place, index }], visited: isVisited(place) };
      byName.set(base, [...same, made]);
      out.push(made);
    });
  }
  return out;
}

export interface FilterOption {
  label: string;
  /** 이 값을 가진 서로 다른 장소 수 */
  count: number;
}

/** 장소 많은 순, 같으면 가나다순 */
function optionsFrom(posts: readonly SavedPost[], pick: (p: Place) => string | null): FilterOption[] {
  const counts = new Map<string, number>();
  for (const spot of savedSpots(posts)) {
    const seen = new Set(spot.refs.map((r) => pick(r.place)).filter((v): v is string => v !== null));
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

export interface VisitOption extends FilterOption {
  value: VisitStatus;
}

/**
 * 상태 칩 (아직 안 간 곳 → 가 본 곳 순 고정).
 * 장소가 하나도 없으면 빈 배열 (칩 줄을 숨긴다).
 */
export function visitOptions(posts: readonly SavedPost[]): VisitOption[] {
  if (!posts.some((p) => p.places.length > 0)) return [];
  return (['unvisited', 'visited'] as const).map((value) => ({
    value,
    label: VISIT_STATUS_LABEL[value],
    count: filterPlaces(posts, { visit: value }).length,
  }));
}

/** 시기 필터 값 (null·undefined = 전체) */
export type TimingStatus = 'endingSoon' | 'soonForgotten';

export const TIMING_STATUS_LABEL: Record<TimingStatus, string> = {
  endingSoon: '곧 끝나요',
  soonForgotten: SOON_FORGOTTEN_LABEL,
};

type Place = SavedPost['places'][number];
/** 시기 판정에 필요한 게시물 정보 (장소 저장 시각 = 게시물 저장 시각) */
type PostForTiming = Pick<SavedPost, 'places'> & Partial<Pick<SavedPost, 'createdAt'>>;

/** 장소가 시기 조건에 맞는지. 다녀온 장소는 어느 쪽에도 들지 않고, 마감이 지난 장소는 곧 잊힐 곳에서도 뺀다 (가 볼 수 없다) */
export function matchesTiming(post: PostForTiming, place: Place, timing: TimingStatus | null, now: Date, offsetMinutes?: number): boolean {
  if (timing === null) return true;
  if (isVisited(place)) return false;
  if (timing === 'endingSoon') return isDeadlineUrgent(place.endsOn ?? null, now);
  if (isDeadlinePassed(place.endsOn ?? null, now)) return false;
  return placeFadeStage({ createdAt: post.createdAt ?? null }, place, now, offsetMinutes) === 'forgotten';
}

export interface TimingOption extends FilterOption {
  value: TimingStatus;
}

/** 시기 칩 (곧 끝나요 → 곧 잊힐 곳 순). 해당 장소가 있는 것만 */
export function timingOptions(posts: readonly SavedPost[], now: Date, offsetMinutes?: number): TimingOption[] {
  return (['endingSoon', 'soonForgotten'] as const)
    .map((value) => ({
      value,
      label: TIMING_STATUS_LABEL[value],
      count: filterPlaces(posts, { timing: value, now, offsetMinutes }).length,
    }))
    .filter((o) => o.count > 0);
}

export interface PostFilter {
  query?: string;
  /** 선택한 카테고리 칩 (null·undefined = 전체) */
  category?: string | null;
  /** 선택한 지역 칩 (null·undefined = 전체) */
  region?: string | null;
  /** 가 봤어요 상태 (null·undefined = 전체) */
  visit?: VisitStatus | null;
  /** 시기 (null·undefined = 전체) */
  timing?: TimingStatus | null;
  /** 시기 판정 기준 시각 (기본: 지금) */
  now?: Date;
  offsetMinutes?: number;
}

/** 대소문자·공백 차이를 무시한 비교용 */
function normalize(s: string): string {
  return s.toLowerCase().replace(/\s+/g, '');
}

/** 조건에 맞는 장소 한 줄 */
export interface PlaceHit {
  /** 장소 식별자 (SavedSpot.key) */
  key: string;
  post: SavedPost;
  place: Place;
  /** post.places 안의 순서 */
  index: number;
  /** 이 장소를 저장한 서로 다른 게시물 수 */
  postCount: number;
}

/**
 * 조건에 맞는 장소 (목록 순서, 같은 장소는 한 줄).
 * - 카테고리·지역·시기는 저장한 한 줄이 함께 만족해야 한다 (예: "서울 송파구"의 "카페")
 * - 방문은 장소 단위로 판정한다. 다녀온 장소는 시기 조건에서 제외한다
 * - 검색어: 장소 이름·주소나 게시물 캡션 (공백·대소문자 무시)
 * keep 에 포함된 장소 id 에는 방문과 시기 조건을 적용하지 않는다 (방금 "가 봤어요"를 누른 줄을 되돌릴 수 있게).
 */
export function filterPlaces(posts: readonly SavedPost[], filter: PostFilter, keep: ReadonlySet<string> = NONE): PlaceHit[] {
  const q = normalize(filter.query ?? '');
  const category = filter.category ?? null;
  const region = filter.region ?? null;
  const visit = filter.visit ?? null;
  const timing = filter.timing ?? null;
  const now = filter.now ?? new Date();
  const captions = new Map(q === '' ? [] : posts.map((p) => [p.id, normalize(p.caption).includes(q)]));

  return savedSpots(posts).flatMap((spot): PlaceHit[] => {
    const matched = spot.refs.filter(({ post, place }) => {
      if (category !== null && categoryOf(place.category) !== category) return false;
      if (region !== null && regionOf(place.address) !== region) return false;
      if (place.id === null || !keep.has(place.id)) {
        if (visit !== null && spot.visited !== (visit === 'visited')) return false;
        if (timing !== null && (spot.visited || !matchesTiming(post, place, timing, now, filter.offsetMinutes))) return false;
      }
      return q === '' || captions.get(post.id) === true || normalize(place.place_name ?? '').includes(q) || normalize(place.address ?? '').includes(q);
    });
    // 여러 영상에 있는 장소는 다녀온 기록이 있는 줄을 보여 준다
    const ref = matched.find((r) => isVisited(r.place)) ?? matched[0];
    return ref ? [{ key: spot.key, ...ref, postCount: new Set(spot.refs.map((r) => r.post.id)).size }] : [];
  });
}
const NONE: ReadonlySet<string> = new Set();

/** 장소를 찾지 못한 게시물 가운데 캡션이 검색어와 맞는 것. 칩을 고르면 장소가 없어 제외한다 */
export function emptyPostHits(posts: readonly SavedPost[], filter: PostFilter): SavedPost[] {
  const q = normalize(filter.query ?? '');
  if (q === '' || isFiltering({ ...filter, query: '' })) return [];
  return posts.filter((p) => p.places.length === 0 && normalize(p.caption).includes(q));
}

/** 필터가 하나라도 걸려 있는지 ("조건에 맞는 게시물 없음" 안내용) */
export function isFiltering(filter: PostFilter): boolean {
  return (
    (filter.query ?? '').trim() !== '' ||
    (filter.category ?? null) !== null ||
    (filter.region ?? null) !== null ||
    (filter.visit ?? null) !== null ||
    (filter.timing ?? null) !== null
  );
}
