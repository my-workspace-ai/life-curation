/**
 * 서랍 — 순수 함수 (Node 테스트용). 규칙: docs/product/bookmark-drawer.md, 시듦 단계는 fading.ts.
 * 서버가 정한 예정일(drawerOn)과 약속(hold)으로 지금 서랍에 있는 장소를 나눈다.
 */
import { daysToDrawer, drawerDayOf, DRAWER_RULES, placeFadeStage } from './fading.ts';
import { dateDayNumber, dayNumberToDate, localDayNumber } from './localDay.ts';
import type { SavedPlace, SavedPost } from './myPosts.ts';
import { KST_OFFSET_MINUTES } from './placeDeadline.ts';
import { regionOf } from './postFilter.ts';

export const START_DRAWER_RPC = 'start_drawer';
export const DRAWER_HOLDS_RPC = 'drawer_holds';
export const TAKE_OUT_RPC = 'take_out_places';
export const SET_LATER_RPC = 'set_place_later';
/** take_out_places 한 번에 보낼 수 있는 장소 수 */
export const TAKE_OUT_MAX = 1000;

export const UNKNOWN_REGION_LABEL = '동네를 모르는 곳';

export interface DrawerItem {
  post: SavedPost;
  place: SavedPlace;
  /** 내려간 날 (일 번호) */
  day: number;
}

export type Hold = { kind: string; until: string };

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
const textOrNull = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/** drawer_holds 응답 → 장소별 약속. 같은 장소가 여러 약속에 있으면 늦게 끝나는 약속 */
export function parseHolds(rows: unknown): Map<string, Hold> {
  const out = new Map<string, Hold>();
  if (!Array.isArray(rows)) return out;
  for (const r of rows) {
    if (!isObject(r)) continue;
    const id = textOrNull(r.place_id);
    const kind = textOrNull(r.kind);
    const until = textOrNull(r.until_on);
    if (id === null || kind === null || until === null || dateDayNumber(until) === null) continue;
    const prev = out.get(id);
    if (!prev || prev.until < until) out.set(id, { kind, until });
  }
  return out;
}

function mapPlaces(posts: readonly SavedPost[], change: (p: SavedPlace) => SavedPlace): SavedPost[] {
  return posts.map((post) => ({ ...post, places: post.places.map(change) }));
}

export function applyHolds(posts: readonly SavedPost[], holds: ReadonlyMap<string, Hold>): SavedPost[] {
  return mapPlaces(posts, (p) => ({ ...p, hold: (p.id ? holds.get(p.id) : undefined) ?? null }));
}

/** take_out_places·set_place_later 응답 행을 목록에 반영한다 */
export function applySchedule(posts: readonly SavedPost[], rows: unknown): SavedPost[] {
  const byId = new Map<string, Record<string, unknown>>();
  if (Array.isArray(rows)) for (const r of rows) if (isObject(r) && typeof r.id === 'string') byId.set(r.id, r);
  if (byId.size === 0) return [...posts];
  return mapPlaces(posts, (p) => {
    const r = p.id ? byId.get(p.id) : undefined;
    if (!r) return p;
    return {
      ...p,
      fadeFrom: textOrNull(r.fade_from),
      drawerOn: textOrNull(r.drawer_on),
      ...('later_at' in r ? { laterAt: textOrNull(r.later_at) } : {}),
    };
  });
}

/** 나중에 갈 곳으로 바꾼 화면 (서버 응답 전) */
export function withLater(posts: readonly SavedPost[], placeId: string, laterAt: string | null): SavedPost[] {
  return mapPlaces(posts, (p) => (p.id === placeId ? { ...p, laterAt, drawerOn: null, fadeFrom: laterAt === null ? new Date().toISOString() : p.fadeFrom } : p));
}

export interface DrawerSplit {
  /** 기본 목록: 서랍 장소를 뺀 게시물. 모든 장소가 내려간 게시물은 빠진다 */
  active: SavedPost[];
  /** 서랍에 있는 장소 (목록 순서) */
  items: DrawerItem[];
  countByPost: Map<string, number>;
}

export function splitDrawer(posts: SavedPost[], now: Date): DrawerSplit {
  const items: DrawerItem[] = [];
  const countByPost = new Map<string, number>();
  const active: SavedPost[] = [];
  for (const post of posts) {
    const kept = post.places.filter((place) => {
      if (placeFadeStage(post, place, now) !== 'drawer') return true;
      items.push({ post, place, day: drawerDayOf(place) ?? 0 });
      countByPost.set(post.id, (countByPost.get(post.id) ?? 0) + 1);
      return false;
    });
    if (kept.length === post.places.length) active.push(post);
    else if (kept.length > 0) active.push({ ...post, places: kept });
  }
  return { active: items.length === 0 ? posts : active, items, countByPost };
}

export function drawerCount(posts: readonly SavedPost[], now: Date): number {
  return splitDrawer([...posts], now).items.length;
}

export interface DrawerSection {
  title: string;
  items: DrawerItem[];
}

/** 동네별 묶음: 장소 많은 순, 같으면 가나다순, 동네를 모르는 곳은 마지막. 안에서는 최근에 내려간 순 */
export function drawerSections(items: readonly DrawerItem[]): DrawerSection[] {
  const byRegion = new Map<string | null, DrawerItem[]>();
  for (const item of items) {
    const region = regionOf(item.place.address);
    byRegion.set(region, [...(byRegion.get(region) ?? []), item]);
  }
  return [...byRegion]
    .sort(([a, x], [b, y]) => Number(a === null) - Number(b === null) || y.length - x.length || (a ?? '').localeCompare(b ?? '', 'ko'))
    .map(([region, list]) => ({ title: region ?? UNKNOWN_REGION_LABEL, items: [...list].sort((a, b) => b.day - a.day) }));
}

const todayOf = (now: Date): number => localDayNumber(now, KST_OFFSET_MINUTES);

export function todayDate(now: Date): string {
  return dayNumberToDate(todayOf(now));
}

/** 지난번에 본 날(한국 날짜) 뒤에 내려간 곳. 본 적이 없으면 빈 배열 */
export function droppedSince(posts: SavedPost[], lastSeen: string | null, now: Date): DrawerItem[] {
  const seen = dateDayNumber(lastSeen);
  return seen === null ? [] : splitDrawer(posts, now).items.filter((i) => i.day > seen);
}

/** 예정일을 정하지 않은 안 간 곳이 있어 start_drawer 를 불러야 하는지. serverReady = 서랍 열이 있는 서버 */
export function needsDrawerStart(posts: readonly SavedPost[], serverReady: boolean): boolean {
  return serverReady && posts.some((post) => post.places.some((p) => !p.visitedAt && !p.laterAt && !p.drawerOn));
}

/** 첫 안내에 적을 날: 14일 안에 처음 내려갈 날(한국 날짜). 이미 내려갔으면 오늘, 내려갈 곳이 없으면 null */
export function introDate(posts: readonly SavedPost[], now: Date): string | null {
  const lefts = posts.flatMap((post) => post.places.map((p) => daysToDrawer(p, now))).filter((n): n is number => n !== null);
  if (lefts.length === 0) return null;
  const first = Math.min(...lefts);
  return first > DRAWER_RULES.graceDays ? null : dayNumberToDate(todayOf(now) + Math.max(0, first));
}
