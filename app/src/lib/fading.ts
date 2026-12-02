/**
 * 시들어가는 책갈피 — 순수 함수 (Node 테스트용).
 * 안 간 장소는 저장 후 경과일에 따라 단계가 바뀐다. 가 봤어요로 바뀌면 시듦을 푼다.
 * 규칙: docs/product/forgotten-revive.md 4절. 색·투명도는 theme/tokens.ts `fade`.
 */
import { daysSince, deviceOffsetMinutes } from './localDay.ts';
import type { SavedPlace, SavedPost } from './myPosts.ts';

export type FadeStage = 'fresh' | 'fading' | 'forgotten' | 'visited';

/** 선명: 0~14일 / 옅음: 15~30일 / 곧 잊힐 곳: 31일 이상 */
export const FADE_RULES = { freshMaxDays: 14, fadingMaxDays: 30 } as const;

export const FADE_STAGE_LABEL: Record<FadeStage, string | null> = {
  fresh: null,
  fading: null,
  forgotten: '곧 잊힐 곳',
  visited: null,
};

/** 묶음·필터 이름 */
export const SOON_FORGOTTEN_LABEL = '곧 잊힐 곳';

export interface FadeInput {
  /** 저장 시각 (ISO). 모르면 선명으로 본다 */
  savedAt: string | null | undefined;
  visitedAt?: string | null;
}

/** 경과일 → 단계 (방문 여부 제외) */
export function stageForDays(days: number): Exclude<FadeStage, 'visited'> {
  if (days <= FADE_RULES.freshMaxDays) return 'fresh';
  if (days <= FADE_RULES.fadingMaxDays) return 'fading';
  return 'forgotten';
}

export function fadeStage(input: FadeInput, now: Date, offsetMinutes: number = deviceOffsetMinutes(now)): FadeStage {
  if (input.visitedAt) return 'visited';
  const days = daysSince(input.savedAt, now, offsetMinutes);
  return days === null ? 'fresh' : stageForDays(days);
}

/** 게시물 안 장소의 단계. 장소 저장 시각은 게시물 저장 시각을 쓴다 (My Page 조회에 장소 created_at 이 없다) */
export function placeFadeStage(post: Pick<SavedPost, 'createdAt'>, place: Pick<SavedPlace, 'visitedAt'>, now: Date, offsetMinutes?: number): FadeStage {
  return fadeStage({ savedAt: post.createdAt, visitedAt: place.visitedAt ?? null }, now, offsetMinutes);
}

/**
 * 게시물 카드 책갈피 단계. 장소 저장 시각이 게시물 저장 시각과 같으므로 안 간 장소는 모두 같은 단계다.
 * 장소를 모두 다녀왔으면 visited (책갈피 없음), 장소가 없으면 null (가 볼 곳이 없어 책갈피를 그리지 않는다)
 */
export function postFadeStage(post: Pick<SavedPost, 'createdAt' | 'places'>, now: Date, offsetMinutes?: number): FadeStage | null {
  if (post.places.length === 0) return null;
  if (post.places.every((p) => Boolean(p.visitedAt))) return 'visited';
  return fadeStage({ savedAt: post.createdAt }, now, offsetMinutes);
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
