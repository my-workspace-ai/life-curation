/**
 * 서랍 주간 알림 계획 — 순수 함수 (Node 테스트용). 규칙: docs/product/bookmark-drawer.md 7절.
 * 매주 목요일 19시(한국)에 그 뒤 7일 안에 내려갈 곳을 한 통으로 묶는다. 구간이 7일이라 장소는 한 통에만 들어간다.
 */
import { MY_LINK, postLinkOf, type NotificationPermission } from './backgroundShare.ts';
import { drawerDayOf } from './fading.ts';
import type { ReminderLog } from './forgotten.ts';
import { DAY_MS, daysSince, localDayNumber, parseIso } from './localDay.ts';
import type { SavedPost } from './myPosts.ts';
import { KST_OFFSET_MINUTES } from './placeDeadline.ts';

export const NUDGE_RULES = { weekday: 4, hour: 19, windowDays: 7, maxSlots: 4, cooldownDays: 7 } as const;
export const NUDGE_STATE_KEY = 'lifecuration.drawer.nudge.v1';
export const NUDGE_ENABLED_KEY = 'lifecuration.drawer.nudgeEnabled.v1';
export const NUDGE_ID_PREFIX = 'drawer-nudge-';
export const NUDGE_TITLE = '시들기 전에, 같이 가요';

export interface Nudge {
  at: Date;
  placeIds: string[];
  title: string;
  body: string;
  /** 알림을 누르면 열 화면 (backgroundShare.notificationRouteOf 가 읽는다) */
  url: string;
}

/** 지금 뒤의 목요일 19시(한국) */
export function nudgeSlots(now: Date, count: number): Date[] {
  const today = localDayNumber(now, KST_OFFSET_MINUTES);
  // 1970-01-01 은 목요일이다
  const weekday = (((today + 4) % 7) + 7) % 7;
  let day = today + ((NUDGE_RULES.weekday - weekday + 7) % 7);
  const at = (d: number) => new Date(d * DAY_MS + (NUDGE_RULES.hour * 60 - KST_OFFSET_MINUTES) * 60_000);
  if (at(day).getTime() <= now.getTime()) day += 7;
  return Array.from({ length: count }, (_, i) => at(day + i * 7));
}

function bodyOf(name: string, count: number, left: number): string {
  if (count > 1) return `${name} 외 ${count - 1}곳이 이번 주 서랍으로 내려가요. 가고 싶은 곳은 남겨 두세요.`;
  return `${name}, ${left === 1 ? '내일' : `${left}일 뒤`} 서랍으로 내려가요. 이번 주말에 가 볼까요?`;
}

export function buildNudgePlan(posts: readonly SavedPost[], log: ReminderLog, now: Date): Nudge[] {
  const places = posts
    .flatMap((post) => post.places.map((place) => ({ post, place, day: drawerDayOf(place) })))
    .filter((x): x is typeof x & { day: number } => x.day !== null && x.place.id !== null)
    .sort((a, b) => a.day - b.day);
  return nudgeSlots(now, NUDGE_RULES.maxSlots).flatMap((at): Nudge[] => {
    const slotDay = localDayNumber(at, KST_OFFSET_MINUTES);
    const hits = places.filter(({ place, day }) => {
      if (day <= slotDay || day > slotDay + NUDGE_RULES.windowDays) return false;
      const shown = daysSince(log[place.id as string], at, KST_OFFSET_MINUTES);
      return shown === null || shown > NUDGE_RULES.cooldownDays;
    });
    if (hits.length === 0) return [];
    const first = hits[0];
    return [
      {
        at,
        placeIds: hits.map((h) => h.place.id as string),
        title: NUDGE_TITLE,
        body: bodyOf(first.place.place_name ?? '저장한 곳', hits.length, first.day - slotDay),
        url: hits.length === 1 ? postLinkOf(first.post.id, first.place.id) : `${MY_LINK}?timing=soonForgotten`,
      },
    ];
  });
}

export function activeNudge(input: { signedIn: boolean; permission: NotificationPermission; enabled: boolean }): boolean {
  return input.signedIn && input.permission === 'granted' && input.enabled;
}

/** 기기에 저장한 예약 기록. 보낸 뒤 되살리기 노출 기록으로 옮긴다 */
export interface NudgeState {
  userId: string;
  planned: Array<{ at: string; placeIds: string[] }>;
}

export function parseNudgeState(raw: string | null | undefined): NudgeState | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { userId?: unknown; planned?: unknown } | null;
    if (!v || typeof v.userId !== 'string' || !Array.isArray(v.planned)) return null;
    const planned = v.planned.filter(
      (p): p is { at: string; placeIds: string[] } =>
        typeof p === 'object' && p !== null && parseIso((p as { at?: string }).at) !== null && Array.isArray((p as { placeIds?: unknown }).placeIds) &&
        (p as { placeIds: unknown[] }).placeIds.every((id) => typeof id === 'string'),
    );
    return { userId: v.userId, planned };
  } catch {
    return null;
  }
}

/** 보낸 시각이 지난 예약의 장소 */
export function reminderLogEntries(state: NudgeState | null, userId: string, now: Date): Array<{ placeId: string; at: Date }> {
  if (!state || state.userId !== userId) return [];
  return state.planned
    .map((p) => ({ at: new Date(p.at), placeIds: p.placeIds }))
    .filter((p) => p.at.getTime() <= now.getTime())
    .flatMap((p) => p.placeIds.map((placeId) => ({ placeId, at: p.at })));
}
