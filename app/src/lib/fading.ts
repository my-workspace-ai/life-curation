/**
 * 시들어가는 책갈피 — 순수 함수 (Node 테스트용).
 * 안 간 장소는 서랍 예정일까지 남은 날로 단계가 바뀌고, 예정일이 되면 서랍으로 내려간다. 가 봤어요로 바뀌면 시듦을 해제한다.
 * 규칙: docs/product/bookmark-drawer.md 1·2절, docs/product/forgotten-revive.md 4절. 색·투명도는 theme/tokens.ts `fade`.
 * 날짜는 한국 시간으로 센다 (서버가 예정일을 한국 날짜로 정한다).
 */
import { dateDayNumber, daysSince, localDayNumber } from './localDay.ts';
import type { SavedPlace, SavedPost } from './myPosts.ts';
import { KST_OFFSET_MINUTES } from './placeDeadline.ts';

export type FadeStage = 'fresh' | 'fading' | 'forgotten' | 'drawer' | 'visited';

/** 예정일이 없을 때의 경과일 기준. 선명: 0~14일 / 옅음: 15~30일 / 곧 잊힐 곳: 31일 이상 */
export const FADE_RULES = { freshMaxDays: 14, fadingMaxDays: 30 } as const;

/** 서버 마이그레이션 20261202210000_bookmark_drawer.sql 과 같은 값 (테스트가 비교) */
export const DRAWER_RULES = {
  /** 저장한 날부터 서랍 예정일까지 */
  drawerDays: 38,
  /** 서랍 예정일 전 경고 기간 ("곧 잊힐 곳") */
  warnDays: 7,
  /** 하루에 내려가는 최대 장소 수 */
  perDay: 5,
  /** 서랍을 시작할 때 이미 저장해 둔 곳의 유예 */
  graceDays: 14,
  /** 서랍을 시작한 뒤 늦게 배정하는 곳의 최소 여유. 목요일 저녁 알림이 한 번은 나온다 */
  lateDays: 8,
  /** 약속이 끝난 뒤 내려가기까지 */
  holdTailDays: 7,
} as const;

/** 서버가 저장한 끝난 약속의 종류. 시듦을 멈추지 않고 7일 여유만 준다 */
export const ENDED_HOLD = 'ended';

/** 묶음·필터 이름 */
export const SOON_FORGOTTEN_LABEL = '곧 잊힐 곳';
export const LATER_LABEL = '나중에 갈 곳';
export const DRAWER_LABEL = '서랍';

export interface FadeInput {
  /** 저장 시각 (ISO). 모르면 선명으로 본다 */
  savedAt: string | null | undefined;
  visitedAt?: string | null;
}

/** 경과일 → 단계 (방문 여부 제외) */
export function stageForDays(days: number): 'fresh' | 'fading' | 'forgotten' {
  if (days <= FADE_RULES.freshMaxDays) return 'fresh';
  if (days <= FADE_RULES.fadingMaxDays) return 'fading';
  return 'forgotten';
}

/** 서랍 예정일까지 남은 날 → 단계. 예정이 밀리지 않았으면 stageForDays 와 같은 날에 바뀐다 */
export function stageForDaysLeft(left: number): 'fresh' | 'fading' | 'forgotten' | 'drawer' {
  return left <= 0 ? 'drawer' : stageForDays(DRAWER_RULES.drawerDays - left);
}

export function fadeStage(input: FadeInput, now: Date, offsetMinutes: number = KST_OFFSET_MINUTES): Exclude<FadeStage, 'drawer'> {
  if (input.visitedAt) return 'visited';
  const days = daysSince(input.savedAt, now, offsetMinutes);
  return days === null ? 'fresh' : stageForDays(days);
}

type FadingPlace = Pick<SavedPlace, 'visitedAt' | 'endsOn' | 'fadeFrom' | 'laterAt' | 'drawerOn' | 'hold' | 'holdUnknown' | 'savedAt'>;

/** 서랍으로 내려가는 날 (일 번호). 예정일을 마감일 다음 날과 약속이 끝난 7일 뒤까지 늦춘다. 예정이 없으면 null */
export function drawerDayOf(place: FadingPlace): number | null {
  if (place.visitedAt || place.laterAt) return null;
  const scheduled = dateDayNumber(place.drawerOn);
  if (scheduled === null) return null;
  const deadline = dateDayNumber(place.endsOn);
  const hold = dateDayNumber(place.hold?.until);
  return Math.max(
    scheduled,
    deadline === null ? scheduled : deadline + 1,
    hold === null ? scheduled : hold + DRAWER_RULES.holdTailDays,
  );
}

/** 서랍으로 내려가기까지 남은 날 (0 이하면 서랍). 예정이 없으면 null */
export function daysToDrawer(place: FadingPlace, now: Date, offsetMinutes: number = KST_OFFSET_MINUTES): number | null {
  const day = drawerDayOf(place);
  return day === null ? null : day - localDayNumber(now, offsetMinutes);
}

/** 약속(코스·투표)에 들어 있어 시듦을 멈춘 중인지. 지우거나 짧아져 끝난 약속(ended)은 멈추지 않는다 */
export function isHeld(place: FadingPlace, now: Date, offsetMinutes: number = KST_OFFSET_MINUTES): boolean {
  if (place.hold?.kind === ENDED_HOLD) return false;
  const until = dateDayNumber(place.hold?.until);
  return until !== null && until >= localDayNumber(now, offsetMinutes);
}

const AGE_ORDER = { fresh: 0, fading: 1, forgotten: 2 } as const;

/**
 * 게시물 안 장소의 단계.
 * - 예정일이 있으면 남은 날로 정한다. 서랍을 시작할 때 이미 오래된 곳은 예정일이 멀어도 더 선명해지지 않게 경과일 단계보다 낮추지 않는다
 *   (마감일·약속으로 늦춘 곳은 남은 날로 정한다)
 * - 약속을 조회하지 못해 모르면(holdUnknown) 서랍으로 내리지 않는다
 * - 예정일이 없으면 경과일로 센다. 다시 센 시각이 없으면 게시물 저장 시각을 사용한다
 */
export function placeFadeStage(post: Pick<SavedPost, 'createdAt'>, place: FadingPlace, now: Date, offsetMinutes: number = KST_OFFSET_MINUTES): FadeStage {
  if (place.visitedAt) return 'visited';
  if (place.laterAt || isHeld(place, now, offsetMinutes)) return 'fresh';
  const left = daysToDrawer(place, now, offsetMinutes);
  if (left !== null) {
    const byLeft = stageForDaysLeft(left);
    if (byLeft === 'drawer') return place.holdUnknown ? 'forgotten' : 'drawer';
    const since = place.fadeFrom ?? place.savedAt;
    const age = since && drawerDayOf(place) === dateDayNumber(place.drawerOn) ? daysSince(since, now, offsetMinutes) : null;
    const byAge = age === null ? byLeft : stageForDays(age);
    return AGE_ORDER[byAge] > AGE_ORDER[byLeft] ? byAge : byLeft;
  }
  return fadeStage({ savedAt: place.fadeFrom ?? post.createdAt }, now, offsetMinutes);
}

const URGENCY = ['forgotten', 'fading', 'fresh', 'drawer'] as const;

/**
 * 게시물 카드 책갈피 단계: 안 간 장소 가운데 가장 많이 시든 단계. 서랍은 안 간 장소가 모두 내려갔을 때만.
 * 장소를 모두 다녀왔으면 visited (책갈피 없음), 장소가 없으면 null (가 볼 곳이 없어 책갈피를 그리지 않는다)
 */
export function postFadeStage(post: Pick<SavedPost, 'createdAt' | 'places'>, now: Date, offsetMinutes?: number): FadeStage | null {
  if (post.places.length === 0) return null;
  const stages = new Set(post.places.map((p) => placeFadeStage(post, p, now, offsetMinutes)));
  return URGENCY.find((s) => stages.has(s)) ?? 'visited';
}

/** "곧 잊힐 곳" 장소가 하나라도 있는 게시물만 (목록 순서 유지) */
export function soonForgottenPosts(posts: readonly SavedPost[], now: Date, offsetMinutes?: number): SavedPost[] {
  return posts.filter((post) => post.places.some((place) => placeFadeStage(post, place, now, offsetMinutes) === 'forgotten'));
}

/** "곧 잊힐 곳" 장소 수 (묶음 카드 부제·필터 칩 숫자) */
export function soonForgottenCount(posts: readonly SavedPost[], now: Date, offsetMinutes?: number): number {
  let n = 0;
  for (const post of posts) {
    for (const place of post.places) if (placeFadeStage(post, place, now, offsetMinutes) === 'forgotten') n += 1;
  }
  return n;
}

/** 장소 행 배지: 나중에 갈 곳 · 약속에 있어요 · 서랍 · N일 뒤 서랍 · 곧 잊힐 곳 (예정이 없거나 7일보다 많이 남았을 때). 없으면 null */
export function fadeBadgeLabel(post: Pick<SavedPost, 'createdAt'>, place: FadingPlace, now: Date): string | null {
  if (place.visitedAt) return null;
  if (place.laterAt) return LATER_LABEL;
  if (isHeld(place, now)) return '약속에 있어요';
  const stage = placeFadeStage(post, place, now);
  if (stage === 'drawer') return DRAWER_LABEL;
  if (stage !== 'forgotten') return null;
  const left = daysToDrawer(place, now);
  return left === null || left < 1 || left > DRAWER_RULES.warnDays ? SOON_FORGOTTEN_LABEL : left === 1 ? '내일 서랍' : `${left}일 뒤 서랍`;
}
